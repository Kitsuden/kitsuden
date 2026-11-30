<!--
  Health: how the API itself is doing, for an administrator. Kitsuden's own wall, next to
  whatever watches the rest of the stack (Grafana reads the same numbers from `/metrics`).

    Headline   availability against its SLO, p95 latency, requests per minute, error budget
    Tiles      API, database, cache, realtime, storage, job queue, dead jobs, Postgres pool, memory
    Charts     requests and 5xx per minute; p95 per minute (the last hour)
    Alerts     the API's symptom alerts (they page) and cause alerts (a ticket)
    Routes     the busiest routes, with their mean latency and 5xx
    Limits     429s in the window, and each active agent's use against its quotas right now

  One request (`GET /api/admin/health`) plus the queue; it refreshes every 30 s while the tab is
  visible. The mapping is in `$lib/health.ts`.
-->
<script lang="ts">
  import {
    Cable,
    Cpu,
    Database,
    HardDrive,
    Hourglass,
    Layers,
    OctagonAlert,
    Radio,
    Server,
    Zap,
  } from "lucide-svelte";
  import { onMount } from "svelte";

  import { api } from "$lib/api";
  import { isAdmin } from "$lib/auth.svelte";
  import Page from "$lib/components/layout/Page.svelte";
  import {
    healthTiles,
    healthyShare,
    minuteRows,
    percent,
    quotaShare,
    QUOTA_WARN,
    type AgentQuota,
    type HealthReport,
    type QueueState,
    type TileId,
    type TileStatus,
  } from "$lib/health";
  import { localeFormat, t } from "$lib/i18n";
  import {
    Alert,
    BarList,
    Button,
    ChartCard,
    DashboardGrid,
    EmptyState,
    Gauge,
    KpiCard,
    LineChart,
    Skeleton,
    StatusTile,
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
    UsageMeter,
  } from "$lib/tallao";

  const REFRESH_MS = 30_000;
  const admin = $derived(isAdmin());
  const locale = localeFormat();

  let report = $state<HealthReport | null>(null);
  let queue = $state<QueueState | null>(null);
  let phase = $state<"loading" | "ready" | "error">("loading");
  let error = $state<string | undefined>();

  async function load() {
    if (!admin) return;
    try {
      const [r, q] = await Promise.all([
        api.get<HealthReport>("/api/admin/health"),
        api.get<QueueState>("/api/admin/queue").catch(() => null),
      ]);
      report = r;
      queue = q;
      phase = "ready";
      error = undefined;
    } catch (e) {
      // Keep the last good report on screen; say that this refresh failed.
      error = (e as Error)?.message || t("health.loadFailed");
      if (!report) phase = "error";
    }
  }

  onMount(() => {
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  });

  const tiles = $derived(healthTiles(report, queue, locale));
  const share = $derived(healthyShare(tiles));
  const rows = $derived(report ? minuteRows(report.series, locale) : []);
  const slo = $derived(report?.slo);
  const alerts = $derived(report ? [...report.alerts.symptoms, ...report.alerts.causes] : []);
  const routes = $derived(
    (report?.routes ?? []).map((r) => ({
      label: r.route,
      value: r.total,
      note: t("health.routeNote", {
        ms: r.avgLatency.toLocaleString(locale),
        errors: r.serverErrors.toLocaleString(locale),
      }),
    }))
  );
  const checkedAt = $derived(
    report
      ? new Intl.DateTimeFormat(locale, { timeStyle: "medium" }).format(
          new Date(report.generatedAt)
        )
      : ""
  );

  const TILE_LABEL: Record<TileId, () => string> = {
    api: () => t("health.tileApi"),
    database: () => t("health.tileDatabase"),
    cache: () => t("health.tileCache"),
    realtime: () => t("health.tileRealtime"),
    storage: () => t("health.tileStorage"),
    queue: () => t("health.tileQueue"),
    deadJobs: () => t("health.tileDeadJobs"),
    pool: () => t("health.tilePool"),
    memory: () => t("health.tileMemory"),
    rateLimits: () => t("health.tileRateLimits"),
  };
  const TILE_ICON = {
    api: Server,
    database: Database,
    cache: Zap,
    realtime: Radio,
    storage: HardDrive,
    queue: Layers,
    deadJobs: OctagonAlert,
    pool: Cable,
    memory: Cpu,
    rateLimits: Hourglass,
  } as const;
  const TILE_HREF: Partial<Record<TileId, string>> = {
    queue: "/activity?tab=queue",
    deadJobs: "/activity?tab=queue",
    rateLimits: "#rate-limits",
  };
  const limits = $derived(report?.rateLimits);
  const QUOTA_COLUMNS: Array<{
    used: keyof AgentQuota;
    max: keyof AgentQuota;
    label: () => string;
    /** The short name inside the meter (the column header says the rest). */
    unit: () => string;
  }> = [
    {
      used: "requestsThisMinute",
      max: "requestsPerMinute",
      label: () => t("health.quotaMinute"),
      unit: () => t("health.quotaMinuteUnit"),
    },
    {
      used: "writesToday",
      max: "writesPerDay",
      label: () => t("health.quotaWrites"),
      unit: () => t("health.quotaWritesUnit"),
    },
    {
      used: "unitsToday",
      max: "budgetUnitsPerDay",
      label: () => t("health.quotaUnits"),
      unit: () => t("health.quotaUnitsUnit"),
    },
  ];
  const STATUS_LABEL: Record<TileStatus, () => string> = {
    ok: () => t("home.stateOk"),
    warn: () => t("home.stateWarn"),
    down: () => t("home.stateDown"),
    unknown: () => t("home.stateUnknown"),
  };
  const shareTone = $derived(share === 100 ? "success" : share >= 75 ? "warning" : "error");
