<!--
  Kons: the installable modules, the grimoires (sets of kons that form a product) as a
  second tab (/grimoires lands on it), and the catalog of the signed registry, from which an
  administrator installs a kon in one click (docs/kons/one-click-install.md).
-->
<script lang="ts">
  import Page from "$lib/components/layout/Page.svelte";
  import { t } from "$lib/i18n";
  import { queryChoice, setQuery } from "$lib/page";
  import { Tabs, type TabItem } from "tallao";
  import GrimoiresView from "$views/grimoires/GrimoiresView.svelte";
  import KonCatalog from "$views/KonCatalog.svelte";
  import Kons from "$views/Kons.svelte";

  import { page } from "$app/state";

  const TABS = ["kons", "catalog", "grimoires"] as const;
  const active = $derived(queryChoice(page.url, "tab", TABS, "kons"));
  const items = $derived<TabItem[]>(
    TABS.map((id) => ({
      id,
      label:
        id === "kons"
          ? t("shell.kons")
          : id === "catalog"
            ? t("konCatalog.tab")
            : t("shell.grimoires"),
      controls: "kons-panel",
      tabId: `kons-tab-${id}`,
    }))
  );
  const select = (tab: string) => void setQuery(page.url, { tab: tab === "kons" ? null : tab });
</script>

<Page
  title={t("shell.kons")}
  description={active === "kons"
    ? t("kons.manageSystemKonsUninstallTo")
    : active === "catalog"
      ? t("konCatalog.description")
      : t("grimoiresView.manageBusinessEcosystemsThatGroup")}
>
  {#snippet tabs()}
    <Tabs {items} bind:value={() => active, select} panels={false} ariaLabel={t("shell.kons")} />
  {/snippet}

  <div id="kons-panel" role="tabpanel" aria-labelledby="kons-tab-{active}">
    {#if active === "grimoires"}
      <GrimoiresView />
    {:else if active === "catalog"}
      <KonCatalog />
    {:else}
      <Kons />
    {/if}
  </div>
</Page>
