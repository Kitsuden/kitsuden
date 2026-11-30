/** The Health page's tiles and series, mapped from GET /api/admin/health ($lib/health.ts). */
import { describe, expect, it } from "vitest";

import {
  bytes,
  healthTiles,
  healthyShare,
  minuteRows,
  percent,
  quotaShare,
  uptime,
  type AgentQuota,
  type HealthReport,
} from "./health";

const REPORT: HealthReport = {
  generatedAt: "2026-11-27T07:00:00.000Z",
  status: "healthy",
  checks: { database: true, cache: true, storage: true, realtime: true },
  latency: { database: 1, cache: 0 },
  slo: {
    windowMinutes: 60,
    requests: 120,
    availability: { sli: 0.99917, slo: 0.999, met: true, budgetRemaining: 0.17, burnRate: 0.83 },
    latency: { p50: 12, p95: 140, p99: 320, slo: 500, met: true },
    throughputPerMin: 2,
    serverErrors: 1,
    clientErrors: 4,
  },
  alerts: { paging: false, symptoms: [], causes: [] },
  series: [
    { at: "2026-11-27T06:58:00.000Z", total: 3, serverErrors: 0, clientErrors: 1, p95: 90 },
    { at: "2026-11-27T06:59:00.000Z", total: 0, serverErrors: 0, clientErrors: 0, p95: 0 },
  ],
  routes: [],
  pool: { total: 4, idle: 3, waiting: 0, max: 20 },
  process: {
    uptimeSeconds: 6420,
    heapUsed: 40 * 1024 ** 2,
    heapTotal: 66 * 1024 ** 2,
    rss: 281 * 1024 ** 2,
  },
  rateLimits: { limited: 0, store: "memory", agents: [] },
};

const byId = (tiles: ReturnType<typeof healthTiles>) =>
  Object.fromEntries(tiles.map((t) => [t.id, t]));

describe("health tiles", () => {
  it("one tile per dependency, all fine on a healthy report", () => {
    const tiles = healthTiles(REPORT, { worker: "running", dead: [] }, "en");
    expect(tiles.map((t) => t.id)).toEqual([
      "api",
      "database",
      "cache",
      "realtime",
      "storage",
      "queue",
      "deadJobs",
      "pool",
      "memory",
      "rateLimits",
    ]);
    expect(tiles.every((t) => t.status === "ok")).toBe(true);
    const t = byId(tiles);
    expect(t.api!.value).toBe("1 h 47 min");
    expect(t.database!.value).toBe("1 ms");
    expect(t.pool!.value).toBe("4 / 20");
    expect(t.memory!.value).toBe("281 MB");
    expect(healthyShare(tiles)).toBe(100);
  });

  it("a cache or realtime failure degrades (warn); the database takes the API down", () => {
    const degraded = byId(
      healthTiles(
        {
          ...REPORT,
          status: "degraded",
          checks: { ...REPORT.checks, cache: false, realtime: false },
        },
        { worker: "running" },
        "en"
      )
    );
    expect(degraded.api!.status).toBe("warn");
    expect(degraded.cache!.status).toBe("warn");
    expect(degraded.realtime!.status).toBe("warn");
    const down = byId(
      healthTiles(
        { ...REPORT, status: "down", checks: { ...REPORT.checks, database: false } },
        null,
        "en"
      )
    );
    expect(down.api!.status).toBe("down");
    expect(down.database!.status).toBe("down");
    expect(down.queue!.status).toBe("unknown");
  });

  it("dead jobs, a waiting pool and a full heap are worth a look", () => {
    const t = byId(
      healthTiles(
        {
          ...REPORT,
          pool: { total: 20, idle: 0, waiting: 3, max: 20 },
          process: { ...REPORT.process, heapUsed: 65 * 1024 ** 2 },
        },
        { worker: "stopped", dead: [{}, {}] },
        "en"
      )
    );
    expect(t.queue!.status).toBe("down");
    expect(t.deadJobs).toMatchObject({ status: "warn", value: "2" });
    expect(t.pool!.status).toBe("warn");
    expect(t.memory!.status).toBe("warn");
  });

  it("without a report the API is down and the rest is unknown", () => {
    const tiles = healthTiles(null, undefined, "en");
    expect(tiles[0]).toEqual({ id: "api", status: "down", value: undefined });
    expect(tiles.slice(1).every((t) => t.status === "unknown")).toBe(true);
    expect(healthyShare(tiles)).toBe(0);
  });
});

describe("formatting", () => {
  it("bytes, uptime and percentages", () => {
    expect(bytes(512, "en")).toBe("512 B");
    expect(bytes(1.5 * 1024 ** 3, "en")).toBe("1.5 GB");
    expect(uptime(40 * 60)).toBe("40 min");
    expect(uptime(3 * 86400 + 4 * 3600)).toBe("3 d 4 h");
    expect(percent(0.99917)).toBe(99.92);
    expect(percent(0.17, 1)).toBe(17);
  });

  it("one chart row per minute, with its time", () => {
    const rows = minuteRows(REPORT.series, "en-GB");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ requests: 3, errors: 0, p95: 90 });
    expect(rows[0]!.label).toMatch(/^\d{2}:\d{2}$/);
  });
});

const agent = (over: Partial<AgentQuota> = {}): AgentQuota => ({
  id: "a1",
  name: "TCG",
  requestsThisMinute: 0,
  requestsPerMinute: 60,
  writesToday: 0,
  writesPerDay: null,
  unitsToday: 0,
  budgetUnitsPerDay: null,
  ...over,
});

describe("rate limits", () => {
  it("an agent is as close to its limits as its nearest quota; no limit is never close", () => {
    expect(quotaShare(agent({ requestsThisMinute: 30 }))).toBe(0.5);
    expect(quotaShare(agent({ writesToday: 90, writesPerDay: 100 }))).toBe(0.9);
    expect(quotaShare(agent({ requestsPerMinute: null, writesToday: 5000 }))).toBe(0);
  });

  it("the tile warns on a 429 or an agent close to a quota, and is unknown on an older API", () => {
    const tile = (r: HealthReport) => byId(healthTiles(r, { worker: "running" }, "en")).rateLimits!;
    expect(tile(REPORT)).toEqual({ id: "rateLimits", status: "ok", value: "0 × 429" });
    expect(
      tile({ ...REPORT, rateLimits: { limited: 3, store: "memory", agents: [] } }).status
    ).toBe("warn");
    expect(
      tile({
        ...REPORT,
        rateLimits: { limited: 0, store: "valkey", agents: [agent({ requestsThisMinute: 50 })] },
      }).status
    ).toBe("warn");
    const { rateLimits: _, ...older } = REPORT;
    expect(tile(older).status).toBe("unknown");
  });

  it("the chart rows carry the 429s, zero on an older API", () => {
    const rows = minuteRows(
      [
        {
          at: "2026-11-27T06:58:00.000Z",
          total: 3,
          serverErrors: 0,
          clientErrors: 2,
          rateLimited: 2,
          p95: 9,
        },
      ],
      "en"
    );
    expect(rows[0]!.limited).toBe(2);
    expect(minuteRows(REPORT.series, "en")[0]!.limited).toBe(0);
  });
});
