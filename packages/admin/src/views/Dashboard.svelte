<!--
  Home: what needs attention and what happened, instead of shortcut lists that repeated the
  sidebar.

    Attention       what needs someone today, worst first, each with its button (dead jobs
                    can be retried on the spot)
    KPIs            pending approvals, agent calls and failure rate (14 days), API requests (24 h)
    Agent activity  calls and failures per day; the busiest agents
    Recent changes  the approvals audit and the agents' audit log: which agent asked, which
                    person decided
    System status   API, job queue, dead jobs, kons, migrations
    Content         how much there is of each thing, linking to it

  Every block asks only for what this user may read (an editor has no agent logs, request
  traces or system status) and has its own loading, empty and error state. The mapping from
  the API's answers is in `$lib/dashboard.ts`. The page refreshes itself every 30 s while it is
  visible, quietly: no skeletons, and a failed refresh keeps what is on screen.
-->
<script lang="ts">
  import { CircleCheck, Inbox, OctagonAlert, TriangleAlert } from "lucide-svelte";
  import { onMount } from "svelte";

  import { api } from "$lib/api";
  import { isAdmin, isStaff } from "$lib/auth.svelte";
  import Page from "$lib/components/layout/Page.svelte";
  import {
    activitySeries,
    activityTotals,
    attentionItems,
    busiestAgents,
    changesFeed,
    latencyCheck,
    logsOf,
    requestTotals,
    systemChecks,
    timeAgo,
    type AgentLog,
    type AgentName,
    type AttentionItem,
    type AuditEvent,
    type CheckState,
    type OperationRow,
    type SystemCheck,
  } from "$lib/dashboard";
  import { quotaShare, QUOTA_WARN, type HealthReport } from "$lib/health";
  import { getLocale, localeFormat, t } from "$lib/i18n";
  import { approvals } from "$lib/states/approvals.svelte";
  import { countLabel, teamKons } from "$lib/states/team-kons.svelte";
  import { moduleStore } from "$lib/states/modules.svelte";
  import {
    Badge,
    BarChart,
    BarList,
    Button,
    ChartCard,
    DashboardGrid,
    EmptyState,
    KpiCard,
    Skeleton,
    Timeline,
  } from "tallao";

  const DAYS = 14;
  const admin = $derived(isAdmin());
  const staff = $derived(isStaff());
  const locale = localeFormat();

  type Load<T> = { state: "loading" | "ready" | "error"; data: T; error?: string };
  const loading = <T,>(data: T): Load<T> => ({ state: "loading", data });
  /** A quiet refresh keeps what is on screen until the new answer arrives. */
  const begin = <T,>(current: Load<T>, quiet: boolean): Load<T> =>
    quiet ? current : loading(current.data);
  /** A quiet refresh that fails keeps the last good answer instead of an error. */
  const failed = <T,>(current: Load<T>, quiet: boolean, e: unknown, empty: T): Load<T> =>
    quiet && current.state === "ready"
      ? current
      : { state: "error", data: empty, error: message(e) };

  let logs = $state<Load<AgentLog[]>>(loading([]));
  let agents = $state<AgentName[]>([]);
  let audit = $state<Load<AuditEvent[]>>(loading([]));
  let requests = $state<Load<OperationRow[]>>(loading([]));
  let tracesOn = $state(true);
  let system = $state<Load<SystemCheck[]>>(loading([]));
  let deadJobs = $state<Array<{ id: string }> | null>(null);
  let nearQuota = $state<Array<{ id: string; name: string }>>([]);
  let updatedAt = $state<Date | null>(null);
  let retrying = $state(false);
  let retryNote = $state<string | null>(null);
  let counts = $state<
    Load<Array<{ id: string; label: string; value: number | null; href?: string }>>
  >(loading([]));

  const message = (e: unknown) => (e as Error)?.message || t("home.loadFailed");

  async function loadLogs(quiet = false) {
    if (!admin) return;
    logs = begin(logs, quiet);
    try {
      const [body, list] = await Promise.all([
        api.get<unknown>("/api/admin/agents/logs?limit=500"),
        api
          .get<unknown>("/api/v1/agents")
          .then((r) => (Array.isArray(r) ? r : ((r as { data?: unknown[] })?.data ?? [])))
          .catch(() => []),
      ]);
      agents = (list as Array<{ id: string; name?: string }>).map((a) => ({
        id: a.id,
        name: a.name ?? a.id,
      }));
      logs = { state: "ready", data: logsOf(body) };
    } catch (e) {
      logs = failed(logs, quiet, e, []);
    }
  }

  async function loadAudit(quiet = false) {
    if (!staff) return;
    audit = begin(audit, quiet);
    try {
      const r = await api.get<{ events?: AuditEvent[] }>("/api/approvals/audit?limit=30");
      audit = { state: "ready", data: r.events ?? [] };
    } catch (e) {
      audit = failed(audit, quiet, e, []);
    }
  }

  async function loadRequests(quiet = false) {
    if (!admin) return;
    requests = begin(requests, quiet);
    try {
      const r = await api.get<{ enabled?: boolean; operations?: OperationRow[] }>(
        "/api/admin/requests/summary?hours=24"
      );
      tracesOn = r.enabled !== false;
      requests = { state: "ready", data: r.operations ?? [] };
    } catch (e) {
      requests = failed(requests, quiet, e, []);
    }
  }

  async function loadSystem(quiet = false) {
    system = begin(system, quiet);
    const API = import.meta.env.VITE_API_URL ?? "";
    const health = fetch(`${API}/api/health`)
      .then((res) => {
        void res.body?.cancel().catch(() => {});
        return res.ok;
      })
      .catch(() => false);
    // The queue and the migrations are an administrator's to read.
    const [apiOnline, queue, status, report] = await Promise.all([
      health,
      admin
        ? api
            .get<{ worker: string; dead?: Array<{ id: string }> }>("/api/admin/queue")
            .catch(() => null)
        : undefined,
      admin
        ? api
            .get<{ migrations?: { total?: number }; kons?: { total?: number; active?: number } }>(
              "/api/admin/system/status"
            )
            .catch(() => null)
        : undefined,
      // The agents' quotas (an API older than /api/admin/health answers 404: none listed).
      admin ? api.get<HealthReport>("/api/admin/health").catch(() => null) : null,
    ]);
    system = { state: "ready", data: systemChecks({ apiOnline, queue, status }) };
    deadJobs = queue ? (queue.dead ?? []) : null;
    nearQuota = (report?.rateLimits?.agents ?? [])
      .filter((a) => quotaShare(a) >= QUOTA_WARN)
      .map((a) => ({ id: a.id, name: a.name }));
  }

  async function loadCounts(quiet = false) {
    counts = begin(counts, quiet);
    const team = await teamKons.load();
    const kon = (key: string) => !admin || moduleStore.activeKon(key);
    type Wanted = { id: string; label: string; path: string; href?: string };
    const wanted = (
      [
        admin && kon("kon-datasets")
          ? {
              id: "datasets",
              label: t("shell.datasets"),
              path: "/api/datasets/count",
              href: "/datasets",
            }
          : null,
        // Each kon the team works in may offer a count in its kon.json (`admin.count`).
        ...team
          .filter((k) => k.count && kon(k.key))
          .map((k) => ({
            id: `kon:${k.key}`,
            label: countLabel(k.count!.label, getLocale()),
            path: k.count!.path,
            href: `/g/${k.key}`,
          })),
        kon("kon-media")
          ? { id: "media", label: t("shell.media"), path: "/api/media/count", href: "/g/kon-media" }
          : null,
        admin ? { id: "users", label: t("dashboard.users"), path: "/api/users/count" } : null,
      ] as Array<Wanted | null>
    ).filter((w): w is Wanted => w !== null);
    const values = await Promise.all(
      wanted.map((w) =>
        api
          .get<{ count?: number }>(w.path)
          .then((r) => (typeof r.count === "number" ? r.count : null))
          .catch(() => null)
      )
    );
    counts = {
      state: "ready",
      data: wanted.map((w, i) => ({ id: w.id, label: w.label, value: values[i]!, href: w.href })),
    };
  }

  async function loadAll(quiet = false) {
    if (staff) void approvals.refresh();
    await Promise.all([
      loadLogs(quiet),
      loadAudit(quiet),
      loadRequests(quiet),
      loadSystem(quiet),
      // The content counts depend on which kons are on: wait for the module list (admin).
      (admin ? moduleStore.whenLoaded().catch(() => {}) : Promise.resolve()).then(() =>
        loadCounts(quiet)
      ),
    ]);
    updatedAt = new Date();
  }

  const REFRESH_MS = 30_000;
  onMount(() => {
    void loadAll();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void loadAll(true);
    }, REFRESH_MS);
    return () => clearInterval(timer);
  });

  /** Puts every dead job back in the queue, then reads the queue again. */
  async function retryDead() {
    if (!deadJobs || deadJobs.length === 0 || retrying) return;
    retrying = true;
    retryNote = null;
    const results = await Promise.allSettled(
      deadJobs.map((job) => api.post(`/api/admin/queue/${job.id}/retry`, {}))
    );
    const back = results.filter((r) => r.status === "fulfilled").length;
    retryNote =
      back === results.length
        ? t("home.attnRetried", { n: number(back) })
        : t("home.attnRetriedSome", { n: number(back), total: number(results.length) });
    retrying = false;
    await loadSystem(true);
  }

  const series = $derived(activitySeries(logs.data, DAYS));
  const totals = $derived(activityTotals(series));
  const ranking = $derived(
    busiestAgents(logs.data, agents, 5, series[0]?.day).map((row) => ({
      ...row,
      note: row.note ? t("home.failuresNote", { n: row.note }) : undefined,
    }))
  );
  const reqs = $derived(requestTotals(requests.data));
  const feed = $derived(changesFeed(audit.data, admin ? logs.data : [], agents, t));
  const feedLines = $derived(
    feed.map((item) => ({
      date: timeAgo(item.at, locale),
      title: item.count > 1 ? t("home.repeated", { title: item.title, n: item.count }) : item.title,
      description:
        item.agent && item.person
          ? t("home.byAgentAndPerson", { agent: item.agent, person: item.person })
          : item.agent
            ? t("home.byAgent", { agent: item.agent })
            : item.person
              ? t("home.byPerson", { person: item.person })
              : undefined,
      tag: item.agent ? t("record.tagAgent") : undefined,
      tone: item.tone,
      href: item.href,
    }))
  );
  const feedLoading = $derived(audit.state === "loading" || (admin && logs.state === "loading"));
  const feedError = $derived(audit.state === "error" ? audit.error : undefined);

  const dayLabel = (iso: string) =>
    new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC" }).format(
      new Date(`${iso}T00:00:00Z`)
    );
  const chartData = $derived(series.map((d) => ({ ...d, label: dayLabel(d.day) })));

  const CHECK_LABEL: Record<SystemCheck["id"], () => string> = {
    api: () => t("home.checkApi"),
    queue: () => t("home.checkQueue"),
    deadJobs: () => t("home.checkDeadJobs"),
    kons: () => t("home.checkKons"),
    migrations: () => t("home.checkMigrations"),
    latency: () => t("home.checkLatency"),
  };
  const STATE_LABEL: Record<CheckState, () => string> = {
    ok: () => t("home.stateOk"),
    warn: () => t("home.stateWarn"),
    down: () => t("home.stateDown"),
    unknown: () => t("home.stateUnknown"),
  };
  const STATE_VARIANT = {
    ok: "success",
    warn: "warning",
    down: "error",
    unknown: "default",
  } as const;
  const CHECK_HREF: Partial<Record<SystemCheck["id"], string>> = {
    api: "/health",
    queue: "/activity?tab=queue",
    deadJobs: "/activity?tab=queue",
    kons: "/kons",
    latency: "/health",
  };
  // The slowest route's p95 joins the checks once the request summary is in (admin only).
  const checks = $derived(
    admin && requests.state === "ready" && tracesOn && reqs.slowest
      ? [...system.data, latencyCheck(Number(reqs.slowest.p95_ms))]
      : system.data
  );
  const number = (n: number) => n.toLocaleString(locale);

  // ── What needs someone today ─────────────────────────────────────────────────────
  const attention = $derived(
    attentionItems({
      pending: staff ? approvals.pendingItems : null,
      dead: deadJobs,
      checks: system.state === "ready" ? system.data : [],
      serverErrors: admin && requests.state === "ready" && tracesOn ? reqs.errors : null,
      agentFailures: series[series.length - 1]?.failures ?? 0,
      nearQuota,
    })
  );
  const attentionLoading = $derived(system.state === "loading");
  /** "1 server error", "3 server errors": the key with `One` for a count of one. */
  const counted = (key: string, n: number) => t(n === 1 ? `${key}One` : key, { n: number(n) });
  const ATTENTION_TEXT: Record<AttentionItem["id"], (item: AttentionItem) => string> = {
    systemDown: (i) => counted("home.attnSystemDown", i.count),
    deadJobs: (i) => counted("home.attnDeadJobs", i.count),
    approvals: (i) => counted("home.attnApprovals", i.count),
    serverErrors: (i) => counted("home.attnServerErrors", i.count),
    agentFailures: (i) => counted("home.attnAgentFailures", i.count),
    quota: (i) =>
      i.count > 1
        ? t("home.attnQuotaMany", { name: i.subject ?? "", more: number(i.count - 1) })
        : t("home.attnQuotaOne", { name: i.subject ?? "" }),
  };
  const ATTENTION_GO: Record<AttentionItem["id"], () => string> = {
    systemDown: () => t("home.attnGoHealth"),
    deadJobs: () => t("home.attnGoQueue"),
    approvals: () => t("home.attnGoApprovals"),
    serverErrors: () => t("home.attnGoRequests"),
    agentFailures: () => t("home.attnGoActivity"),
    quota: () => t("home.attnGoLimits"),
  };
  const ATTENTION_ICON = { error: OctagonAlert, warning: TriangleAlert, accent: Inbox } as const;
  const updatedText = $derived(
    updatedAt ? new Intl.DateTimeFormat(locale, { timeStyle: "medium" }).format(updatedAt) : ""
  );
