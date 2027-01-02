/**
 * What an agent spends on model calls: the count and the caps
 * ============================================================================
 *
 * The fourth kind of agent quota, next to requests, writes and budget units
 * (lib/agent-quotas.ts). Those count what an agent ASKS of this API. This one
 * counts what its runs cost where the money goes: the model provider.
 *
 *   tokens_per_day / tokens_per_month              input + output tokens
 *   spend_micro_usd_per_day / _per_month           millionths of a US dollar
 *
 * All four are optional (NULL = no cap) and set per agent in the panel, with
 * the other quotas. Days and months are UTC, like the rest.
 *
 * ── CHECK BEFORE, RECORD AFTER ─────────────────────────────────────────────
 *
 * What a call costs is only known when the provider answers. So the engine
 * asks `checkModelSpend` BEFORE each call (is anything already spent up?) and
 * calls `recordModelSpend` AFTER it. The consequence, on purpose: the call that
 * crosses a cap is paid, and the NEXT one is refused. Runs in parallel can each
 * make one such call. A cap is a brake, not a prepaid balance: set it with that
 * margin.
 *
 * ── WHERE IT IS COUNTED ────────────────────────────────────────────────────
 *
 * Always Postgres (`agent_quota_usage`, one row per agent and UTC day), also
 * when Valkey counts the other quotas: a month cannot live in Valkey's two-day
 * keys, a model call is rare next to a request, and the figure must survive a
 * restart. A month is the sum of its days.
 *
 * If the count cannot be read, an agent WITH a cap is refused (fail closed,
 * like the daily quotas) and one without is let through.
 *
 * ── WHAT IT CANNOT SEE ─────────────────────────────────────────────────────
 *
 * Only calls Kitsuden makes (the Agent Engine). An agent outside that calls a
 * model with its own key spends money this API never sees.
 * Embeddings are not counted yet.
 */

import { buildProblem, type ProblemDetails } from "@kitsuden/shared";
import { and, eq, gte, lte, sql } from "drizzle-orm";

import { db } from "../db";
import { agentIdentities, agentQuotaUsage } from "../db/schema";

import { secondsUntilMidnightUtc, utcDay } from "./agent-quotas";
import { logger } from "./logger";

export interface ModelSpendLimits {
  tokensPerDay: number | null;
  tokensPerMonth: number | null;
  spendMicroUsdPerDay: number | null;
  spendMicroUsdPerMonth: number | null;
}

export type ModelSpendLimit =
  "tokens_per_day" | "tokens_per_month" | "spend_usd_per_day" | "spend_usd_per_month";

export interface ModelSpendUsage {
  day: string;
  month: string;
  tokensToday: number;
  tokensThisMonth: number;
  microUsdToday: number;
  microUsdThisMonth: number;
  callsToday: number;
  callsThisMonth: number;
}

export type ModelSpendCheck =
  | { allowed: true }
  | {
      allowed: false;
      limit: ModelSpendLimit | "unpriced_model";
      /** The cap, in tokens or micro-USD. 0 for `unpriced_model`. */
      max: number;
      /** What was already spent in that window. */
      spent: number;
      retryAfter: number;
    };

export const NO_MODEL_SPEND_LIMITS: ModelSpendLimits = {
  tokensPerDay: null,
  tokensPerMonth: null,
  spendMicroUsdPerDay: null,
  spendMicroUsdPerMonth: null,
};

const capped = (n: number | null | undefined): n is number => typeof n === "number" && n > 0;

export function hasModelSpendLimit(limits: ModelSpendLimits): boolean {
  return (
    capped(limits.tokensPerDay) ||
    capped(limits.tokensPerMonth) ||
    capped(limits.spendMicroUsdPerDay) ||
    capped(limits.spendMicroUsdPerMonth)
  );
}

export const hasDollarLimit = (limits: ModelSpendLimits): boolean =>
  capped(limits.spendMicroUsdPerDay) || capped(limits.spendMicroUsdPerMonth);

/** The caps as an agent's row carries them. */
export function modelSpendLimitsOf(agent: {
  tokensPerDay?: number | null;
  tokensPerMonth?: number | null;
  spendMicroUsdPerDay?: number | null;
  spendMicroUsdPerMonth?: number | null;
}): ModelSpendLimits {
  return {
    tokensPerDay: agent.tokensPerDay ?? null,
    tokensPerMonth: agent.tokensPerMonth ?? null,
    spendMicroUsdPerDay: agent.spendMicroUsdPerDay ?? null,
    spendMicroUsdPerMonth: agent.spendMicroUsdPerMonth ?? null,
  };
}

