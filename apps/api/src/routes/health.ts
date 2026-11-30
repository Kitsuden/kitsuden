/**
 * /api/admin/health — how the API itself is doing, for the panel's Health page
 * ============================================================================
 *
 *   GET /api/admin/health
 *       One answer with everything the page draws: the verdict and its checks (database,
 *       cache, realtime), the availability and latency SLOs with the error budget, the
 *       symptom and cause alerts, the last hour minute by minute, the busiest routes, the
 *       Postgres pool, the process (uptime, memory) and the rate limits: how many requests got
 *       a 429 in the window, and each active agent's use against its quotas right now.
 *
 * The same numbers already existed as root routes (`/admin/slo`, `/admin/stats`, observability.ts),
 * which the panel cannot reach: it only talks to `/api`. This is a core SDK operation
 * (`kon-health`), administrators only, outside MCP. The request numbers are the in-memory
 * window of lib/metrics.ts (one process, the last 60 minutes); the agents' quota use is what
 * lib/agent-quotas.ts counts (Valkey, shared by the replicas, or this process and Postgres).
 */

import { defineOperation } from "@kitsuden/shared";
import { desc, eq } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { z } from "zod";

import { operationsRouter, type AnyOperation } from "../../../../packages/engine/src/operations";
import { db, poolStatus } from "../db";
import { agentIdentities } from "../db/schema";
import { agentUsage } from "../lib/agent-quotas";
import { registerCoreOperations } from "../lib/core-operations";
import { getMinuteSeries, getRouteSnapshots } from "../lib/metrics";
import { getHealthStatus } from "../lib/observability";
import { buildAlertReport, type Alert as SloAlert } from "../lib/slo";
import { optionalAuth, requireAuth } from "../middleware/auth";
import { requireAdminRole } from "../middleware/auth-guard";

const Alert = z.object({
  kind: z.string(),
  severity: z.enum(["page", "ticket", "info"]),
  name: z.string(),
  message: z.string(),
  value: z.number(),
  threshold: z.number(),
});

const HealthReport = z.object({
  generatedAt: z.string(),
  status: z.enum(["healthy", "degraded", "down"]),
  checks: z.object({
    database: z.boolean(),
    cache: z.boolean(),
    storage: z.boolean(),
    realtime: z.boolean(),
  }),
  latency: z.object({ database: z.number(), cache: z.number() }),
  slo: z.object({
    windowMinutes: z.number(),
    requests: z.number(),
    availability: z.object({
      sli: z.number(),
      slo: z.number(),
      met: z.boolean(),
      budgetRemaining: z.number(),
      burnRate: z.number(),
    }),
    latency: z.object({
      p50: z.number(),
      p95: z.number(),
      p99: z.number(),
      slo: z.number(),
      met: z.boolean(),
    }),
    throughputPerMin: z.number(),
    serverErrors: z.number(),
    clientErrors: z.number(),
  }),
  alerts: z.object({ paging: z.boolean(), symptoms: z.array(Alert), causes: z.array(Alert) }),
  series: z.array(
    z.object({
      at: z.string(),
      total: z.number(),
      serverErrors: z.number(),
      clientErrors: z.number(),
      rateLimited: z.number(),
      p95: z.number(),
    })
  ),
  routes: z.array(
    z.object({
      route: z.string(),
      total: z.number(),
      serverErrors: z.number(),
      avgLatency: z.number(),
      maxLatency: z.number(),
    })
  ),
  pool: z
    .object({ total: z.number(), idle: z.number(), waiting: z.number(), max: z.number() })
    .nullable(),
  process: z.object({
    uptimeSeconds: z.number(),
    heapUsed: z.number(),
    heapTotal: z.number(),
    rss: z.number(),
  }),
  rateLimits: z.object({
    /** 429 answers in the window (the global limiter and the agents' quotas). */
    limited: z.number(),
    /** Where the agents' counters live: Valkey is shared, the rest is per replica. */
    store: z.enum(["valkey", "postgres", "memory"]).nullable(),
    agents: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        requestsThisMinute: z.number(),
        requestsPerMinute: z.number().nullable(),
        writesToday: z.number(),
        writesPerDay: z.number().nullable(),
        unitsToday: z.number(),
        budgetUnitsPerDay: z.number().nullable(),
      })
    ),
  }),
});

export type HealthReport = z.infer<typeof HealthReport>;

const round = (n: number, digits: number) => Number(n.toFixed(digits));
const alertOf = (a: SloAlert) => ({
  kind: a.kind,
  severity: a.severity,
  name: a.name,
  message: a.message,
  value: a.value,
  threshold: a.threshold,
});

/** Active agents read for the quota panel; more than this is a list for the Agents page. */
export const QUOTA_AGENTS = 50;