</script>

<Page title={t("shell.home")} description={t("dashboard.overviewOfYourKitsudenCms")}>
  {#snippet actions()}
    {#if updatedText}
      <span class="kitsuden-home-live" data-testid="home-live">
        <Badge variant="success" size="sm" pulse>{t("home.live")}</Badge>
        <span>{t("home.updatedAt", { time: updatedText })}</span>
      </span>
    {/if}
    <Button variant="secondary" onclick={() => loadAll()}>{t("dashboard.refresh")}</Button>
    {#if staff && approvals.pendingItems > 0}
      <Button href="/approvals" data-testid="review-approvals">
        {t("home.reviewApprovals", { n: approvals.pendingItems })}
      </Button>
    {/if}
  {/snippet}

  <DashboardGrid columns={4}>
    <ChartCard
      title={t("home.attentionTitle")}
      description={t("home.attentionHint")}
      span={4}
      level={2}
    >
      {#if attentionLoading}
        <Skeleton lines={3} />
      {:else if attention.length === 0}
        <p class="kitsuden-home-calm" data-testid="attention-none">
          <CircleCheck size={18} aria-hidden="true" class="kitsuden-home-calm-icon" />
          {t("home.attentionNone")}
        </p>
      {:else}
        <ul class="kitsuden-home-attention" data-testid="attention">
          {#each attention as item (item.id)}
            {@const Icon = ATTENTION_ICON[item.tone]}
            <li class="kitsuden-home-attention-row kitsuden-home-attention--{item.tone}">
              <Icon size={18} aria-hidden="true" class="kitsuden-home-attention-icon" />
              <span class="kitsuden-home-attention-text">{ATTENTION_TEXT[item.id](item)}</span>
              <span class="kitsuden-home-attention-actions">
                {#if item.action === "retryDead"}
                  <Button
                    size="sm"
                    onclick={retryDead}
                    disabled={retrying}
                    data-testid="retry-dead"
                  >
                    {retrying ? t("home.attnRetrying") : t("home.attnRetryAll")}
                  </Button>
                {/if}
                <Button size="sm" variant="secondary" href={item.href}>
                  {ATTENTION_GO[item.id]()}
                </Button>
              </span>
            </li>
          {/each}
        </ul>
      {/if}
      {#if retryNote}
        <p class="kitsuden-home-note" role="status">{retryNote}</p>
      {/if}
    </ChartCard>

    {#if staff}
      <KpiCard
        label={t("home.pendingApprovals")}
        value={approvals.pendingItems}
        {locale}
        goodWhen="none"
      />
    {/if}
    {#if admin}
      {#if logs.state === "loading"}
        <div class="kitsuden-home-kpi"><Skeleton height="6.5rem" /></div>
        <div class="kitsuden-home-kpi"><Skeleton height="6.5rem" /></div>
      {:else}
        <KpiCard
          label={t("home.agentCalls", { days: DAYS })}
          value={logs.state === "error" ? "—" : totals.calls}
          delta={logs.state === "error" ? null : totals.delta}
          deltaLabel={t("home.vsEarlierHalf")}
          goodWhen="none"
          trend={series.map((d) => d.calls)}
          {locale}
        />
        <KpiCard
          label={t("home.failureRate")}
          value={logs.state === "error" ? "—" : totals.failureRate}
          unit="%"
          trend={series.map((d) => d.failures)}
          {locale}
        />
      {/if}
      {#if requests.state === "loading"}
        <div class="kitsuden-home-kpi"><Skeleton height="6.5rem" /></div>
      {:else}
        <KpiCard
          label={t("home.requests24h")}
          value={requests.state === "error" || !tracesOn ? "—" : reqs.requests}
          unit={requests.state === "ready" && tracesOn
            ? t("home.errorsUnit", { n: number(reqs.errors) })
            : undefined}
          {locale}
        />
      {/if}
    {/if}

    {#if admin}
      <ChartCard
        title={t("home.agentActivity")}
        description={t("home.agentActivityHint", { days: DAYS })}
        span={3}
        level={2}
      >
        {#snippet toolbar()}
          <Button variant="ghost" size="sm" href="/activity?tab=agents">
            {t("dashboard.viewAll")}
          </Button>
        {/snippet}
        {#if logs.state === "loading"}
          <Skeleton height="14rem" />
        {:else if logs.state === "error"}
          <EmptyState
            variant="error"
            size="sm"
            level={null}
            description={logs.error}
            onRetry={loadLogs}
          />
        {:else if totals.calls === 0}
          <EmptyState
            size="sm"
            level={null}
            title={t("home.noAgentActivity")}
            description={t("home.noAgentActivityHint")}
            actionLabel={t("shell.agents")}
            actionHref="/agents"
          />
        {:else}
          <!-- Bars, not a line: daily counts with empty days in between read as a slope on a
               line chart. -->
          <BarChart
            data={chartData}
            x="label"
            series={[
              { key: "calls", label: t("home.seriesCalls") },
              { key: "failures", label: t("home.seriesFailures") },
            ]}
            title={t("home.agentActivity")}
            hideTitle
            height={240}
            {locale}
          />
        {/if}
      </ChartCard>

      <ChartCard
        title={t("home.busiestAgents")}
        description={t("home.busiestAgentsHint")}
        level={2}
      >
        {#if logs.state === "loading"}
          <Skeleton lines={5} />
        {:else if logs.state === "error"}
          <EmptyState
            variant="error"
            size="sm"
            level={null}
            description={logs.error}
            onRetry={loadLogs}
          />
        {:else}
          <BarList
            data={ranking}
            ariaLabel={t("home.busiestAgents")}
            {locale}
            emptyText={t("home.noAgentActivity")}
          />
        {/if}
      </ChartCard>
    {/if}

    {#if staff}
      <ChartCard
        title={t("home.recentChanges")}
        description={t("home.recentChangesHint")}
        span={admin ? 2 : 3}
        level={2}
      >
        {#snippet toolbar()}
          {#if admin}
            <Button variant="ghost" size="sm" href="/activity?tab=audit">
              {t("dashboard.viewAll")}
            </Button>
          {/if}
        {/snippet}
        {#if feedLoading}
          <Skeleton lines={6} />
        {:else if feedError}
          <EmptyState
            variant="error"
            size="sm"
            level={null}
            description={feedError}
            onRetry={loadAudit}
          />
        {:else if feedLines.length === 0}
          <EmptyState
            size="sm"
            level={null}
            title={t("dashboard.noRecentActivity")}
            description={t("home.noChangesHint")}
          />
        {:else}
          <div data-testid="changes-feed">
            <Timeline items={feedLines} ariaLabel={t("home.recentChanges")} {locale} />
          </div>
        {/if}
      </ChartCard>
    {/if}

    <ChartCard title={t("dashboard.systemStatus")} span={admin ? 2 : 1} level={2}>
      {#if system.state === "loading"}
        <Skeleton lines={4} />
      {:else}
        <ul class="kitsuden-home-checks" data-testid="system-status">
          {#each checks as check (check.id)}
            <li>
              {#if CHECK_HREF[check.id]}
                <a href={CHECK_HREF[check.id]}>{CHECK_LABEL[check.id]()}</a>
              {:else}
                <span>{CHECK_LABEL[check.id]()}</span>
              {/if}
              <span class="kitsuden-home-check-value">
                {#if check.value && check.id !== "queue"}<span>{check.value}</span>{/if}
                <Badge variant={STATE_VARIANT[check.state]} size="sm" dot>
                  {STATE_LABEL[check.state]()}
                </Badge>
              </span>
            </li>
          {/each}
        </ul>
        {#if admin && requests.state === "ready" && tracesOn && reqs.slowest}
          <p class="kitsuden-home-note">
            <code>{reqs.slowest.method} {reqs.slowest.route}</code>
            · {t("home.denials", { n: number(reqs.denials) })}
          </p>
        {/if}
      {/if}
    </ChartCard>

    {#if counts.state === "loading"}
      {#each Array(admin ? 4 : 2) as _}
        <div class="kitsuden-home-kpi"><Skeleton height="5.5rem" /></div>
      {/each}
    {:else}
      {#each counts.data as item (item.id)}
        <svelte:element
          this={item.href ? "a" : "div"}
          class="kitsuden-home-count"
          class:kitsuden-home-count-zero={item.value === 0}
          href={item.href}
          data-testid="count-{item.id}"
        >
          <KpiCard label={item.label} value={item.value ?? "—"} {locale} />
        </svelte:element>
      {/each}
    {/if}
  </DashboardGrid>
</Page>

<style>
  .kitsuden-home-live {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.75rem;
    color: rgb(var(--kitsuden-subtle));
    font-variant-numeric: tabular-nums;
  }
  .kitsuden-home-calm {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin: 0;
    font-size: 0.875rem;
    color: rgb(var(--ta-text-dim));
  }
  .kitsuden-home-calm :global(.kitsuden-home-calm-icon) {
    color: rgb(var(--ta-success));
  }
  .kitsuden-home-attention {
    display: flex;
    flex-direction: column;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .kitsuden-home-attention-row {
    --tone: var(--ta-accent);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 0.75rem;
    padding: 0.625rem 0;
    border-bottom: 1px solid rgb(var(--ta-border) / 0.6);
  }
  .kitsuden-home-attention-row:last-child {
    border-bottom: none;
  }
  .kitsuden-home-attention--error {
    --tone: var(--ta-danger);
  }
  .kitsuden-home-attention--warning {
    --tone: var(--ta-warning);
  }
  .kitsuden-home-attention-row :global(.kitsuden-home-attention-icon) {
    flex-shrink: 0;
    color: rgb(var(--tone));
  }
  .kitsuden-home-attention-text {
    flex: 1 1 14rem;
    min-width: 0;
    font-size: 0.875rem;
  }
  .kitsuden-home-attention-actions {
    display: inline-flex;
    gap: 0.5rem;
  }
  .kitsuden-home-kpi {
    min-width: 0;
  }
  .kitsuden-home-count {
    display: block;
    min-width: 0;
    color: inherit;
    text-decoration: none;
    border-radius: var(--ta-radius-lg);
  }
  /* Nothing yet: still shown, but quieter than the counts that have something. */
  .kitsuden-home-count-zero {
    opacity: 0.55;
  }
  .kitsuden-home-count-zero:hover,
  .kitsuden-home-count-zero:focus-visible {
    opacity: 1;
  }
  .kitsuden-home-count:focus-visible {
    outline: 2px solid rgb(var(--ta-accent) / 0.6);
    outline-offset: 2px;
  }
  .kitsuden-home-count[href]:hover :global(.ta-kpi) {
    border-color: rgb(var(--ta-accent) / 0.5);
  }
  .kitsuden-home-checks {
    display: flex;
    flex-direction: column;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .kitsuden-home-checks li {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.5rem 0;
    font-size: 0.875rem;
    border-bottom: 1px solid rgb(var(--ta-border) / 0.6);
  }
  .kitsuden-home-checks li:last-child {
    border-bottom: none;
  }
  .kitsuden-home-checks a {
    color: inherit;
    text-decoration: underline;
    text-decoration-color: rgb(var(--ta-text-dim) / 0.5);
    text-underline-offset: 3px;
  }
  .kitsuden-home-check-value {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    color: rgb(var(--ta-text-dim));
  }
  .kitsuden-home-note {
    margin: 0.75rem 0 0;
    font-size: 0.8125rem;
    color: rgb(var(--ta-text-dim));
    overflow-wrap: anywhere;
  }
</style>
