<!--
  Access by area: one row per area of the core and per installed module, each with its
  level. A level is marked only when it is exactly what the agent has; otherwise the row
  says «custom» and leads to the detail. The rules: $lib/agents/access-model.ts.
-->
<script lang="ts">
  import { Badge, Button, ToggleGroup } from "tallao";

  import { accessAreas, areaState, setAreaLevel, type AccessArea } from "$lib/agents/access-model";
  import { areaName, konName, levelName, tableList } from "$lib/agents/access-texts";
  import { t } from "$lib/i18n";
  import type { AccessCatalog } from "$lib/types/agents";

  interface Props {
    catalog: AccessCatalog;
    scopes: string[];
    /** Tables that let any agent read by their own policy. */
    openByPolicy: string[];
    onchange: (scopes: string[]) => void;
    onDetail: () => void;
  }
  const { catalog, scopes, openByPolicy, onchange, onDetail }: Props = $props();

  const rows = $derived(
    accessAreas(catalog).map((area) => ({ area, state: areaState(catalog, scopes, area) }))
  );
  const core = $derived(rows.filter((r) => !r.area.kon));
  const modules = $derived(rows.filter((r) => r.area.kon));

  function description(area: AccessArea): string {
    if (area.key === "content") {
      const kons = [...new Set(area.atoms.flatMap((a) => ("wholeKon" in a ? [a.wholeKon] : [])))];
      const installed = kons.length
        ? ` ${t("agentAccess.areaContentKons", { list: kons.map(konName).join(", ") })}`
        : "";
      return t("agentAccess.areaContentDesc") + installed;
    }
    if (area.key === "data") return t("agentAccess.areaDataDesc", { n: catalog.datasets.length });
    if (area.key === "memory") return t("agentAccess.areaMemoryDesc");
    if (area.key === "reports") return t("agentAccess.areaReportsDesc");
    if (area.key === "system") return t("agentAccess.areaSystemDesc");
    return "";
  }
</script>

{#snippet row({ area, state }: (typeof rows)[number])}
  {@const name = areaName(area)}
  <div
    class="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
    data-testid="area-{area.key}"
  >
    <div class="min-w-0 flex-1 basis-64 space-y-1">
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-sm font-medium text-kitsuden-text">{name}</span>
        {#if state.level === null}
          <Badge variant="warning">
            {t("agentAccess.levelCustom")}
          </Badge>
        {/if}
      </div>
      {#if description(area)}
        <p class="text-sm text-kitsuden-text-dim">{description(area)}</p>
      {/if}
      {#if state.level === null}
        <p class="text-sm text-kitsuden-text">
          {#if state.tables.length}
            {t("agentAccess.customTables", { list: tableList(state.tables) })}
          {:else if state.granted === 0}
            {t("agentAccess.customNothing")}
          {:else}
            {t("agentAccess.customCount", { n: state.granted, total: state.total })}
          {/if}
        </p>
      {/if}
      {#if area.key === "data" && state.level === "none" && openByPolicy.length}
        <p class="text-xs text-kitsuden-subtle">
          {t("agentAccess.areaDataPolicy", { list: openByPolicy.join(", ") })}
        </p>
      {/if}
      {#if state.denials.length}
        <p class="text-xs text-kitsuden-amber">
          {t("agentAccess.exceptionsHint", {
            list: state.denials.map((d) => d.slice(1)).join(", "),
          })}
        </p>
      {/if}
      {#if state.outside.length && state.level === null}
        <p class="text-xs text-kitsuden-amber">
          {t("agentAccess.outsideHint", { list: state.outside.join(", ") })}
        </p>
      {/if}
      {#if state.level === null || state.denials.length}
        <Button variant="ghost" size="sm" onclick={onDetail}>{t("agentAccess.seeDetail")}</Button>
      {/if}
    </div>
    <!-- The value comes from the list: with a function binding the row never keeps a click
         that the list did not take. -->
    <ToggleGroup
      required
      size="sm"
      ariaLabel={t("agentAccess.levelFor", { area: name })}
      options={area.levels.map((l) => ({
        value: l.id,
        label: levelName(area, l.id),
        // «No access» is quiet: the eye goes to what the agent does have.
        color: l.id === "none" ? "rgb(var(--ta-text-dim))" : undefined,
      }))}
      bind:value={
        () => state.level ?? "", (level) => onchange(setAreaLevel(catalog, scopes, area, level))
      }
    />
  </div>
{/snippet}

<section class="space-y-2">
  <h3 class="text-sm font-semibold text-kitsuden-text">{t("agentAccess.areas")}</h3>
  <div class="divide-y divide-kitsuden-border border border-kitsuden-border rounded-lg">
    {#each core as r (r.area.key)}{@render row(r)}{/each}
  </div>
</section>

{#if modules.length}
  <section class="space-y-2">
    <h3 class="text-sm font-semibold text-kitsuden-text">{t("agentAccess.modules")}</h3>
    <p class="text-xs text-kitsuden-subtle">{t("agentAccess.modulesHelp")}</p>
    <div class="divide-y divide-kitsuden-border border border-kitsuden-border rounded-lg">
      {#each modules as r (r.area.key)}{@render row(r)}{/each}
    </div>
  </section>
{/if}