/** The caps an agent has NOW: read at each call, so raising or lowering one takes effect mid-run. */
export async function currentModelSpendLimits(agentId: string): Promise<ModelSpendLimits> {
  const [row] = await db
    .select({
      tokensPerDay: agentIdentities.tokensPerDay,
      tokensPerMonth: agentIdentities.tokensPerMonth,
      spendMicroUsdPerDay: agentIdentities.spendMicroUsdPerDay,
      spendMicroUsdPerMonth: agentIdentities.spendMicroUsdPerMonth,
    })
    .from(agentIdentities)
    .where(eq(agentIdentities.id, agentId))
    .limit(1);
  return row ? modelSpendLimitsOf(row) : NO_MODEL_SPEND_LIMITS;
}

// ── Time ───────────────────────────────────────────────────────────────────

/** First and last day (`YYYY-MM-DD`, UTC) of the month `now` is in. */
export function utcMonthBounds(now = Date.now()): { month: string; first: string; last: string } {
  const d = new Date(now);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  return {
    month: new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7),
    first: new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10),
    last: new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10),
  };
}

export function secondsUntilNextMonthUtc(now = Date.now()): number {
  const d = new Date(now);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  return Math.max(1, Math.ceil((next - now) / 1000));
}

// ── The count ──────────────────────────────────────────────────────────────

/** What the agent's runs have spent on models today and this month (UTC). */
export async function modelSpendUsage(agentId: string, now = Date.now()): Promise<ModelSpendUsage> {
  const day = utcDay(now);
  const { month, first, last } = utcMonthBounds(now);
  const today = sql`${agentQuotaUsage.day} = ${day}::date`;
  const [row] = await db
    .select({
      tokensThisMonth: sql<string>`coalesce(sum(${agentQuotaUsage.modelTokens}), 0)`,
      microUsdThisMonth: sql<string>`coalesce(sum(${agentQuotaUsage.modelMicroUsd}), 0)`,
      callsThisMonth: sql<string>`coalesce(sum(${agentQuotaUsage.modelCalls}), 0)`,
      tokensToday: sql<string>`coalesce(sum(${agentQuotaUsage.modelTokens}) filter (where ${today}), 0)`,
      microUsdToday: sql<string>`coalesce(sum(${agentQuotaUsage.modelMicroUsd}) filter (where ${today}), 0)`,
      callsToday: sql<string>`coalesce(sum(${agentQuotaUsage.modelCalls}) filter (where ${today}), 0)`,
    })
    .from(agentQuotaUsage)
    .where(
      and(
        eq(agentQuotaUsage.agentId, agentId),
        gte(agentQuotaUsage.day, first),
        lte(agentQuotaUsage.day, last)
      )
    );
  return {
    day,
    month,
    tokensToday: Number(row?.tokensToday ?? 0),
    tokensThisMonth: Number(row?.tokensThisMonth ?? 0),
    microUsdToday: Number(row?.microUsdToday ?? 0),
    microUsdThisMonth: Number(row?.microUsdThisMonth ?? 0),
    callsToday: Number(row?.callsToday ?? 0),
    callsThisMonth: Number(row?.callsThisMonth ?? 0),
  };
}

/** Adds one model call to the agent's day. `microUsd` null (no price) adds tokens only. */
export async function recordModelSpend(
  agentId: string,
  tokens: number,
  microUsd: number | null,
  now = Date.now()
): Promise<void> {
  const t = Math.max(0, Math.round(tokens));
  const m = Math.max(0, Math.round(microUsd ?? 0));
  await db
    .insert(agentQuotaUsage)
    .values({
      agentId,
      day: utcDay(now),
      writes: 0,
      units: 0,
      modelTokens: t,
      modelMicroUsd: m,
      modelCalls: 1,
    })
    .onConflictDoUpdate({
      target: [agentQuotaUsage.agentId, agentQuotaUsage.day],
      set: {
        modelTokens: sql`${agentQuotaUsage.modelTokens} + ${t}`,
        modelMicroUsd: sql`${agentQuotaUsage.modelMicroUsd} + ${m}`,
        modelCalls: sql`${agentQuotaUsage.modelCalls} + 1`,
        updatedAt: new Date(),
      },
    });
}

// ── The check ──────────────────────────────────────────────────────────────

