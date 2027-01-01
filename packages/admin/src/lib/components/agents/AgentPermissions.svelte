<!--
  An agent's permissions

  From the general to the particular, over ONE list of scopes:
    1. what the agent can do now, in a sentence (the SAVED list);
    2. the profile it has, or that it has none, and the others to start from;
    3. its level in each area and module, and the permissions that belong to none;
    4. the detail: operation by operation, table by table and as text.
  Nothing is stored until Save, and the bar says first what will change. The areas, the
  modules and the profiles come from the API's catalog: what is not installed is not shown.
  How a list becomes areas and back: $lib/agents/access-model.ts. The permission rule:
  docs/agents/permissions.md.
-->
<script lang="ts">
  import { Alert, Badge, Button, Card, Checkbox, SaveBar, Skeleton, toast } from "tallao";
  import { DATASET_ACTIONS } from "@kitsuden/shared";
  import { onMount, tick } from "svelte";

  import {
    accessAreas,
    accessChanges,
    applyProfile,
    areaState,
    beyondAdmin,
    extraScopes,
    extraStates,
    isFullAdmin,
    looseTools,
    otherScopes,
    profileOf,
    toggleScope,
  } from "$lib/agents/access-model";
  import {
    areaName,
    broadDescription,
    extraName,
    profileDescription,
    profileName,
    stateName,
    tableList,
  } from "$lib/agents/access-texts";
  import AccessAreas from "$lib/components/agents/AccessAreas.svelte";
  import AccessDetail from "$lib/components/agents/AccessDetail.svelte";
  import UnsavedGuard from "$lib/components/feedback/UnsavedGuard.svelte";
  import { confirmDialog } from "$lib/confirm.svelte";
  import { t } from "$lib/i18n";
  import { getAccessCatalog, getAgentAccess, setAgentScopes } from "$lib/services/agents";
  import type { AccessCatalog, AgentAccess } from "$lib/types/agents";

  interface Props {
    agentId: string;
    /** After a save, with the list the API stored. */
    onSaved?: (scopes: string[]) => void;
  }
  const { agentId, onSaved }: Props = $props();

  let catalog = $state<AccessCatalog | null>(null);
  let access = $state<AgentAccess | null>(null);
  let draft = $state<string[]>([]);
  let loading = $state(true);
  let saving = $state(false);
  let error = $state<string | null>(null);
  let detailOpen = $state(false);
  let detail = $state<HTMLDetailsElement>();

  onMount(load);

  async function load() {
    try {
      loading = true;
      error = null;
      [catalog, access] = await Promise.all([getAccessCatalog(), getAgentAccess(agentId)]);
      draft = [...access.scopes];
    } catch (e) {
      error = e instanceof Error ? e.message : t("agentAccess.errorLoading");
    } finally {
      loading = false;
    }
  }

  const saved = $derived(access?.scopes ?? []);
  const changes = $derived(catalog ? accessChanges(catalog, saved, draft) : null);
  const changed = $derived(!!changes && changes.added.length + changes.removed.length > 0);

  const savedProfile = $derived(catalog ? profileOf(catalog, saved) : null);
  const draftProfile = $derived(catalog ? profileOf(catalog, draft) : null);
  const extras = $derived(catalog ? extraScopes(catalog) : []);
  const others = $derived(catalog ? otherScopes(catalog, draft) : []);
  const openByPolicy = $derived(
    (access?.datasets ?? []).filter((d) => d.read.state === "policy").map((d) => d.name)
  );

  /** What the tables give by themselves, with no permission of the agent. */
  const policyTables = $derived(
    (access?.datasets ?? [])
      .map((d) => ({
        name: d.name,
        actions: DATASET_ACTIONS.filter((a) => d[a].state === "policy"),
      }))
      .filter((d) => d.actions.length)
  );

  /** More modules than these are counted, not named. */
  const MODULES_NAMED = 3;

  /** What the saved list gives, in a sentence. */
  const now = $derived.by(() => {
    if (!catalog) return "";
    const denials = saved.filter((s) => s.startsWith("!"));
    const blocked = denials.length
      ? ` ${t("agentAccess.nowExceptions", { list: denials.map((d) => d.slice(1)).join(", ") })}`
      : "";
    if (isFullAdmin(saved)) {
      const besides = beyondAdmin(saved).map(extraName).join(", ");
      return (
        t("agentAccess.nowFullAdmin") +
        (besides ? ` ${t("agentAccess.nowBesides", { list: besides })}` : "") +
        blocked
      );
    }
    const policy = policyTables.length
      ? ` ${t("agentAccess.nowPolicy", { list: tableList(policyTables) })}`
      : "";
    if (saved.length === denials.length) return t("agentAccess.nowNothing") + policy + blocked;
    const held = accessAreas(catalog)
      .map((area) => ({ area, state: areaState(catalog!, saved, area) }))
      .filter(({ state }) => state.level !== "none");
    const named = (list: typeof held) =>
      list.map(({ area, state }) => `${areaName(area)} (${stateName(area, state)})`);
    const modules = held.filter(({ area }) => area.kon);
    const list = [
      ...named(held.filter(({ area }) => !area.kon)),
      ...(modules.length > MODULES_NAMED
        ? [t("agentAccess.nowModules", { n: modules.length })]
        : named(modules)),
      ...saved
        .filter((s) => (extras.includes(s) && !s.startsWith("mcp:")) || isOther(s))
        .map(extraName),
      ...looseTools(catalog, saved).map(extraName),
    ];
    const text = list.length
      ? t("agentAccess.nowCan", { list: list.join(", ") })
      : t("agentAccess.nowConnectOnly");
    return text + policy + blocked;
  });
  function isOther(scope: string): boolean {
    return !!catalog && otherScopes(catalog, [scope]).length > 0;
  }

  // ── What will change ──
  const profileOrCustom = (p: typeof savedProfile) =>
    p ? profileName(p.id) : t("agentAccess.levelCustom");
  const changeLines = $derived.by(() => {
    // Full admin is above the areas: from or to it, a line per area would be false.
    if (isFullAdmin(saved) !== isFullAdmin(draft))
      return [
        t("agentAccess.changeLine", {
          area: t("agentAccess.profiles"),
          from: profileOrCustom(savedProfile),
          to: profileOrCustom(draftProfile),
        }),
      ];
    return (changes?.areas ?? []).map(({ area, from, to }) =>
      t("agentAccess.changeLine", {
        area: areaName(area),
        from: stateName(area, from),
        to: stateName(area, to),
      })
    );
  });
  /** The bar is always in view: it names the first change and counts the rest. */
  const barText = $derived.by(() => {
    if (!changeLines.length) return t("agentAccess.unsaved");
    const more = changeLines.length - 1;
    return more ? `${changeLines[0]} ${t("agentAccess.changesMore", { n: more })}` : changeLines[0];
  });

  async function save() {
    const control = changes?.givesControl;
    if (control) {
      const all = control === "admin";
      const yes = await confirmDialog({
        title: t(all ? "agentAccess.controlTitle" : "agentAccess.controlTitleSystem"),
        description: t(all ? "agentAccess.controlDesc" : "agentAccess.controlDescSystem"),
        confirmLabel: t(all ? "agentAccess.controlConfirm" : "agentAccess.controlConfirmSystem"),
        cancelLabel: t("common.cancel"),
      });
      if (!yes) return;
    }
    try {
      saving = true;
      access = await setAgentScopes(agentId, draft);
      draft = [...access.scopes];
      onSaved?.(access.scopes);
      toast.success(t("agentAccess.saved"));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("agentAccess.errorSaving"));
    } finally {
      saving = false;
    }
  }

  async function showDetail() {
    detailOpen = true;
    await tick();
    detail?.scrollIntoView?.({ block: "start" });
    detail?.querySelector("summary")?.focus({ preventScroll: true });
  }
