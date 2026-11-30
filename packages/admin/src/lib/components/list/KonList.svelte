<!--
  The core's list of a kon table, for a kon's own view: what `<kitsuden-list>` mounts
  (`$lib/kon-elements`). The same ListView as a kon's grid tab: filters and search in the
  URL, saved views, bulk actions, the row menu and the side panel (RecordPanel).

  Inside a kon's Shadow DOM the keys listen on the table only (`keyboard: true`): from the
  page, a key typed in the kon's own field would reach the window as its host element.
-->
<script lang="ts">
  import { untrack } from "svelte";

  import { t } from "$lib/i18n";
  import { getGrimoireConfig } from "$lib/grimoire-loader";
  import { explorerSource, singularOf, type RecordSource, type Row } from "$lib/list/source";
  import { EmptyState, Skeleton } from "$lib/tallao";

  import ListView from "./ListView.svelte";

  import { page } from "$app/state";

  interface Props {
    kon: string;
    table: string;
    /** The list's name; the table's label in the kon's manifest by default. */
    label?: string;
    pageSize?: number;
  }

  const { kon, table, label, pageSize = 25 }: Props = $props();

  let source = $state<RecordSource | null>(null);
  let error = $state<string | null>(null);
  /** The kon's grid view of this table: its record pages are the "full page". */
  let gridView = $state<string | null>(null);

  $effect(() => {
    const k = kon;
    const tb = table;
    untrack(() => {
      source = null;
      error = null;
      void (async () => {
        try {
          const config = await getGrimoireConfig(k);
          const tableLabel =
            label || config?.tables.find((x) => x.name === tb)?.label || tb.replace(/_/g, " ");
          gridView =
            config?.views.find((v) => v.type === "grid" && "table" in v && v.table === tb)?.id ??
            null;
          const s = await explorerSource({
            konId: k,
            viewId: `element:${tb}`,
            table: tb,
            label: tableLabel,
            singular: singularOf(tableLabel) || t("dataExplorer.record"),
            apiEndpoint: config?.apiBase,
          });
          if (k === kon && tb === table) source = s;
        } catch (e) {
          error = (e as Error)?.message ?? String(e);
        }
      })();
    });
  });

  /** The record's full page when the kon lists this table; else the panel, at this address. */
  function hrefFor(row: Row): string | undefined {
    if (!source) return undefined;
    const id = source.rowId(row);
    if (gridView) return `/g/${kon}/${gridView}/${id}`;
    const url = new URL(page.url.href);
    url.searchParams.set("record", id);
    return `${url.pathname}${url.search}`;
  }
</script>

{#if error}
  <EmptyState variant="error" size="sm" description={error} />
{:else if !source}
  <Skeleton lines={6} />
{:else}
  <ListView {source} {hrefFor} {pageSize} panel keyboard />
{/if}