/** Pure: does `usage` leave room under `limits`? The day is looked at before the month. */
export function spendVerdict(
  limits: ModelSpendLimits,
  usage: Pick<
    ModelSpendUsage,
    "tokensToday" | "tokensThisMonth" | "microUsdToday" | "microUsdThisMonth"
  >,
  now = Date.now()
): ModelSpendCheck {
  const windows: Array<[ModelSpendLimit, number | null, number, number]> = [
    ["tokens_per_day", limits.tokensPerDay, usage.tokensToday, secondsUntilMidnightUtc(now)],
    [
      "spend_usd_per_day",
      limits.spendMicroUsdPerDay,
      usage.microUsdToday,
      secondsUntilMidnightUtc(now),
    ],
    [
      "tokens_per_month",
      limits.tokensPerMonth,
      usage.tokensThisMonth,
      secondsUntilNextMonthUtc(now),
    ],
    [
      "spend_usd_per_month",
      limits.spendMicroUsdPerMonth,
      usage.microUsdThisMonth,
      secondsUntilNextMonthUtc(now),
    ],
  ];
  for (const [limit, max, spent, retryAfter] of windows) {
    if (capped(max) && spent >= max) return { allowed: false, limit, max, spent, retryAfter };
  }
  return { allowed: true };
}

/**
 * May this agent make a model call now?
 *
 * `priced` is whether the model about to be called has a price
 * (services/llm/pricing.ts). With a dollar cap and no price the call is
 * refused: counting it as 0 would make the cap decorative.
 */
export async function checkModelSpend(
  agentId: string,
  limits: ModelSpendLimits,
  priced: boolean,
  now = Date.now()
): Promise<ModelSpendCheck> {
  if (!hasModelSpendLimit(limits)) return { allowed: true };
  if (hasDollarLimit(limits) && !priced) {
    return { allowed: false, limit: "unpriced_model", max: 0, spent: 0, retryAfter: 3600 };
  }
  let usage: ModelSpendUsage;
  try {
    usage = await modelSpendUsage(agentId, now);
  } catch (err) {
    // With a cap it fails CLOSED, like the daily quotas: a database problem must not lift it.
    logger.warn({ err, agentId }, "[model-spend] could not read what was spent: refused");
    const limit: ModelSpendLimit = capped(limits.tokensPerDay)
      ? "tokens_per_day"
      : capped(limits.spendMicroUsdPerDay)
        ? "spend_usd_per_day"
        : capped(limits.tokensPerMonth)
          ? "tokens_per_month"
          : "spend_usd_per_month";
    return { allowed: false, limit, max: 0, spent: 0, retryAfter: 60 };
  }
  return spendVerdict(limits, usage, now);
}

const usd = (micro: number) => `$${(micro / 1_000_000).toFixed(2)}`;

/** The refusal in words, for the problem's `detail` and for a run's notice. */
export function modelSpendDetail(r: Extract<ModelSpendCheck, { allowed: false }>): string {
  switch (r.limit) {
    case "unpriced_model":
      return "This agent has a spend cap in US dollars and the model it would call has no price set (KITSUDEN_MODEL_PRICES).";
    case "tokens_per_day":
      return `Agent model spend cap reached: ${r.max} tokens per day (UTC).`;
    case "tokens_per_month":
      return `Agent model spend cap reached: ${r.max} tokens per month (UTC).`;
    case "spend_usd_per_day":
      return `Agent model spend cap reached: ${usd(r.max)} per day (UTC).`;
    case "spend_usd_per_month":
      return `Agent model spend cap reached: ${usd(r.max)} per month (UTC).`;
  }
}

/** The problem+json of a refusal: the code of the other daily quotas, so a client handles one. */
export function modelSpendProblem(
  r: Extract<ModelSpendCheck, { allowed: false }>,
  instance?: string
): ProblemDetails {
  return buildProblem({
    code: "KITSUDEN_E_QUOTA_EXCEEDED",
    status: 429,
    detail: modelSpendDetail(r),
    retryAfter: r.retryAfter,
    // An unpriced model does not fix itself by waiting.
    ...(r.limit === "unpriced_model" ? { retryable: false } : {}),
    instance,
    extensions: { quota: r.limit, limit: r.max, spent: r.spent },
  });
}

/**
 * A model call refused by a cap. Thrown by the metered provider
 * (services/agent-run-meter.ts); whoever runs the agent can turn `problem`
 * into its answer.
 */
export class ModelSpendCapError extends Error {
  readonly code = "KITSUDEN_E_QUOTA_EXCEEDED" as const;
  readonly refusal: Extract<ModelSpendCheck, { allowed: false }>;
  constructor(refusal: Extract<ModelSpendCheck, { allowed: false }>) {
    super(modelSpendDetail(refusal));
    this.name = "ModelSpendCapError";
    this.refusal = refusal;
  }
  get problem(): ProblemDetails {
    return modelSpendProblem(this.refusal);
  }
}

export const isModelSpendCapError = (err: unknown): err is ModelSpendCapError =>
  err instanceof ModelSpendCapError;
