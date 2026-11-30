<!--
  The kanban of a kon table: one column per value of a field (`groupBy`, usually status).

    Columns   every value the field can take (its enum, from the table's JSON Schema), even
              empty, in the enum's order; labels whole, never cut (`$lib/kanban`)
    Cards     the title, then 2–3 facts: the kon's `cardFields`, else what the rows fill (a
              date, figures, short text). The title (and "Open") shows the record in the side
              panel (RecordPanel, j / k through the board) when there is a `source`; else it
              links to the record's page, when the kon has a list of that table
    Moving    drag a card to a column, or its "⋯" menu → "Move to …" (the keyboard's way);
              the change is saved at once and undone if the API refuses it
-->
<script lang="ts">
  import { onMount, untrack } from "svelte";

  import { localeFormat, t } from "$lib/i18n";
  import {
    cardFacts,
    columnOf,
    humanize,
    kanbanColumns,
    titleFieldOf,
    type CardFact,
    type KanbanColumn,
    type SchemaProperty,
  } from "$lib/kanban";
  import {
    Button,
    DropdownMenu,
    EmptyState,
    MenuItem,
    MenuSeparator,
    Skeleton,
    toast,
  } from "$lib/tallao";

  import RecordPanel from "$lib/components/list/RecordPanel.svelte";
  import type { RecordSource } from "$lib/list/source";
  import type { KanbanView } from "$lib/types/admin";

  import { goto } from "$app/navigation";

  interface Props {
    view: KanbanView;
    apiEndpoint?: string;
    /** The record's page, when the kon lists this table (a card's title links there). */
    hrefFor?: (id: string) => string | undefined;
    /** The table as a record source: cards open in the side panel. */
    source?: RecordSource | null;
    /** Bump to load again (after a quick add). */
    reloadKey?: number;
  }

  const { view, apiEndpoint, hrefFor, source = null, reloadKey = 0 }: Props = $props();

  type Row = Record<string, unknown>;

  const API_URL = import.meta.env.VITE_API_URL ?? "";
  const endpoint = $derived(apiEndpoint || `/api/explorer/${view.table}`);

  let rows = $state<Row[]>([]);
  let properties = $state<Record<string, SchemaProperty>>({});
  let loading = $state(true);
  let loadError = $state<string | null>(null);
  let dragging = $state<Row | null>(null);
  let over = $state<string | null>(null);
  /** A foreign key grouped by: the related rows' names, by id. */
  let groupDisplay = $state<Record<string, string>>({});

  // ── What the board shows ─────────────────────────────────────────────────────────
  const titleKey = $derived(titleFieldOf(properties, view.cardFields));
  const facts = $derived<CardFact[]>(
    cardFacts(properties, rows, {
      title: titleKey,
      groupBy: view.groupBy,
      explicit: view.cardFields,
    })
  );

  /** A stored value as a column label: the panel's word for it when there is one. */
  function valueLabel(value: string): string {
    const shown = groupDisplay[value];
    if (shown) return shown;
    const key = `common.${value}`;
    const word = t(key);
    return word !== key ? word : humanize(value);
  }

  const columns = $derived<KanbanColumn[]>(
    kanbanColumns(rows, view.groupBy, {
      values: properties[view.groupBy]?.enum ?? [],
      label: valueLabel,
      noValue: t("kanbanBoard.noValue", { field: humanize(view.groupBy).toLowerCase() }),
    })
  );
  const keyOf = (value: string | null) => value ?? "\u0000none";
  const cardsIn = $derived(
    Object.fromEntries(
      columns.map((c) => [
        keyOf(c.value),
        rows.filter((r) => columnOf(r, view.groupBy) === c.value),
      ])
    ) as Record<string, Row[]>
  );
  const hasGroupField = $derived(
    view.groupBy in properties || rows.length === 0 || rows.some((r) => view.groupBy in r)
  );

  const idOf = (row: Row) => String(row.id ?? "");
  const titleOf = (row: Row) =>
    String((titleKey ? row[titleKey] : null) ?? row.title ?? row.name ?? row.id ?? "");

  function factValue(row: Row, fact: CardFact): string | null {
    const v = row[fact.key];
    if (v === null || v === undefined || v === "") return null;
    if (fact.kind === "date") {
      const d = new Date(String(v));
      // A day with no time ("2026-09-03") is midnight UTC: shown in UTC, or west of
      // Greenwich it would read as the day before.
      const dayOnly = /^\d{4}-\d{2}-\d{2}$/.test(String(v));
      return Number.isNaN(d.getTime())
        ? String(v)
        : new Intl.DateTimeFormat(localeFormat(), {
            dateStyle: "medium",
            ...(dayOnly ? { timeZone: "UTC" } : {}),
          }).format(d);
    }
    if (fact.kind === "number" && typeof v === "number") return v.toLocaleString(localeFormat());
    if (fact.kind === "boolean") return v ? t("common.yes") : t("common.no");
    return String(v);
  }

  // ── Loading: the rows and the table's schema ─────────────────────────────────────
  /** `quiet`: keep the board on screen while asking again (after a save in the panel). */
  async function loadAll(quiet = false) {
    if (!quiet) loading = true;
    loadError = null;
    try {
      const [data, schema] = await Promise.all([
        fetch(`${API_URL}${endpoint}?limit=200`, { credentials: "include" }).then(async (res) => {
          if (!res.ok) throw new Error(`${res.status}`);
          const body = await res.json();
          return (body.data ?? body.docs ?? body) as Row[];
        }),
        fetch(`${API_URL}/api/explorer/schema/json/${encodeURIComponent(view.table)}`, {
          credentials: "include",
        })
          .then((res) => (res.ok ? res.json() : null))
          .catch(() => null),
      ]);
      rows = Array.isArray(data) ? data : [];
      properties = (schema?.properties ?? {}) as Record<string, SchemaProperty>;
      const relation = properties[view.groupBy]?.["x-relation"] as
        { optionsEndpoint?: string } | undefined;
      if (relation?.optionsEndpoint) {
        const options = await fetch(`${API_URL}${relation.optionsEndpoint}`, {
          credentials: "include",
        })
          .then((res) => (res.ok ? res.json() : { options: [] }))
          .catch(() => ({ options: [] }));
        groupDisplay = Object.fromEntries(
          ((options.options ?? []) as Array<{ value: unknown; label: string }>).map((o) => [
            String(o.value),
            o.label,
          ])
        );
      }
    } catch (e) {
      loadError = (e as Error)?.message || t("kanbanBoard.loadFailed");
    } finally {
      loading = false;
    }
  }

  onMount(() => void loadAll());
  // A record added from the header: the board asks again, keeping what it shows meanwhile.
  let seenKey = untrack(() => reloadKey);
  $effect(() => {
    if (reloadKey === seenKey) return;
    seenKey = reloadKey;
    void loadAll(true);
  });

  // ── Moving a card ────────────────────────────────────────────────────────────────
  async function move(row: Row, to: KanbanColumn) {
    const from = columnOf(row, view.groupBy);
    if (from === to.value) return;
    const id = idOf(row);
    // At once on the board; back where it was if the API says no.
    rows = rows.map((r) => (idOf(r) === id ? { ...r, [view.groupBy]: to.value } : r));
    try {
      const res = await fetch(`${API_URL}${endpoint}/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ [view.groupBy]: to.value }),
      });
      if (!res.ok) throw new Error(`${res.status}`);
      toast.success(t("kanbanBoard.moved", { name: titleOf(row), column: to.label }));
    } catch (e) {
      rows = rows.map((r) => (idOf(r) === id ? { ...r, [view.groupBy]: from } : r));
      toast.error(t("kanbanBoard.moveFailed", { name: titleOf(row) }), {
        description: (e as Error)?.message,
      });
    }
  }

  // ── The side panel ───────────────────────────────────────────────────────────────
  let openId = $state<string | null>(null);
  /** The board's order, column by column: j / k in the panel. */
  const boardIds = $derived(
    columns.flatMap((c) => (cardsIn[keyOf(c.value)] ?? []).map((r) => idOf(r)))
  );
  const rowById = (id: string) => rows.find((r) => idOf(r) === id);

  function drop(column: KanbanColumn) {
    over = null;
    const row = dragging;
    dragging = null;
    if (row) void move(row, column);
  }
</script>

<div class="kitsuden-kanban">
  <div class="kitsuden-kanban-head">
    <h2>{view.title}</h2>
    {#if !loading}
      <span class="ta-num">
        {rows.length === 1
          ? t("kanbanBoard.countOne")
          : t("kanbanBoard.count", { n: rows.length.toLocaleString(localeFormat()) })}
      </span>
    {/if}
  </div>

  {#if loading}
    <div class="kitsuden-kanban-columns" aria-busy="true">
      {#each Array(3) as _}
        <div class="kitsuden-kanban-column">
          <Skeleton width="40%" height="1.25rem" />
          {#each Array(3) as __}
            <Skeleton width="100%" height="5.5rem" />
          {/each}
        </div>
      {/each}
    </div>
  {:else if loadError}
    <EmptyState variant="error" description={loadError} onRetry={() => loadAll()} />
  {:else if !hasGroupField}
    <EmptyState
      title={t("kanbanBoard.incompatibleKanbanView")}
      description={t("kanbanBoard.missingField", { field: view.groupBy })}
    />
  {:else}
    <div class="kitsuden-kanban-columns">
      {#each columns as column, i (keyOf(column.value))}
        {@const cards = cardsIn[keyOf(column.value)] ?? []}
        {@const headingId = `kanban-${view.id}-col-${i}`}
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <section
          class="kitsuden-kanban-column"
          class:kitsuden-kanban-column--over={over === keyOf(column.value)}
          aria-labelledby={headingId}
          data-tone={i % 6}
          ondragover={(e) => {
            if (!dragging) return;
            e.preventDefault();
            over = keyOf(column.value);
          }}
          ondragleave={() => (over = null)}
          ondrop={(e) => {
            e.preventDefault();
            drop(column);
          }}
        >
          <h3 id={headingId} class="kitsuden-kanban-column-head">
            <span class="kitsuden-kanban-dot" aria-hidden="true"></span>
            <span class="kitsuden-kanban-column-label">{column.label}</span>
            <span class="kitsuden-kanban-count ta-num">
              {cards.length}<span class="sr-only">
                {` ${t(cards.length === 1 ? "kanbanBoard.card" : "kanbanBoard.cards")}`}
              </span>
            </span>
          </h3>

          {#if cards.length === 0}
            <p class="kitsuden-kanban-empty">{t("kanbanBoard.noItems")}</p>
          {:else}
            <ul class="kitsuden-kanban-cards">
              {#each cards as row (idOf(row))}
                {@const name = titleOf(row)}
                {@const href = hrefFor?.(idOf(row))}
                <li
                  class="kitsuden-kanban-card"
                  class:kitsuden-kanban-card--dragging={dragging === row}
                  draggable="true"
                  ondragstart={(e) => {
                    dragging = row;
                    e.dataTransfer?.setData("text/plain", idOf(row));
                  }}
                  ondragend={() => ((dragging = null), (over = null))}
                >
                  <div class="kitsuden-kanban-card-top">
                    {#if source}
                      <button
                        type="button"
                        class="kitsuden-kanban-card-title"
                        onclick={() => (openId = idOf(row))}
                      >
                        {name}
                      </button>
                    {:else if href}
                      <a {href} class="kitsuden-kanban-card-title">{name}</a>
                    {:else}
                      <span class="kitsuden-kanban-card-title">{name}</span>
                    {/if}
                    <DropdownMenu
                      label={t("kanbanBoard.cardActions", { name })}
                      placement="bottom-end"
                    >
                      {#snippet trigger(props)}
                        <Button
                          {...props}
                          variant="ghost"
                          size="icon"
                          class="kitsuden-kanban-card-menu"
                          ariaLabel={t("kanbanBoard.cardActions", { name })}
                        >
                          <span aria-hidden="true">⋯</span>
                        </Button>
                      {/snippet}
                      {#if source}
                        <MenuItem onSelect={() => (openId = idOf(row))}>{t("list.open")}</MenuItem>
                        <MenuSeparator />
                      {:else if href}
                        <MenuItem onSelect={() => goto(href)}>{t("list.open")}</MenuItem>
                        <MenuSeparator />
                      {/if}
                      {#each columns.filter((c) => c.value !== null && c.value !== columnOf(row, view.groupBy)) as target (keyOf(target.value))}
                        <MenuItem onSelect={() => move(row, target)}>
                          {t("kanbanBoard.moveTo", { column: target.label })}
                        </MenuItem>
                      {/each}
                    </DropdownMenu>
                  </div>
                  {#if facts.length > 0}
                    <dl class="kitsuden-kanban-facts">
                      {#each facts as fact (fact.key)}
                        {@const value = factValue(row, fact)}
                        <div>
                          <dt>{fact.label}</dt>
                          <dd
                            class:kitsuden-kanban-none={value === null}
                            class:ta-num={fact.kind !== "text"}
                          >
                            {value ?? "—"}
                          </dd>
                        </div>
                      {/each}
                    </dl>
                  {/if}
                </li>
              {/each}
            </ul>
          {/if}
        </section>
      {/each}
    </div>
  {/if}
</div>

{#if source}
  <RecordPanel
    {source}
    id={openId}
    ids={boardIds}
    known={rowById}
    {hrefFor}
    onNavigate={(id) => (openId = id)}
    onSaved={() => loadAll(true)}
  />
{/if}

<style>
  .kitsuden-kanban {
    display: flex;
    flex-direction: column;
    gap: 1rem;
    min-width: 0;
  }
  .kitsuden-kanban-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 1rem;
  }
  .kitsuden-kanban-head h2 {
    margin: 0;
    font-size: 1.125rem;
    font-weight: 600;
  }
  .kitsuden-kanban-head span {
    font-size: 0.8125rem;
    color: rgb(var(--ta-text-dim));
  }
  /* Every column in view on a wide screen; side by side and scrolling on a narrow one. */
  .kitsuden-kanban-columns {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(16rem, 1fr);
    gap: 1rem;
    overflow-x: auto;
    padding-bottom: 0.5rem;
    align-items: start;
  }
  .kitsuden-kanban-column {
    --tone: var(--ta-text-dim);
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    min-width: 0;
    padding: 0.75rem;
    border-radius: 0.75rem;
    border: 1px solid rgb(var(--ta-border));
    background: rgb(var(--ta-surface) / 0.5);
    transition: border-color var(--ta-duration-fast, 120ms) ease-out;
  }
  .kitsuden-kanban-column[data-tone="1"] {
    --tone: var(--ta-info, var(--ta-accent));
  }
  .kitsuden-kanban-column[data-tone="2"] {
    --tone: var(--ta-success, var(--ta-accent));
  }
  .kitsuden-kanban-column[data-tone="3"] {
    --tone: var(--ta-warning, var(--ta-accent));
  }
  .kitsuden-kanban-column[data-tone="4"] {
    --tone: var(--ta-accent);
  }
  .kitsuden-kanban-column[data-tone="5"] {
    --tone: var(--ta-danger, var(--ta-accent));
  }
  .kitsuden-kanban-column--over {
    border-color: rgb(var(--ta-accent));
    box-shadow: var(--ta-glow, none);
  }
  .kitsuden-kanban-column-head {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin: 0 0 0.25rem;
    font-size: 0.875rem;
    font-weight: 600;
  }
  .kitsuden-kanban-dot {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 999px;
    flex-shrink: 0;
    background: rgb(var(--tone));
  }
  /* The whole label: it wraps instead of ending in "PUBLISHE…". */
  .kitsuden-kanban-column-label {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .kitsuden-kanban-count {
    margin-left: auto;
    font-weight: 500;
    color: rgb(var(--ta-text-dim));
  }
  .kitsuden-kanban-empty {
    margin: 0;
    padding: 1.25rem 0;
    text-align: center;
    font-size: 0.8125rem;
    color: rgb(var(--ta-text-dim));
    border: 1px dashed rgb(var(--ta-border));
    border-radius: 0.5rem;
  }
  .kitsuden-kanban-cards {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .kitsuden-kanban-card {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: 0.625rem 0.75rem;
    border-radius: 0.625rem;
    border: 1px solid rgb(var(--ta-border));
    background: rgb(var(--ta-surface));
    cursor: grab;
    transition:
      border-color var(--ta-duration-fast, 120ms) ease-out,
      opacity var(--ta-duration-fast, 120ms) ease-out;
  }
  .kitsuden-kanban-card:hover {
    border-color: rgb(var(--ta-accent) / 0.4);
  }
  .kitsuden-kanban-card--dragging {
    opacity: 0.5;
  }
  .kitsuden-kanban-card-top {
    display: flex;
    align-items: flex-start;
    gap: 0.5rem;
  }
  .kitsuden-kanban-card-title {
    flex: 1;
    min-width: 0;
    font-size: 0.875rem;
    font-weight: 600;
    line-height: 1.35;
    color: rgb(var(--ta-text));
    overflow-wrap: anywhere;
    text-decoration: none;
  }
  button.kitsuden-kanban-card-title {
    padding: 0;
    border: 0;
    background: none;
    text-align: left;
    cursor: pointer;
    font: inherit;
    font-size: 0.875rem;
    font-weight: 600;
  }
  a.kitsuden-kanban-card-title:hover,
  button.kitsuden-kanban-card-title:hover {
    text-decoration: underline;
  }
  .kitsuden-kanban-card :global(.kitsuden-kanban-card-menu) {
    width: 1.75rem;
    height: 1.75rem;
    min-height: 0;
    flex-shrink: 0;
    margin: -0.25rem -0.375rem 0 0;
  }
  @media (pointer: coarse) {
    .kitsuden-kanban-card :global(.kitsuden-kanban-card-menu) {
      width: 2.75rem;
      height: 2.75rem;
    }
  }
  .kitsuden-kanban-facts {
    display: grid;
    gap: 0.25rem;
    margin: 0;
    font-size: 0.75rem;
  }
  .kitsuden-kanban-facts div {
    display: flex;
    justify-content: space-between;
    gap: 0.75rem;
    min-width: 0;
  }
  .kitsuden-kanban-facts dt {
    color: rgb(var(--ta-text-dim));
    flex-shrink: 0;
  }
  .kitsuden-kanban-facts dd {
    margin: 0;
    min-width: 0;
    text-align: right;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .kitsuden-kanban-none {
    color: rgb(var(--ta-text-dim));
  }
</style>
