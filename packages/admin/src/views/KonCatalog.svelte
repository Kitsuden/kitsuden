<!--
  Kons → Catalog: install a kon from the signed registry, in one click, after reviewing it
  (docs/kons/one-click-install.md). Administrators only; the API checks it too.

    1. search the registry (its index is verified on every load);
    2. Review → the API downloads and verifies the package and what it needs, runs nothing, and
       answers a PLAN: what each kon may do (the permission diff), its tables and migrations, its
       npm packages, its mount, and why it cannot be installed from here, if so;
    3. Install sends the plan's hashes back: what installs is exactly what was reviewed.

  The kons installed from here are listed with Remove (their tables stay). A version the registry
  revokes later is flagged here; it keeps running until someone removes it.
-->
<script lang="ts">
  import {
    Badge,
    Button,
    Card,
    CardContent,
    CardFooter,
    Input,
    Sheet,
    Spinner,
    toast,
  } from "tallao";
  import {
    AlertTriangle,
    Download,
    PackageSearch,
    RefreshCw,
    ShieldCheck,
    Trash2,
  } from "lucide-svelte";
  import { onMount } from "svelte";

  import { api, type ApiError } from "$lib/api";
  import { confirmDialog } from "$lib/confirm.svelte";
  import { t } from "$lib/i18n";
  import { moduleStore } from "$lib/states/modules.svelte";

  interface RegistryInfo {
    configured: boolean;
    hint?: string;
    error?: string;
    registry?: { name: string; url: string; keyId: string; hotMount: boolean };
    revoked?: { id: string; version: string; reason: string }[];
  }
  interface CatalogKon {
    id: string;
    description: string | null;
    license: string | null;
    latest: string | null;
    publisher: string | null;
    installed: string | null;
    advisories: number;
  }
  interface NpmDep {
    name: string;
    range: string;
    found: string | null;
    ok: boolean;
  }
  interface PlannedKon {
    id: string;
    version: string;
    sha256: string;
    keyId: string;
    publisher: string | null;
    direct: boolean;
    name: string;
    description: string;
    license: string | null;
    tables: string[];
    migrations: string[];
    npm: NpmDep[];
    mount: string;
    /** The diff in words, one line each, as the CLI prints it. */
    diffText: string[];
    warnings: string[];
    problems: string[];
  }
  interface Plan {
    id: string;
    expiresAt: string;
    kons: PlannedKon[];
    installable: boolean;
    problems: string[];
    warnings: string[];
    accept: Record<string, string>;
  }
  interface InstalledKon {
    id: string;
    version: string;
    sha256: string | null;
    keyId: string | null;
    finished: boolean;
    mountedHere: boolean;
    unavailableHere: string | null;
  }
  interface InstallResult {
    kons: { id: string; version: string; mounted: boolean; enabled: boolean; reason?: string }[];
    requiresRestart: boolean;
  }

  let info = $state<RegistryInfo | null>(null);
  let kons = $state<CatalogKon[]>([]);
  let installed = $state<InstalledKon[]>([]);
  let query = $state("");
  let loading = $state(true);
  let loadError = $state<string | null>(null);

  let planning = $state<string | null>(null);
  let plan = $state<Plan | null>(null);
  let installing = $state(false);
  let removing = $state<string | null>(null);
  let checking = $state(false);

  const messageOf = (err: unknown) => {
    const e = err as ApiError;
    const hint = typeof e.body?.hint === "string" ? ` ${e.body.hint}` : "";
    return `${e.message}${hint}`;
  };
  const short = (sha: string | null) => (sha ? sha.slice(0, 12) : "");
  const revokedOf = (id: string) => info?.revoked?.find((r) => r.id === id) ?? null;

  async function load() {
    loading = true;
    loadError = null;
    try {
      info = await api.get<RegistryInfo>("/kon-registry");
      const list = await api.get<{ kons: InstalledKon[] }>("/kon-registry/installed");
      installed = list.kons;
      if (info.configured) await search();
    } catch (err) {
      loadError = messageOf(err);
    } finally {
      loading = false;
    }
  }

  async function search() {
    try {
      const q = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : "";
      kons = (await api.get<{ kons: CatalogKon[] }>(`/kon-registry/kons${q}`)).kons;
      loadError = null;
    } catch (err) {
      loadError = messageOf(err);
      kons = [];
    }
  }

  async function review(id: string) {
    planning = id;
    try {
      plan = await api.post<Plan>("/kon-registry/plans", { kon: id });
    } catch (err) {
      toast.error(t("konCatalog.reviewFailed", { name: id }), { description: messageOf(err) });
    } finally {
      planning = null;
    }
  }

  async function install() {
    if (!plan) return;
    installing = true;
    try {
      const r = await api.post<InstallResult>(`/kon-registry/plans/${plan.id}/install`, {
        accept: plan.accept,
      });
      plan = null;
      for (const k of r.kons) {
        if (k.mounted || k.enabled)
          toast.success(t("konCatalog.installed", { name: `${k.id}@${k.version}` }));
        else
          toast.warning(t("konCatalog.installedNotMounted", { name: `${k.id}@${k.version}` }), {
            description: k.reason ?? "",
          });
      }
      if (r.requiresRestart) toast.info(t("konCatalog.restartNeeded"));
      await Promise.all([load(), moduleStore.fetchModules()]);
    } catch (err) {
      toast.error(t("konCatalog.installFailed"), { description: messageOf(err) });
    } finally {
      installing = false;
    }
  }

  async function remove(k: InstalledKon) {
    const ok = await confirmDialog({
      title: t("konCatalog.removeTitle", { name: k.id }),
      description: t("konCatalog.removeDescription"),
      confirmLabel: t("konCatalog.remove"),
    });
    if (!ok) return;
    removing = k.id;
    try {
      const r = await api.delete<{ tablesKept?: string[] }>(
        `/kon-registry/installed/${encodeURIComponent(k.id)}`
      );
      const kept = r?.tablesKept ?? [];
      toast.success(
        t("konCatalog.removed", { name: k.id }),
        kept.length
          ? { description: t("konCatalog.removedTables", { tables: kept.join(", ") }) }
          : {}
      );
      await Promise.all([load(), moduleStore.fetchModules()]);
    } catch (err) {
      toast.error(t("konCatalog.removeFailed", { name: k.id }), { description: messageOf(err) });
    } finally {
      removing = null;
    }
  }

  async function checkRevocations() {
    checking = true;
    try {
      const r = await api.post<{ revoked: { id: string; version: string; reason: string }[] }>(
        "/kon-registry/revocations/check"
      );
      if (info) info = { ...info, revoked: r.revoked };
      if (r.revoked.length === 0) toast.success(t("konCatalog.noRevocations"));
    } catch (err) {
      toast.error(t("konCatalog.checkFailed"), { description: messageOf(err) });
    } finally {
      checking = false;
    }
  }

  onMount(load);
