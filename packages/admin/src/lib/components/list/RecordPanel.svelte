<!--
  The list's side panel: one record, viewed and edited without leaving the list.

    Header    the record's name; what it is, when it changed, its place in the list
    Toolbar   previous / next in the list (also j / k outside a field), the full page
    Fields    the model's form (DynamicForm); Save in the footer, Discard while it differs
    History   the same Timeline and diffs as the record page (`$lib/list/record-load`)

  It is a Sheet: focus stays inside, Escape closes it and focus goes back to the row. With
  unsaved changes, closing (the Sheet's `canClose`) or moving to another record asks first.
  Moving between records runs in a View Transition (`viewTransition`, nothing under reduced
  motion).
  The list owns which record is open (`?record=<id>` in its URL): this only asks it to move.
-->
<script lang="ts">
  import { ChevronDown, ChevronUp, Maximize2 } from "lucide-svelte";
  import { tick, untrack } from "svelte";

  import { isStaff } from "$lib/auth.svelte";
  import DynamicForm from "$lib/components/forms/DynamicForm.svelte";
  import { confirmDialog } from "$lib/confirm.svelte";
  import { localeFormat, t } from "$lib/i18n";
  import { historyLine, historyValue, type HistoryEvent } from "$lib/list/history";
  import {
    changedValues,
    fieldErrorsOf,
    loadRecordHistory,
    teamProposals,
  } from "$lib/list/record-load";
  import type { RecordSource, Row } from "$lib/list/source";
  import {
    Button,
    DescriptionList,
    DiffView,
    EmptyState,
    Sheet,
    Skeleton,
    Tabs,
    Timeline,
    toast,
    type DescriptionItem,
    type TabItem,
  } from "$lib/tallao";
  import { viewTransition } from "$lib/tallao/motion";

  interface Props {
    source: RecordSource;
    /** The open record; null: the panel is closed. */
    id: string | null;
    /** The ids of the list, in its order: previous and next. */
    ids: string[];
    /** The record's own page ("Open full page"). */
    hrefFor?: (id: string) => string | undefined;
    /** The row the list already has: its name shows while the record loads. */
    known?: (id: string) => Row | undefined;
    /** Opened with `e`: the focus goes to the first field instead of the toolbar. */
    edit?: boolean;
    /** Move to another record, or close (null). The list puts it in its URL. */
    onNavigate: (id: string | null) => void;
    /** A record was saved: the list reloads. */
    onSaved?: (row: Row) => void;
  }

  const { source, id, ids, known, hrefFor, edit = false, onNavigate, onSaved }: Props = $props();

  const formId = $props.id();

  let row = $state<Row | null>(null);
  let loading = $state(false);
  let error = $state<string | null>(null);
  let missing = $state(false);
  let saving = $state(false);
  let saveError = $state<string | undefined>(undefined);
  let fieldErrors = $state<Record<string, string>>({});
  let dirty = $state(false);
  let section = $state("fields");
  let formKey = $state(0);
  let events = $state<HistoryEvent[]>([]);
  let historyLoading = $state(false);
  let request = 0;

  async function load(target: string) {
    const ask = ++request;
    loading = true;
    error = null;
    missing = false;
    try {
      const found = await source.get(target);
      if (ask !== request) return;
      row = found;
      missing = found === null;
    } catch (e) {
      if (ask !== request) return;
      row = null;
      error = (e as Error)?.message || t("record.loadFailed");
    } finally {
      if (ask === request) loading = false;
    }
    if (ask === request && row) void loadHistory(target, row, ask);
  }

  async function loadHistory(target: string, record: Row, ask: number) {
    historyLoading = true;
    const list = await loadRecordHistory(source, target, record, {
      staff: isStaff(),
      proposals: teamProposals,
    });
    if (ask !== request) return;
    events = list;
    historyLoading = false;
  }

  // A new record: clean form, its own history; `e` puts the focus on the first field.
  $effect(() => {
    const target = id;
    untrack(() => {
      dirty = false;
      saveError = undefined;
      fieldErrors = {};
      events = [];
      section = "fields";
      formKey += 1;
      row = null;
      if (target) void load(target).then(() => (edit ? focusFirstField() : undefined));
    });
  });

  async function focusFirstField() {
    await tick();
    document
      .getElementById(formId)
      ?.querySelector<HTMLElement>(
        "input:not([type=hidden]), select, textarea, [contenteditable=true]"
      )
      ?.focus();
  }

  // A derived, not `id !== null` in the binding: the getter would tie the Dialog's effect to
  // `id`, and moving to another record would close and reopen the native <dialog>.
  const isOpen = $derived(id !== null);
  const initial = $derived(row ? source.formValues(row) : {});
  const peek = $derived(id ? known?.(id) : undefined);
  const name = $derived((row ? source.title(row) : peek ? source.title(peek) : "") || (id ?? ""));
  const position = $derived(id ? ids.indexOf(id) : -1);
  const previous = $derived(position > 0 ? ids[position - 1]! : null);
  const next = $derived(position >= 0 && position < ids.length - 1 ? ids[position + 1]! : null);
  const full = $derived(id ? hrefFor?.(id) : undefined);

  const dateTime = (iso?: string) => {
    if (!iso) return null;
    const d = new Date(iso);
    return Number.isNaN(d.getTime())
      ? iso
      : new Intl.DateTimeFormat(localeFormat(), { dateStyle: "medium", timeStyle: "short" }).format(
          d
        );
  };
  const about = $derived(row ? source.about(row) : {});
  const description = $derived(
    [
      source.singular,
      about.updated ? t("record.updatedAt", { date: dateTime(about.updated) }) : null,
      position >= 0 ? t("record.position", { n: position + 1, total: ids.length }) : null,
    ]
      .filter(Boolean)
      .join(" · ")
  );
  const aboutItems = $derived<DescriptionItem[]>(
    row && id
      ? [
          { label: t("record.id"), value: id, copy: true, mono: true },
          { label: t("record.createdLabel"), value: dateTime(about.created) },
          { label: t("record.createdByLabel"), value: about.createdBy ?? null },
          { label: t("record.updatedLabel"), value: dateTime(about.updated) },
          { label: t("record.updatedByLabel"), value: about.updatedBy ?? null },
        ]
      : []
  );
  const lines = $derived(events.map((e) => historyLine(e, t, (iso) => dateTime(iso) ?? iso)));
  const changedEvents = $derived(events.filter((e) => e.changes.length > 0));
  const tabItems = $derived<TabItem[]>([
    {
      id: "fields",
      label: t("record.tabFields"),
      controls: `${formId}-fields`,
      tabId: `${formId}-tab-fields`,
    },
    {
      id: "history",
      label: t("record.tabHistory"),
      count: events.length || undefined,
      controls: `${formId}-history`,
      tabId: `${formId}-tab-history`,
    },
  ]);

  // ── Leaving: another record, or closing ──────────────────────────────────────────
  /** Unsaved changes: ask before they are lost. */
  async function mayLeave(): Promise<boolean> {
    if (!dirty) return true;
    return confirmDialog({
      title: t("recordPanel.discardTitle"),
      description: t("recordPanel.discardDescription", { name }),
      confirmLabel: t("record.discard"),
    });
  }

  async function go(target: string | null) {
    if (!target || target === id || !(await mayLeave())) return;
    dirty = false;
    await viewTransition(async () => {
      onNavigate(target);
      await tick();
    });
  }

  /** Closed (Escape, the X, the backdrop), after `mayLeave` let it go. */
  function closed() {
    dirty = false;
    onNavigate(null);
  }

  /** j / k (and the toolbar) move through the list, unless a field has the focus. */
  function onKey(event: KeyboardEvent) {
    if (!isOpen || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    // The real target, also inside a kon's Shadow DOM (the event reaches the document as
    // the view's host element).
    const target = (event.composedPath?.()[0] ?? event.target) as HTMLElement | null;
    // Anywhere in the panel (its X too), or nowhere (focus lost to the page while the panel is
    // the top layer); never from a dialog over it (the "discard?" question).
    const onTop = [...document.querySelectorAll("dialog[open]")].every((d) =>
      d.querySelector(".kitsuden-record-panel")
    );
    const inPanel = !!target?.closest?.(".kitsuden-record-panel");
    if (!onTop || (!inPanel && target !== document.body)) return;
    if (
      target?.closest?.(
        'input, textarea, select, [contenteditable="true"], [role="textbox"], [role="combobox"], [role="listbox"], [role="menu"]'
      )
    )
      return;
    if (event.key !== "j" && event.key !== "k") return;
    event.preventDefault();
    void go(event.key === "j" ? next : previous);
  }

  // ── Saving ───────────────────────────────────────────────────────────────────────
  async function save(values: Row) {
    if (saving || !id) return;
    saving = true;
    saveError = undefined;
    fieldErrors = {};
    try {
      const changed = changedValues(values, initial, source.fullUpdate);
      const saved = Object.keys(changed).length > 0 ? await source.update(id, changed) : row;
      toast.success(t("record.savedToast", { name: source.singular }));
      dirty = false;
      if (saved) onSaved?.(saved);
      await load(id);
      formKey += 1;
    } catch (e) {
      fieldErrors = fieldErrorsOf(e);
      saveError = (e as Error)?.message || t("record.saveFailed");
    } finally {
      saving = false;
    }
  }
</script>

<svelte:document onkeydown={onKey} />

<Sheet
  bind:open={() => isOpen, (open) => (open ? undefined : closed())}
  canClose={mayLeave}
  side="right"
  size="2xl"
  title={name || "…"}
  {description}
  closeLabel={t("recordPanel.close")}
  class="kitsuden-record-panel"
>
  <div class="kitsuden-record-panel-body">
    <div class="kitsuden-record-panel-tools">
      <Button
        variant="ghost"
        size="icon"
        disabled={!previous}
        onclick={() => go(previous)}
        ariaLabel={t("record.previous")}
        title={`${t("record.previous")} (k)`}
      >
        <ChevronUp size={16} aria-hidden="true" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        disabled={!next}
        onclick={() => go(next)}
        ariaLabel={t("record.next")}
        title={`${t("record.next")} (j)`}
      >
        <ChevronDown size={16} aria-hidden="true" />
      </Button>
      {#if full}
        <Button variant="ghost" size="sm" href={full} class="kitsuden-record-panel-full">
          <Maximize2 size={14} aria-hidden="true" />
          {t("recordPanel.openFull")}
        </Button>
      {/if}
    </div>

    {#if row && !loading}
      <Tabs items={tabItems} bind:value={section} panels={false} ariaLabel={t("record.sections")} />
    {/if}

    {#if loading && !row}
      <div aria-busy="true" class="kitsuden-record-panel-skeleton">
        {#each Array(5) as _}
          <Skeleton width="100%" height="2.5rem" />
        {/each}
      </div>
    {:else if error}
      <EmptyState variant="error" size="sm" description={error} onRetry={() => id && load(id)} />
    {:else if missing}
      <EmptyState
        size="sm"
        title={t("record.notFound", { name: source.singular })}
        description={t("record.notFoundHint")}
      />
    {:else if row}
      <div
        id="{formId}-fields"
        role="tabpanel"
        aria-labelledby="{formId}-tab-fields"
        hidden={section !== "fields"}
        class="kitsuden-record-panel-section"
      >
        {#if source.formFields.length === 0}
          <EmptyState
            size="sm"
            title={t("record.noFields")}
            description={t("record.noFieldsHint")}
          />
        {:else}
          {#key formKey}
            <DynamicForm
              fields={source.formFields}
              initialData={initial}
              {formId}
              actions={false}
              errors={fieldErrors}
              onDirtyChange={(d) => (dirty = d)}
              onSubmit={save}
            />
          {/key}
        {/if}
        <DescriptionList
          ariaLabel={t("record.aboutOf", { name })}
          layout="stacked"
          items={aboutItems}
          class="kitsuden-record-panel-about"
        />
      </div>

      <div
        id="{formId}-history"
        role="tabpanel"
        aria-labelledby="{formId}-tab-history"
        hidden={section !== "history"}
        class="kitsuden-record-panel-section"
      >
        {#if historyLoading}
          <Skeleton lines={4} />
        {:else}
          <Timeline
            items={lines}
            ariaLabel={t("record.historyOf", { name })}
            locale={localeFormat()}
            emptyText={t("record.noHistory")}
          />
          {#each changedEvents as event (event.id)}
            {@const line = historyLine(event, t, (iso) => dateTime(iso) ?? iso)}
            <h3>{line.title} · {line.date}</h3>
            <DiffView
              changes={event.changes}
              format={(value) => historyValue(value, (iso) => dateTime(iso) ?? iso)}
              redactedLabel={t("record.redacted")}
              ariaLabel={`${line.title} · ${line.date}`}
            />
          {/each}
        {/if}
      </div>
    {/if}
  </div>

  {#snippet footer()}
    {#if row && source.formFields.length > 0 && section === "fields"}
      <p class="kitsuden-record-panel-state" role="status">
        {#if saveError}
          <span class="kitsuden-record-panel-error">{saveError}</span>
        {:else if dirty}
          {t("recordPanel.unsaved")}
        {:else}
          {t("record.allSaved")}
        {/if}
      </p>
      {#if dirty}
        <Button variant="ghost" onclick={() => ((formKey += 1), (dirty = false))}>
          {t("record.discard")}
        </Button>
      {/if}
      <Button type="submit" form={formId} disabled={!dirty} loading={saving}>
        {t("record.save")}
      </Button>
    {/if}
  {/snippet}
</Sheet>

<style>
  /* The panel's title is the row's title cell, moved: they share a view-transition name. */
  :global(.kitsuden-record-panel .ta-dialog-title) {
    view-transition-name: kitsuden-record-title;
  }
  .kitsuden-record-panel-body {
    display: flex;
    flex-direction: column;
    gap: 1rem;
    view-transition-name: kitsuden-record-body;
  }
  .kitsuden-record-panel-tools {
    display: flex;
    align-items: center;
    gap: 0.25rem;
  }
  .kitsuden-record-panel-tools :global(.kitsuden-record-panel-full) {
    margin-left: auto;
    gap: 0.375rem;
  }
  .kitsuden-record-panel-skeleton,
  .kitsuden-record-panel-section {
    display: flex;
    flex-direction: column;
    gap: 1.25rem;
  }
  .kitsuden-record-panel-section[hidden] {
    display: none;
  }
  .kitsuden-record-panel-section h3 {
    margin: 0.5rem 0 0;
    font-size: 0.8125rem;
    font-weight: 500;
  }
  .kitsuden-record-panel-section :global(.kitsuden-record-panel-about) {
    padding-top: 1rem;
    border-top: 1px solid rgb(var(--ta-border));
  }
  .kitsuden-record-panel-state {
    margin: 0 auto 0 0;
    font-size: 0.8125rem;
    color: rgb(var(--ta-text-dim));
  }
  .kitsuden-record-panel-error {
    color: rgb(var(--ta-danger));
  }
  /* Another record: the body slides the way the list moves; the title morphs in place. */
  /* The row's title moving into the panel's: a move, eased at both ends. */
  :global(::view-transition-group(kitsuden-record-title)) {
    animation-duration: var(--ta-duration-move, 240ms);
    animation-timing-function: var(--ta-ease-move, ease-in-out);
  }
  :global(::view-transition-old(kitsuden-record-body)) {
    animation: var(--ta-duration-exit, 150ms) var(--ta-ease-exit, ease-in) both kitsuden-record-out;
  }
  :global(::view-transition-new(kitsuden-record-body)) {
    animation: var(--ta-duration-enter, 200ms) var(--ta-ease-enter, ease-out) both
      kitsuden-record-in;
  }
  @keyframes kitsuden-record-out {
    to {
      opacity: 0;
      transform: translateY(-0.5rem);
    }
  }
  @keyframes kitsuden-record-in {
    from {
      opacity: 0;
      transform: translateY(0.5rem);
    }
  }
</style>