</script>

<Page title={t("shell.health")} description={t("health.description")}>
  {#snippet actions()}
    {#if checkedAt}
      <span class="kitsuden-health-checked" aria-live="polite">
        {t("health.checkedAt", { time: checkedAt })}
      </span>
    {/if}
    <Button variant="secondary" onclick={load}>{t("dashboard.refresh")}</Button>
  {/snippet}

  {#if !admin}
    <EmptyState title={t("health.adminOnly")} description={t("health.adminOnlyHint")} />
  {:else if phase === "loading"}
    <DashboardGrid columns={4}>
      {#each Array(8) as _}
        <Skeleton height="7rem" />
      {/each}
    </DashboardGrid>
  {:else if phase === "error"}
    <EmptyState variant="error" description={error} onRetry={load} />
  {:else if report && slo}
    {#if error}
      <Alert variant="warning" title={t("health.staleTitle")}>{error}</Alert>
    {/if}
    {#if report.alerts.paging}
      <Alert variant="error" title={t("health.pagingTitle")}>{t("health.pagingHint")}</Alert>
    {/if}

    <DashboardGrid columns={4}>
      <ChartCard title={t("health.overall")} description={t("health.overallHint")} level={2}>
        <div class="kitsuden-health-ring">
          <Gauge
            value={share}
            max={100}
            label={t("health.overall")}
            variant="ring"
            tone={shareTone}
            size={132}
            format={(n) => `${n.toLocaleString(locale)}%`}
            {locale}
          />
        </div>
      </ChartCard>
      <KpiCard
        label={t("health.availability", { minutes: slo.windowMinutes })}
        value={percent(slo.availability.sli)}
        target={percent(slo.availability.slo)}
        targetLabel={t("health.sloTarget")}
        {locale}
        format={(n) => `${n.toLocaleString(locale, { maximumFractionDigits: 2 })}%`}
      />
      <KpiCard
        label={t("health.p95")}
        value={slo.latency.p95}
        unit="ms"
        trend={rows.map((r) => r.p95)}
        {locale}
      />
      <KpiCard
        label={t("health.throughput")}
        value={slo.throughputPerMin}
        unit={t("health.perMinute")}
        trend={rows.map((r) => r.requests)}
        {locale}
      />

      <div class="kitsuden-health-tiles" data-ta-span="full" data-testid="health-tiles">
        {#each tiles as tile (tile.id)}
          {@const Icon = TILE_ICON[tile.id]}
          <StatusTile
            label={TILE_LABEL[tile.id]()}
            status={tile.status}
            statusLabel={STATUS_LABEL[tile.status]()}
            value={tile.value}
            href={TILE_HREF[tile.id]}
            data-testid="tile-{tile.id}"
          >
            {#snippet icon()}<Icon size={20} aria-hidden="true" />{/snippet}
          </StatusTile>
        {/each}
      </div>
      <KpiCard
        label={t("health.budget")}
        value={Math.max(0, percent(slo.availability.budgetRemaining, 1))}
        unit="%"
        {locale}
      />
      <KpiCard
        label={t("health.errors", { minutes: slo.windowMinutes })}
        value={slo.serverErrors}
        {locale}
      />
      <KpiCard
        label={t("health.clientErrors", { minutes: slo.windowMinutes })}
        value={slo.clientErrors}
        {locale}
      />
      <KpiCard
        label={t("health.latencyPercentiles")}
        value={`${slo.latency.p50} / ${slo.latency.p99}`}
        unit="ms"
        {locale}
      />

      <ChartCard
        title={t("health.trafficTitle")}
        description={t("health.trafficHint", { minutes: slo.windowMinutes })}
        span={2}
        level={2}
      >
        <LineChart
          data={rows}
          x="label"
          series={[
            { key: "requests", label: t("health.seriesRequests") },
            { key: "errors", label: t("health.seriesErrors") },
            { key: "limited", label: t("health.seriesLimited") },
          ]}
          title={t("health.trafficTitle")}
          hideTitle
          height={220}
          {locale}
        />
      </ChartCard>
      <ChartCard
        title={t("health.latencyTitle")}
        description={t("health.latencyHint", { slo: slo.latency.slo })}
        span={2}
        level={2}
      >
        <LineChart
          data={rows}
          x="label"
          series={[{ key: "p95", label: "p95" }]}
          title={t("health.latencyTitle")}
          hideTitle
          area
          height={220}
          {locale}
        />
      </ChartCard>

      <ChartCard
        title={t("health.alertsTitle")}
        description={t("health.alertsHint")}
        span={2}
        level={2}
      >
        {#if alerts.length === 0}
          <EmptyState size="sm" level={null} title={t("health.noAlerts")} />
        {:else}
          <ul class="kitsuden-health-alerts" data-testid="health-alerts">
            {#each alerts as alert (alert.name)}
              <li>
                <Alert
                  variant={alert.severity === "page"
                    ? "error"
                    : alert.severity === "ticket"
                      ? "warning"
                      : "info"}
                  title={alert.name}
                >
                  {alert.message}
                </Alert>
              </li>
            {/each}
          </ul>
        {/if}
      </ChartCard>
      <ChartCard
        title={t("health.routesTitle")}
        description={t("health.routesHint")}
        span={2}
        level={2}
      >
        <BarList
          data={routes}
          ariaLabel={t("health.routesTitle")}
          {locale}
          emptyText={t("health.noRoutes")}
        />
      </ChartCard>

      <ChartCard
        id="rate-limits"
        title={t("health.limitsTitle")}
        description={t(
          limits?.store === "valkey" ? "health.limitsHintShared" : "health.limitsHint",
          {
            n: (limits?.limited ?? 0).toLocaleString(locale),
            minutes: slo.windowMinutes,
          }
        )}
        span="full"
        level={2}
      >
        {#if !limits}
          <EmptyState size="sm" level={null} title={t("health.limitsUnavailable")} />
        {:else if limits.agents.length === 0}
          <EmptyState
            size="sm"
            level={null}
            title={t("health.noAgents")}
            actionLabel={t("shell.agents")}
            actionHref="/agents"
          />
        {:else}
          <div class="kitsuden-health-quotas" data-testid="health-quotas">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("health.quotaAgent")}</TableHead>
                  {#each QUOTA_COLUMNS as column (column.used)}
                    <TableHead>{column.label()}</TableHead>
                  {/each}
                </TableRow>
              </TableHeader>
              <TableBody>
                {#each limits.agents as agent (agent.id)}
                  <TableRow>
                    <TableCell>
                      <a href="/agents/{agent.id}?tab=limits" class="kitsuden-health-agent">
                        {agent.name}
                      </a>
                      {#if quotaShare(agent) >= QUOTA_WARN}
                        <span class="kitsuden-health-near">{t("health.quotaNear")}</span>
                      {/if}
                    </TableCell>
                    {#each QUOTA_COLUMNS as column (column.used)}
                      {@const used = agent[column.used] as number}
                      {@const max = agent[column.max] as number | null}
                      <TableCell>
                        {#if max && max > 0}
                          <UsageMeter
                            {used}
                            {max}
                            label={`${agent.name}: ${column.label()}`}
                            unit={column.unit()}
                            warnAt={QUOTA_WARN * 100}
                            class="kitsuden-health-meter"
                          />
                        {:else}
                          <span class="kitsuden-health-nolimit">
                            {t("health.quotaNoLimit", { n: used.toLocaleString(locale) })}
                          </span>
                        {/if}
                      </TableCell>
                    {/each}
                  </TableRow>
                {/each}
              </TableBody>
            </Table>
          </div>
        {/if}
      </ChartCard>
    </DashboardGrid>
  {/if}
</Page>

<style>
  .kitsuden-health-checked {
    align-self: center;
    font-size: 0.8125rem;
    color: rgb(var(--ta-text-dim));
  }
  /* Its own grid: two tiles a row on a phone, as many as fit on a wide screen. */
  .kitsuden-health-tiles {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(9.5rem, 1fr));
    gap: inherit;
    min-width: 0;
  }
  .kitsuden-health-ring {
    display: flex;
    justify-content: center;
  }
  .kitsuden-health-quotas {
    overflow-x: auto;
  }
  .kitsuden-health-agent {
    color: inherit;
    font-weight: 600;
  }
  .kitsuden-health-near {
    margin-left: 0.5rem;
    font-size: 0.75rem;
    color: rgb(var(--ta-warning));
  }
  /* The column header names the quota: the meter keeps only its numbers and its bar. */
  .kitsuden-health-quotas :global(.kitsuden-health-meter .ta-usage-label) {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .kitsuden-health-nolimit {
    font-size: 0.8125rem;
    color: rgb(var(--ta-text-dim));
  }
  .kitsuden-health-alerts {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
</style>