</script>

<div class="catalog">
  {#if loading}
    <Card>
      <CardContent class="catalog-empty">
        <Spinner size="lg" label={t("konCatalog.loading")} />
      </CardContent>
    </Card>
  {:else if info && !info.configured}
    <Card>
      <CardContent class="catalog-empty">
        <PackageSearch size={28} aria-hidden="true" />
        <h2>{t("konCatalog.offTitle")}</h2>
        <p>{info.error ?? info.hint ?? t("konCatalog.offHint")}</p>
      </CardContent>
    </Card>
  {:else}
    {#if info?.registry}
      <p class="catalog-source">
        <ShieldCheck size={14} aria-hidden="true" />
        {t("konCatalog.source", { name: info.registry.name, key: info.registry.keyId })}
        {#if !info.registry.hotMount}
          <Badge variant="warning">{t("konCatalog.restartMode")}</Badge>
        {/if}
      </p>
    {/if}

    {#if info?.revoked?.length}
      <div class="catalog-alert" role="alert">
        <AlertTriangle size={16} aria-hidden="true" />
        <div>
          <strong>{t("konCatalog.revokedTitle")}</strong>
          <ul>
            {#each info.revoked as r}
              <li><code>{r.id}@{r.version}</code> · {r.reason}</li>
            {/each}
          </ul>
          <p>{t("konCatalog.revokedHint")}</p>
        </div>
      </div>
    {/if}

    <!-- Installed from here: empty states stay visible. -->
    <section>
      <div class="catalog-head">
        <h2>{t("konCatalog.installedTitle")}</h2>
        <Badge variant="secondary">{installed.length}</Badge>
        <Button variant="ghost" size="sm" loading={checking} onclick={checkRevocations}>
          <RefreshCw size={14} aria-hidden="true" />
          {t("konCatalog.checkRevocations")}
        </Button>
      </div>
      {#if installed.length === 0}
        <p class="catalog-note">{t("konCatalog.installedNone")}</p>
      {:else}
        <ul class="catalog-installed">
          {#each installed as k}
            <li>
              <code>{k.id}@{k.version}</code>
              {#if !k.finished}
                <Badge variant="error">{t("konCatalog.unfinished")}</Badge>
              {:else if k.unavailableHere}
                <Badge variant="error" title={k.unavailableHere}>
                  {t("konCatalog.unavailableHere")}
                </Badge>
              {:else if revokedOf(k.id)}
                <Badge variant="error">{t("konCatalog.revoked")}</Badge>
              {/if}
              <span class="catalog-hash" title={k.sha256 ?? ""}>{short(k.sha256)}</span>
              <Button
                variant="danger-ghost"
                size="sm"
                loading={removing === k.id}
                disabled={removing === k.id}
                onclick={() => remove(k)}
              >
                <Trash2 size={14} aria-hidden="true" />
                {t("konCatalog.remove")}
              </Button>
            </li>
          {/each}
        </ul>
      {/if}
    </section>

    <section>
      <div class="catalog-head">
        <h2>{t("konCatalog.registryTitle")}</h2>
        <Badge variant="secondary">{kons.length}</Badge>
      </div>
      <form
        class="catalog-search"
        onsubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <Input
          bind:value={query}
          placeholder={t("konCatalog.searchPlaceholder")}
          aria-label={t("konCatalog.searchPlaceholder")}
        />
        <Button type="submit" variant="ghost">{t("konCatalog.search")}</Button>
      </form>
      {#if loadError}
        <p class="catalog-error" role="alert">{loadError}</p>
      {:else if kons.length === 0}
        <p class="catalog-note">{t("konCatalog.registryEmpty")}</p>
      {/if}
      <div class="catalog-grid">
        {#each kons as k}
          <Card>
            <CardContent class="catalog-card">
              <h3>{k.id}</h3>
              <p class="catalog-meta">
                {k.latest ?? t("konCatalog.noVersion")}
                {#if k.license}· {k.license}{/if}
                {#if k.publisher}· {k.publisher}{/if}
              </p>
              {#if k.description}<p class="catalog-desc">{k.description}</p>{/if}
              {#if k.advisories > 0}
                <Badge variant="warning">{t("konCatalog.advisories", { v: k.advisories })}</Badge>
              {/if}
            </CardContent>
            <CardFooter>
              {#if k.installed}
                <Badge variant="success" dot>
                  {t("konCatalog.installedVersion", { v: k.installed })}
                </Badge>
              {:else}
                <Button
                  size="sm"
                  loading={planning === k.id}
                  disabled={planning !== null || !k.latest}
                  onclick={() => review(k.id)}
                >
                  {t("konCatalog.review")}
                </Button>
              {/if}
            </CardFooter>
          </Card>
        {/each}
      </div>
    </section>
  {/if}
</div>

<!-- The review: everything the install will do, before it does it. -->
<Sheet
  open={plan !== null}
  title={plan
    ? t("konCatalog.reviewTitle", { name: plan.kons.find((k) => k.direct)?.id ?? "" })
    : ""}
  description={t("konCatalog.reviewDescription")}
  size="xl"
  onClose={() => (plan = null)}
>
  {#if plan}
    {#if !plan.installable}
      <div class="catalog-alert" role="alert">
        <AlertTriangle size={16} aria-hidden="true" />
        <div>
          <strong>{t("konCatalog.notInstallable")}</strong>
          <ul>
            {#each plan.problems as p}<li>{p}</li>{/each}
          </ul>
        </div>
      </div>
    {/if}
    {#if plan.warnings.length}
      <ul class="catalog-warnings">
        {#each plan.warnings as w}<li>{w}</li>{/each}
      </ul>
    {/if}
    {#each plan.kons as k}
      <article class="plan-kon">
        <header>
          <h3>{k.name} <code>{k.id}@{k.version}</code></h3>
          {#if !k.direct}<Badge variant="secondary">{t("konCatalog.dependency")}</Badge>{/if}
        </header>
        <dl>
          <dt>{t("konCatalog.publisher")}</dt>
          <dd>{k.publisher ?? "—"} <code>{k.keyId}</code></dd>
          <dt>{t("konCatalog.license")}</dt>
          <dd>{k.license ?? "—"}</dd>
          <dt>{t("konCatalog.package")}</dt>
          <dd><code title={k.sha256}>{short(k.sha256)}</code></dd>
          <dt>{t("konCatalog.mount")}</dt>
          <dd><code>{k.mount}</code></dd>
          <dt>{t("konCatalog.tables")}</dt>
          <dd>{k.tables.length ? k.tables.join(", ") : "—"}</dd>
          <dt>{t("konCatalog.migrations")}</dt>
          <dd>{k.migrations.length ? k.migrations.join(", ") : "—"}</dd>
          <dt>{t("konCatalog.npm")}</dt>
          <dd>
            {#if k.npm.length === 0}—{/if}
            {#each k.npm as d}
              <span class:bad={!d.ok}><code>{d.name}@{d.range}</code></span>
            {/each}
          </dd>
        </dl>
        <h4>{t("konCatalog.permissions")}</h4>
        <pre class="plan-diff">{k.diffText.join("\n")}</pre>
      </article>
    {/each}
    <p class="catalog-note">{t("konCatalog.untrustedCode")}</p>
  {/if}
  {#snippet footer()}
    <Button variant="ghost" onclick={() => (plan = null)}>{t("common.cancel")}</Button>
    <Button disabled={!plan?.installable || installing} loading={installing} onclick={install}>
      <Download size={14} aria-hidden="true" />
      {t("konCatalog.install")}
    </Button>
  {/snippet}
</Sheet>

<style>
  .catalog {
    display: flex;
    flex-direction: column;
    gap: 1.5rem;
    min-width: 0;
  }
  :global(.catalog-empty) {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.5rem;
    padding-block: 2.5rem;
    text-align: center;
    color: rgb(var(--ta-text-dim));
  }
  :global(.catalog-empty h2) {
    margin: 0;
    font-size: 1rem;
    color: rgb(var(--ta-text));
  }
  :global(.catalog-empty p) {
    margin: 0;
    max-width: 36rem;
  }
  .catalog-source {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    margin: 0;
    font-size: 0.8125rem;
    color: rgb(var(--ta-text-dim));
  }
  .catalog-head {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin-bottom: 0.75rem;
    color: rgb(var(--ta-text-dim));
  }
  .catalog-head h2 {
    margin: 0;
    font-size: 0.8125rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }
  .catalog-head :global(button) {
    margin-inline-start: auto;
  }
  .catalog-note {
    margin: 0;
    font-size: 0.8125rem;
    color: rgb(var(--ta-text-dim));
  }
  .catalog-error {
    margin: 0 0 0.75rem;
    font-size: 0.8125rem;
    color: rgb(var(--ta-error, var(--ta-accent-2)));
  }
  .catalog-alert {
    display: flex;
    gap: 0.5rem;
    padding: 0.75rem 1rem;
    margin-bottom: 1rem;
    border: 1px solid rgb(var(--ta-warning, var(--ta-accent-2)) / 0.4);
    border-radius: var(--ta-radius-lg);
    font-size: 0.875rem;
  }
  .catalog-alert ul,
  .catalog-warnings {
    margin: 0.25rem 0;
    padding-inline-start: 1.1rem;
    font-size: 0.8125rem;
  }
  .catalog-alert p {
    margin: 0;
    font-size: 0.8125rem;
    color: rgb(var(--ta-text-dim));
  }
  .catalog-installed {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }
  .catalog-installed li {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.5rem;
    padding: 0.375rem 0;
    border-bottom: 1px solid rgb(var(--ta-border));
  }
  .catalog-installed li :global(button) {
    margin-inline-start: auto;
  }
  .catalog-hash {
    font-family: var(--ta-font-mono, monospace);
    font-size: 0.75rem;
    color: rgb(var(--ta-text-dim));
  }
  .catalog-search {
    display: flex;
    gap: 0.5rem;
    margin-bottom: 0.75rem;
    max-width: 32rem;
  }
  .catalog-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 17rem), 1fr));
    gap: 1rem;
  }
  :global(.catalog-card) {
    display: flex;
    flex-direction: column;
    gap: 0.375rem;
  }
  :global(.catalog-card h3) {
    margin: 0;
    font-size: 0.9375rem;
    overflow-wrap: anywhere;
  }
  .catalog-meta,
  .catalog-desc {
    margin: 0;
    font-size: 0.8125rem;
    color: rgb(var(--ta-text-dim));
  }
  .plan-kon {
    padding-block: 1rem;
    border-bottom: 1px solid rgb(var(--ta-border));
  }
  .plan-kon header {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .plan-kon h3 {
    margin: 0;
    font-size: 1rem;
  }
  .plan-kon h4 {
    margin: 0.75rem 0 0.25rem;
    font-size: 0.8125rem;
  }
  .plan-kon dl {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 0.25rem 1rem;
    margin: 0.75rem 0 0;
    font-size: 0.8125rem;
  }
  .plan-kon dt {
    color: rgb(var(--ta-text-dim));
  }
  .plan-kon dd {
    margin: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 0.375rem;
    overflow-wrap: anywhere;
  }
  .bad {
    color: rgb(var(--ta-error, var(--ta-accent-2)));
  }
  .plan-diff {
    margin: 0;
    padding: 0.75rem;
    overflow-x: auto;
    border-radius: var(--ta-radius-md, 0.375rem);
    background: rgb(var(--ta-surface));
    font-size: 0.75rem;
    white-space: pre-wrap;
  }
</style>