/** The active agents' use against their quotas, busiest first. */
async function agentQuotas(): Promise<Omit<HealthReport["rateLimits"], "limited">> {
  const agents = await db
    .select({
      id: agentIdentities.id,
      name: agentIdentities.name,
      rateLimit: agentIdentities.rateLimit,
      writesPerDay: agentIdentities.writesPerDay,
      budgetUnitsPerDay: agentIdentities.budgetUnitsPerDay,
    })
    .from(agentIdentities)
    .where(eq(agentIdentities.isActive, true))
    .orderBy(desc(agentIdentities.createdAt))
    .limit(QUOTA_AGENTS);
  const rows = await Promise.all(
    agents.map(async (a) => {
      const usage = await agentUsage(a.id);
      return {
        row: {
          id: a.id,
          name: a.name,
          requestsThisMinute: usage.requestsThisMinute,
          requestsPerMinute: a.rateLimit ?? null,
          writesToday: usage.writesToday,
          writesPerDay: a.writesPerDay ?? null,
          unitsToday: usage.unitsToday,
          budgetUnitsPerDay: a.budgetUnitsPerDay ?? null,
        },
        store: usage.store,
      };
    })
  );
  return {
    store: rows[0]?.store ?? null,
    agents: rows.map((r) => r.row).sort((x, y) => nearest(y) - nearest(x)),
  };
}

/** How close an agent is to any of its limits, 0..1+ (0 when it has none). */
export function nearest(a: HealthReport["rateLimits"]["agents"][number]): number {
  const share = (used: number, max: number | null) => (max && max > 0 ? used / max : 0);
  return Math.max(
    share(a.requestsThisMinute, a.requestsPerMinute),
    share(a.writesToday, a.writesPerDay),
    share(a.unitsToday, a.budgetUnitsPerDay)
  );
}

/** The report, built from what the process already measures. Exported for the tests. */
export async function buildHealthReport(): Promise<HealthReport> {
  const health = await getHealthStatus();
  const report = buildAlertReport();
  const { slo } = report;
  const mem = process.memoryUsage();
  const series = getMinuteSeries(slo.window.windowMinutes);
  const quotas = await agentQuotas();
  return {
    generatedAt: report.generatedAt,
    status: health.status,
    checks: health.checks,
    latency: health.latency,
    slo: {
      windowMinutes: slo.window.windowMinutes,
      requests: slo.window.total,
      availability: {
        sli: round(slo.availability.sli, 5),
        slo: slo.availability.slo,
        met: slo.availability.met,
        budgetRemaining: round(slo.availability.budgetRemaining, 4),
        burnRate: round(slo.availability.burnRate, 3),
      },
      latency: {
        p50: slo.window.latency.p50,
        p95: slo.window.latency.p95,
        p99: slo.window.latency.p99,
        slo: slo.latency.slo,
        met: slo.latency.met,
      },
      throughputPerMin: slo.window.throughputPerMin,
      serverErrors: slo.window.serverErrors,
      clientErrors: slo.window.clientErrors,
    },
    alerts: {
      paging: report.paging,
      symptoms: report.symptoms.map(alertOf),
      causes: report.causes.map(alertOf),
    },
    series,
    routes: getRouteSnapshots(10),
    pool: poolStatus(),
    process: {
      uptimeSeconds: Math.floor(process.uptime()),
      heapUsed: mem.heapUsed,
      heapTotal: mem.heapTotal,
      rss: mem.rss,
    },
    rateLimits: {
      limited: series.reduce((n, p) => n + p.rateLimited, 0),
      ...quotas,
    },
  };
}

export const healthOperations: AnyOperation[] = [
  defineOperation({
    access: "session" as const,
    permission: { roles: ["admin"] },
    before: [requireAdminRole as unknown as MiddlewareHandler],
    mcp: { exclude: "Operations panel for administrators: the API's health is read by a human." },
    tags: ["health"],
    id: "health-report",
    method: "GET",
    route: "/",
    summary: "API health report (admin)",
    description:
      "Verdict and checks (database, cache, realtime), availability and latency SLOs with the error budget, symptom and cause alerts, the last hour per minute, the busiest routes, the Postgres pool, the process memory and the rate limits (429s in the window, each active agent's use against its quotas). Request numbers are in-memory numbers of this API process.",
    output: { schema: HealthReport },
    handle: async () => buildHealthReport(),
  }),
];

export const healthKon = {
  id: "kon-health",
  name: "API health",
  version: "1.0.0",
  mountPath: "/api/admin/health",
  operations: healthOperations,
};

registerCoreOperations({
  konId: "kon-health",
  mountPath: "/api/admin/health",
  description:
    "How the API itself is doing: SLOs, latency, alerts, pool and memory (administrators only).",
  operations: healthOperations,
});

const context = { auth: { requireAuth, optionalAuth } } as never;
export const healthRoutes = operationsRouter("kon-health", healthOperations, context);
