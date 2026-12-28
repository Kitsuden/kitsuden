<!--
  Kons → Catalog: install a kon from the signed registry, in one click, after reviewing it
  (docs/kons/one-click-install.md). Administrators only; the API checks it too.

    1. browse the registry (its index is verified on every load): search and filter here, with
       each card saying whether the kon installs from this panel BEFORE anything is downloaded;
    2. Review → the API downloads and verifies the package and what it needs, runs nothing, and
       answers a PLAN: what each kon may do (the permission diff), its tables and migrations, its
       npm packages, its mount, and why it cannot be installed from here, if so;
    3. Install sends the plan's hashes back: what installs is exactly what was reviewed;
    4. what is left to do stays on screen until closed: the settings, the scopes to grant, or the
       restart a kon waits for.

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
    Select,
    Sheet,
    Spinner,
    toast,
  } from "tallao";
  import {
    AlertTriangle,
    CheckCircle2,
    Download,
    PackageSearch,
    RefreshCw,
    ShieldCheck,
    Trash2,
  } from "lucide-svelte";
  import { onMount } from "svelte";

  import { api, type ApiError } from "$lib/api";
  import KonIcon from "$lib/components/KonIcon.svelte";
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
  /** Whether it installs from here, told by the signed index before any download. */
  interface PanelInstall {
    status: "now" | "restart" | "needs_image" | "unknown";
    reason: string | null;
    missing: string[];
  }
  interface CatalogKon {
    id: string;
    name: string | null;
    category: string | null;
    maturity: string | null;
    icon: string | null;
    keywords: string[];
    brings: string[];
    panel: PanelInstall;
    installedFrom: string | null;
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
    permissions: { scopes: string[]; hosts: string[]; sensitive: string[] } | null;
    warnings: string[];
    problems: string[];
    activation: "now" | "restart";
    restartReason: string | null;
  }
  interface PlanIssue {
    kon: string;
    code: string;
    remedy: "cli" | "image" | "restart" | "none";
    detail?: string[];
  }
  interface Plan {
    id: string;
    expiresAt: string;
    kons: PlannedKon[];
    installable: boolean;
    requiresRestart: boolean;
    problems: string[];
    issues: PlanIssue[];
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
    waitsForRestart: string | null;
  }
  interface InstallResult {
    kons: {
      id: string;
      version: string;
      mounted: boolean;
      enabled: boolean;
      waitsForRestart?: true;
      reason?: string;
      next: { guide: string; scopes: string[]; settings: string[]; repository: string | null };
    }[];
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
  /** The last install, on screen until closed: what is left to do. */
  let done = $state<InstallResult | null>(null);

  let category = $state("");
  let availability = $state("");
  const categories = $derived(
    [...new Set(kons.map((k) => k.category).filter((c): c is string => c !== null))].sort()
  );
  // The whole index is here already: filtering does not ask the server again.
  const shown = $derived.by(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return kons.filter((k) => {
      if (category && k.category !== category) return false;
      if (availability === "ready" && (k.installed || k.panel.status === "needs_image"))
        return false;
      if (availability === "installed" && !k.installed) return false;
      const text = [k.id, k.name, k.description, k.category, ...k.keywords].join(" ").toLowerCase();
      return words.every((w) => text.includes(w));
    });
  });
  const filtering = $derived(Boolean(query.trim() || category || availability));
  const clearFilters = () => {
    query = "";
    category = "";
    availability = "";
  };
  const categoryLabel = (c: string) => c.charAt(0).toUpperCase() + c.slice(1);

  /** What to build the image with, when npm packages are all that is missing. */
  const imagePackages = $derived([
    ...new Set(
      plan?.issues.filter((i) => i.code === "npm_missing").flatMap((i) => i.detail ?? []) ?? []
    ),
  ]);

  const messageOf = (err: unknown) => {
    const e = err as ApiError;
    const hint = typeof e.body?.hint === "string" ? ` ${e.body.hint}` : "";
    return `${e.message}${hint}`;
  };
  const short = (sha: string | null) => (sha ? sha.slice(0, 12) : "");
  const revokedOf = (id: string) => info?.revoked?.find((r) => r.id === id) ?? null;

  async function load() {
    // Only the first load blanks the view: after an install or a removal the list stays put.
    loading = info === null;
    loadError = null;
    try {
      info = await api.get<RegistryInfo>("/kon-registry");
      const list = await api.get<{ kons: InstalledKon[] }>("/kon-registry/installed");
      installed = list.kons;
      if (info.configured) await loadCatalog();
    } catch (err) {
      loadError = messageOf(err);
    } finally {
      loading = false;
    }
  }

  async function loadCatalog() {
    try {
      kons = (await api.get<{ kons: CatalogKon[] }>("/kon-registry/kons")).kons;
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
      done = r;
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

    {#if done}
      <div class="catalog-done" role="status">
        <CheckCircle2 size={18} aria-hidden="true" />
        <div>
          {#each done.kons as k}
            <h2>
              {#if !k.enabled}
                {t("konCatalog.installedNotMounted", { name: `${k.id}@${k.version}` })}
              {:else if k.waitsForRestart}
                {t("konCatalog.installedWaits", { name: `${k.id}@${k.version}` })}
              {:else}
                {t("konCatalog.installed", { name: `${k.id}@${k.version}` })}
              {/if}
            </h2>
            {#if k.reason && !k.mounted}<p>{k.reason}</p>{/if}
            <ul>
              {#if k.next.settings.length}
                <li>{t("konCatalog.nextSettings", { settings: k.next.settings.join(", ") })}</li>
              {/if}
              {#if k.next.scopes.length}
                <li>
                  <details>
                    <summary>{t("konCatalog.nextScopes", { n: k.next.scopes.length })}</summary>
                    <code class="catalog-scopes">{k.next.scopes.join("\n")}</code>
                  </details>
                </li>
              {/if}
              <li>{t("konCatalog.nextGuide")} <code>{k.next.guide}</code></li>
            </ul>
          {/each}
          {#if done.requiresRestart}<p><strong>{t("konCatalog.restartNeeded")}</strong></p>{/if}
          <div class="catalog-actions">
            <Button size="sm" href="/kons">{t("konCatalog.openKons")}</Button>
            <Button size="sm" variant="ghost" onclick={() => (done = null)}>
              {t("common.close")}
            </Button>
          </div>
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
              {:else if k.waitsForRestart}
                <Badge variant="warning" title={k.waitsForRestart}>
                  {t("konCatalog.waitsForRestart")}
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
        <Badge variant="secondary">
          {filtering ? `${shown.length} / ${kons.length}` : kons.length}
        </Badge>
      </div>
      <div class="catalog-search" role="search">
        <Input
          type="search"
          bind:value={query}
          placeholder={t("konCatalog.searchPlaceholder")}
          aria-label={t("konCatalog.searchPlaceholder")}
        />
        <Select bind:value={category} aria-label={t("konCatalog.category")}>
          <option value="">{t("konCatalog.allCategories")}</option>
          {#each categories as c}<option value={c}>{categoryLabel(c)}</option>{/each}
        </Select>
        <Select bind:value={availability} aria-label={t("konCatalog.availability")}>
          <option value="">{t("konCatalog.anyAvailability")}</option>
          <option value="ready">{t("konCatalog.readyToInstall")}</option>
          <option value="installed">{t("konCatalog.alreadyInstalled")}</option>
        </Select>
      </div>
      {#if loadError}
        <p class="catalog-error" role="alert">{loadError}</p>
      {:else if shown.length === 0}
        <p class="catalog-note">
          {t("konCatalog.registryEmpty")}
          {#if filtering}
            <Button variant="ghost" size="sm" onclick={clearFilters}>
              {t("konCatalog.clearFilters")}
            </Button>
          {/if}
        </p>
      {/if}
      <div class="catalog-grid">
        {#each shown as k (k.id)}
          <Card>
            <CardContent class="catalog-card">
              <div class="catalog-title">
                <KonIcon name={k.icon} size={18} />
                <h3>{k.name ?? k.id}</h3>
                {#if k.maturity && k.maturity !== "stable"}
                  <Badge variant={k.maturity === "experimental" ? "error" : "warning"}>
                    {k.maturity === "experimental" ? t("kons.experimental") : t("kons.beta")}
                  </Badge>
                {/if}
              </div>
              <p class="catalog-meta">
                {#if k.name}<code>{k.id}</code> ·{/if}
                {k.latest ?? t("konCatalog.noVersion")}
                {#if k.category}· {categoryLabel(k.category)}{/if}
                {#if k.publisher}· {k.publisher}{/if}
              </p>
              {#if k.description}<p class="catalog-desc" title={k.description}>
                  {k.description}
                </p>{/if}
              {#if !k.installed}
                {#if k.brings.length}
                  <p class="catalog-meta">
                    {t("konCatalog.brings", { kons: k.brings.join(", ") })}
                  </p>
                {/if}
                {#if k.panel.status === "restart"}
                  <p class="catalog-meta">{t("konCatalog.panelRestart")}</p>
                {:else if k.panel.status === "needs_image"}
                  <p class="catalog-meta">
                    {t("konCatalog.panelNeedsImage", { packages: k.panel.missing.join(", ") })}
                  </p>
                {/if}
              {/if}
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
                  variant={k.panel.status === "needs_image" ? "ghost" : "primary"}
                  loading={planning === k.id}
                  disabled={planning !== null || !k.latest}
                  onclick={() => review(k.id)}
                  ariaLabel={t("konCatalog.reviewNamed", { name: k.name ?? k.id })}
                >
                  {k.panel.status === "needs_image"
                    ? t("konCatalog.howTo")
                    : t("konCatalog.review")}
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
          {#if imagePackages.length}
            <p>{t("konCatalog.buildWith")}</p>
            <pre class="plan-diff">--build-arg KITSUDEN_KON_PACKAGES="{imagePackages.join(
                " "
              )}"</pre>
          {/if}
        </div>
      </div>
    {/if}
    {#if plan.installable && plan.requiresRestart}
      <p class="catalog-restart">
        <RefreshCw size={14} aria-hidden="true" />
        {t("konCatalog.planRestart")}
      </p>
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
        <ul class="plan-summary">
          <li>{t("konCatalog.sumRoutes", { mount: k.mount })}</li>
          <li>
            {k.tables.length
              ? t("konCatalog.sumTables", { n: k.tables.length })
              : t("konCatalog.sumNoTables")}
          </li>
          <li>
            {k.permissions?.hosts.length
              ? t("konCatalog.sumHosts", { hosts: k.permissions.hosts.join(", ") })
              : t("konCatalog.sumNoHosts")}
          </li>
          {#if k.permissions?.sensitive.length}
            <li>
              <details>
                <summary>
                  {t("konCatalog.sumSensitive", { n: k.permissions.sensitive.length })}
                </summary>
                <span class="catalog-meta">{k.permissions.sensitive.join(", ")}</span>
              </details>
            </li>
          {/if}
          {#if k.restartReason && plan.kons.length > 1}
            <li>{t("konCatalog.panelRestart")}</li>
          {/if}
        </ul>
        <details>
          <summary>{t("konCatalog.details")}</summary>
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
        </details>
      </article>
    {/each}
    <p class="catalog-note">{t("konCatalog.untrustedCode")}</p>
  {/if}
  {#snippet footer()}
    <Button variant="ghost" onclick={() => (plan = null)}>{t("common.cancel")}</Button>
    <Button disabled={!plan?.installable || installing} loading={installing} onclick={install}>
      <Download size={14} aria-hidden="true" />
      {plan && plan.kons.length > 1
        ? t("konCatalog.installMany", { n: plan.kons.length })
        : t("konCatalog.install")}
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
    display: grid;
    grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) minmax(0, 1fr);
    gap: 0.5rem;
    margin-bottom: 0.75rem;
    max-width: 48rem;
  }
  @media (max-width: 40rem) {
    .catalog-search {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .catalog-title {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .catalog-title h3 {
    flex: 1;
    min-width: 0;
  }
  .catalog-done {
    display: flex;
    gap: 0.75rem;
    padding: 1rem;
    border: 1px solid rgb(var(--ta-border));
    border-radius: var(--ta-radius-lg);
    background: rgb(var(--ta-surface));
    font-size: 0.8125rem;
  }
  .catalog-done > div {
    min-width: 0;
  }
  .catalog-done h2 {
    margin: 0;
    font-size: 0.9375rem;
  }
  .catalog-done p {
    margin: 0.25rem 0;
  }
  .catalog-done ul,
  .plan-summary {
    list-style: disc;
    margin: 0.375rem 0 0.75rem;
    padding-inline-start: 1.1rem;
  }
  .plan-summary {
    font-size: 0.875rem;
    overflow-wrap: anywhere;
  }
  .catalog-scopes {
    display: block;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .catalog-actions {
    display: flex;
    gap: 0.5rem;
    margin-top: 0.5rem;
  }
  .catalog-restart {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin: 0;
    font-size: 0.875rem;
  }
  summary {
    cursor: pointer;
  }
  .catalog-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 17rem), 1fr));
    gap: 1rem;
  }
  /* The footers of a row line up whatever each card says. */
  .catalog-grid > :global(.ta-card) {
    display: flex;
    flex-direction: column;
  }
  :global(.catalog-card) {
    flex: 1;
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
  /* The whole text is in the title and in the review. */
  .catalog-desc {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    overflow: hidden;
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
