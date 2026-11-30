/**
 * The Health page's numbers, mapped from `GET /api/admin/health` (routes/health.ts in the API)
 * and `GET /api/admin/queue`. Pure functions, so the page only fetches and draws.
 *
 * The request numbers are the API process's in-memory window (the last 60 minutes): after a
 * restart the window starts empty, and with several API instances each one answers for itself.
 */

export type TileStatus = "ok" | "warn" | "down" | "unknown";

export interface HealthAlert {
  kind: string;
  severity: "page" | "ticket" | "info";
  name: string;
  message: string;
  value: number;
  threshold: number;
}

export interface HealthReport {
  generatedAt: string;
  status: "healthy" | "degraded" | "down";
  checks: { database: boolean; cache: boolean; storage: boolean; realtime: boolean };
  latency: { database: number; cache: number };
  slo: {
    windowMinutes: number;
    requests: number;
    availability: {
      sli: number;
      slo: number;
      met: boolean;
      budgetRemaining: number;
      burnRate: number;
    };
    latency: { p50: number; p95: number; p99: number; slo: number; met: boolean };
    throughputPerMin: number;
    serverErrors: number;
    clientErrors: number;
  };
  alerts: { paging: boolean; symptoms: HealthAlert[]; causes: HealthAlert[] };
  series: Array<{
    at: string;
    total: number;
    serverErrors: number;
    clientErrors: number;
    /** 429 answers, a subset of `clientErrors`. Missing from an API older than this field. */
    rateLimited?: number;
    p95: number;
  }>;
  routes: Array<{
    route: string;
    total: number;
    serverErrors: number;
    avgLatency: number;
    maxLatency: number;
  }>;
  pool: { total: number; idle: number; waiting: number; max: number } | null;
  process: { uptimeSeconds: number; heapUsed: number; heapTotal: number; rss: number };
  /** Missing from an API older than this field. */
  rateLimits?: RateLimits;
}

export interface AgentQuota {
  id: string;
  name: string;
  requestsThisMinute: number;
  requestsPerMinute: number | null;
  writesToday: number;
  writesPerDay: number | null;
  unitsToday: number;
  budgetUnitsPerDay: number | null;
}

export interface RateLimits {
  /** 429 answers in the window. */
  limited: number;
  store: "valkey" | "postgres" | "memory" | null;
  /** Active agents, closest to a limit first. */
  agents: AgentQuota[];
}

export interface QueueState {
  worker: string;
  dead?: unknown[];
}

export type TileId =
  | "api"
  | "database"
  | "cache"
  | "realtime"
  | "storage"
  | "queue"
  | "deadJobs"
  | "pool"
  | "memory"
  | "rateLimits";

export interface Tile {
  id: TileId;
  status: TileStatus;
  /** A figure next to the verdict, already formatted. */
  value?: string;
}

/** From this share of any quota on, an agent is close to its limit. */
export const QUOTA_WARN = 0.8;

/** How close an agent is to its nearest limit, 0..1+ (0 when it has none). */
export function quotaShare(a: AgentQuota): number {
  const share = (used: number, max: number | null) => (max && max > 0 ? used / max : 0);
  return Math.max(
    share(a.requestsThisMinute, a.requestsPerMinute),
    share(a.writesToday, a.writesPerDay),
    share(a.unitsToday, a.budgetUnitsPerDay)
  );
}

/** Above this share of the heap, memory is worth a look (the API's own cause alert uses 0.9). */
export const HEAP_WARN = 0.9;

/** "65 MB" from bytes, in the panel's language. */
export function bytes(n: number, locale: string): string {
  const units = ["B", "KB", "MB", "GB"];
  let value = n;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit >= 2 && value < 10 ? 1 : 0;
  return `${value.toLocaleString(locale, { maximumFractionDigits: digits })} ${units[unit]}`;
}