</script>

<!-- Unsaved permission changes: ask before leaving the page or the tab. -->
<UnsavedGuard dirty={changed} watchParam="tab" message={t("agentAccess.unsavedLeave")} />

<div class="space-y-6" data-testid="agent-permissions">
  {#if loading}
    <Skeleton lines={3} />
  {:else if error}
    <Alert variant="error">
      {error}
      <Button variant="secondary" size="sm" onclick={load}>{t("common.retry")}</Button>
    </Alert>
  {:else if catalog && access && changes}
    <!-- 1. Now -->
    <Card class="p-4">
      <p class="text-sm text-kitsuden-text" data-testid="access-now">
        <span class="text-kitsuden-subtle">{t("agentAccess.nowTitle")}</span>
        {now}
      </p>
    </Card>

    <!-- 2. Profile -->
    <section class="space-y-3">
      <h3 class="text-sm font-semibold text-kitsuden-text">{t("agentAccess.profiles")}</h3>
      <p class="text-xs text-kitsuden-subtle">
        {draftProfile ? t("agentAccess.profilesHelp") : t("agentAccess.profileCustom")}
      </p>
      <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
        {#each catalog.presets as p (p.id)}
          {@const chosen = draftProfile?.id === p.id}
          {@const active = savedProfile?.id === p.id}
          <button
            type="button"
            class={["profile", chosen && "profile--chosen"]}
            aria-pressed={chosen}
            data-testid="profile-{p.id}"
            onclick={() =>
              (draft = applyProfile(
                draft,
                active ? saved.filter((s) => !s.startsWith("!")) : p.scopes
              ))}
          >
            <span class="flex flex-wrap items-center justify-between gap-2">
              <span class="font-medium text-kitsuden-text">{profileName(p.id)}</span>
              {#if active}
                <Badge variant="success">
                  {savedProfile?.exceptions
                    ? t("agentAccess.profileActiveExceptions")
                    : t("agentAccess.profileActive")}
                </Badge>
              {:else if chosen}
                <Badge variant="warning">{t("agentAccess.profileUnsaved")}</Badge>
              {/if}
            </span>
            <span class="block text-sm text-kitsuden-text-dim">{profileDescription(p.id)}</span>
          </button>
        {/each}
      </div>
    </section>

    <!-- 3. Areas, modules and the rest -->
    {#if isFullAdmin(draft)}
      <Alert variant="info">{t("agentAccess.areasAdmin")}</Alert>
    {:else}
      <AccessAreas
        {catalog}
        scopes={draft}
        {openByPolicy}
        onchange={(next) => (draft = next)}
        onDetail={showDetail}
      />
    {/if}

    <section class="space-y-2">
      <h3 class="text-sm font-semibold text-kitsuden-text">{t("agentAccess.extras")}</h3>
      <p class="text-xs text-kitsuden-subtle">{t("agentAccess.extrasHelp")}</p>
      <div class="divide-y divide-kitsuden-border border border-kitsuden-border rounded-lg">
        {#each extraStates(catalog, draft) as { scope, on, givenBy, denial } (scope)}
          <Checkbox
            class="flex w-full items-start gap-3 p-3 hover:bg-kitsuden-card/50"
            checked={on}
            onchange={(e: Event) =>
              (draft = toggleScope(draft, scope, (e.currentTarget as HTMLInputElement).checked))}
          >
            <span class="block min-w-0 flex-1">
              <span class="block text-sm font-medium text-kitsuden-text">
                {extraName(scope)}
                <code class="ml-1 text-xs font-normal text-kitsuden-subtle">{scope}</code>
              </span>
              <span class="block text-sm text-kitsuden-text-dim">{broadDescription(scope)}</span>
              {#if denial}
                <span class="block text-xs text-kitsuden-amber">
                  {t("agentAccess.extraDenied", { scope: denial.slice(1) })}
                </span>
              {:else if givenBy && !on}
                <span class="block text-xs text-kitsuden-amber">
                  {t("agentAccess.extraGiven", { scope: givenBy })}
                </span>
              {/if}
            </span>
          </Checkbox>
        {/each}
      </div>
    </section>

    {#if others.length}
      <section class="space-y-2" data-testid="access-others">
        <h3 class="text-sm font-semibold text-kitsuden-text">{t("agentAccess.others")}</h3>
        <p class="text-xs text-kitsuden-subtle">{t("agentAccess.othersHelp")}</p>
        <div class="flex flex-wrap gap-1">
          {#each others as scope (scope)}<Badge><code>{scope}</code></Badge>{/each}
        </div>
      </section>
    {/if}

    <!-- 4. Detail -->
    <details
      class="border border-kitsuden-border rounded-lg"
      bind:open={detailOpen}
      bind:this={detail}
    >
      <summary class="px-4 py-3 cursor-pointer text-sm font-semibold text-kitsuden-text">
        {t("agentAccess.detail")}
      </summary>
      {#if detailOpen}
        <div class="border-t border-kitsuden-border p-4">
          <AccessDetail {catalog} {access} scopes={draft} onchange={(next) => (draft = next)} />
        </div>
      {/if}
    </details>

    <!-- What will change, before saving -->
    {#if changed}
      <Card class="p-4">
        <div class="space-y-3" data-testid="access-changes">
          <h3 class="text-sm font-semibold text-kitsuden-text">{t("agentAccess.changesTitle")}</h3>
          {#if changeLines.length}
            <ul class="space-y-1 text-sm text-kitsuden-text">
              {#each changeLines as line (line)}<li>{line}</li>{/each}
            </ul>
          {/if}
          <div class="space-y-1">
            <h4 class="text-xs text-kitsuden-subtle">{t("agentAccess.changesExact")}</h4>
            <ul class="flex flex-wrap gap-1">
              {#each changes.added as scope (scope)}
                <li>
                  <Badge variant="success">{t("agentAccess.changeAdded", { scope })}</Badge>
                </li>
              {/each}
              {#each changes.removed as scope (scope)}
                <li>
                  <Badge variant="error">{t("agentAccess.changeRemoved", { scope })}</Badge>
                </li>
              {/each}
            </ul>
          </div>
        </div>
      </Card>
    {/if}

    <SaveBar
      dirty={changed}
      {saving}
      disableWhenClean
      saveLabel={t("agentAccess.save")}
      savedText={t("agentAccess.noChanges")}
      dirtyText={barText}
      cancelLabel={t("agentAccess.discard")}
      onSave={save}
      onCancel={changed ? () => (draft = [...saved]) : undefined}
    />
  {/if}
</div>

<style>
  .profile {
    display: block;
    width: 100%;
    min-width: 0;
    padding: 1rem;
    text-align: left;
    cursor: pointer;
    background: rgb(var(--ta-surface));
    border: 1px solid rgb(var(--ta-border));
    border-radius: var(--ta-radius-lg, 0.75rem);
  }
  .profile:hover {
    border-color: rgb(var(--ta-accent) / 0.6);
  }
  .profile:focus-visible {
    outline: 2px solid rgb(var(--ta-accent));
    outline-offset: 2px;
  }
  /* Chosen: a thicker edge besides the colour, for whoever does not tell the colour. */
  .profile--chosen {
    border-color: rgb(var(--ta-accent));
    box-shadow: inset 0 0 0 1px rgb(var(--ta-accent));
  }
</style>