/** "3 d 4 h", "2 h 5 min", "40 min" from seconds. */
export function uptime(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d} d ${h} h`;
  if (h > 0) return `${h} h ${m} min`;
  return `${m} min`;
}

/**
 * The wall of tiles: one per thing the API depends on. Without a report (the request failed)
 * everything the report would have said is "unknown", and the API itself is "down".
 */
export function healthTiles(
  report: HealthReport | null,
  queue: QueueState | null | undefined,
  locale: string
): Tile[] {
  const ms = (n: number) => `${n.toLocaleString(locale)} ms`;
  const on = (ok: boolean | undefined): TileStatus =>
    ok === undefined ? "unknown" : ok ? "ok" : "down";
  const r = report;
  const tiles: Tile[] = [
    {
      id: "api",
      status: !r
        ? "down"
        : r.status === "healthy"
          ? "ok"
          : r.status === "degraded"
            ? "warn"
            : "down",
      value: r ? uptime(r.process.uptimeSeconds) : undefined,
    },
    {
      id: "database",
      status: on(r?.checks.database),
      value: r ? ms(r.latency.database) : undefined,
    },
    {
      // The cache degrades the API, it does not take it down.
      id: "cache",
      status: !r ? "unknown" : r.checks.cache ? "ok" : "warn",
      value: r ? ms(r.latency.cache) : undefined,
    },
    { id: "realtime", status: !r ? "unknown" : r.checks.realtime ? "ok" : "warn" },
    { id: "storage", status: on(r?.checks.storage) },
  ];

  const dead = queue?.dead?.length ?? 0;
  tiles.push(
    {
      id: "queue",
      status: !queue
        ? "unknown"
        : queue.worker === "running"
          ? "ok"
          : queue.worker === "disabled"
            ? "warn"
            : "down",
      value: queue?.worker,
    },
    {
      id: "deadJobs",
      status: !queue ? "unknown" : dead > 0 ? "warn" : "ok",
      value: queue ? dead.toLocaleString(locale) : undefined,
    }
  );

  const pool = r?.pool;
  tiles.push({
    id: "pool",
    status: !pool ? "unknown" : pool.waiting > 0 ? "warn" : "ok",
    value: pool ? `${pool.total} / ${pool.max}` : undefined,
  });

  const heap = r?.process;
  tiles.push({
    id: "memory",
    status: !heap ? "unknown" : heap.heapUsed / heap.heapTotal > HEAP_WARN ? "warn" : "ok",
    value: heap ? bytes(heap.rss, locale) : undefined,
  });
  // Requests turned away with a 429 in the window, or an agent close to one of its quotas.
  const limits = r?.rateLimits;
  const close = limits?.agents.filter((a) => quotaShare(a) >= QUOTA_WARN).length ?? 0;
  tiles.push({
    id: "rateLimits",
    status: !limits ? "unknown" : limits.limited > 0 || close > 0 ? "warn" : "ok",
    value: limits ? `${limits.limited.toLocaleString(locale)} × 429` : undefined,
  });
  return tiles;
}

/** The share of tiles that are fine, for the headline ring: unknown ones count as not fine. */
export function healthyShare(tiles: Tile[]): number {
  if (tiles.length === 0) return 0;
  return Math.round((tiles.filter((t) => t.status === "ok").length / tiles.length) * 1000) / 10;
}

/** The per-minute series with a short time label ("14:05") for the charts. */
export function minuteRows(
  series: HealthReport["series"],
  locale: string
): Array<{ label: string; requests: number; errors: number; limited: number; p95: number }> {
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
  return series.map((p) => ({
    label: time.format(new Date(p.at)),
    requests: p.total,
    errors: p.serverErrors,
    limited: p.rateLimited ?? 0,
    p95: p.p95,
  }));
}

/** Percentage with up to `digits` decimals, from a ratio (0.99912 → 99.91). */
export const percent = (ratio: number, digits = 2) =>
  Math.round(ratio * 100 * 10 ** digits) / 10 ** digits;
