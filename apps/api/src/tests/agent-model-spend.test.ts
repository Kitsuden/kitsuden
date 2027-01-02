/**
 * What a run costs, call by call, and the caps on it.
 *
 *   · every model call of a run is an `llm_call` step of its own (model, tokens,
 *     latency, cost), and the steps add up to the trace (services/agent-run-meter.ts)
 *   · a run that throws closes its trace as `error`, with what it had spent
 *   · an agent's caps on tokens and US dollars, per UTC day and month, stop the
 *     NEXT model call (lib/agent-model-spend.ts); the quota routes set and show them
 *
 * `runAgent` for real on the test Postgres, against a fake provider.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { asc, eq, inArray } from "drizzle-orm";

import { db } from "../db";
import { agentIdentities, agentQuotaUsage, agentTraces, agentTraceSteps } from "../db/schema";
import { app } from "../index";
import {
  ModelSpendCapError,
  modelSpendUsage,
  recordModelSpend,
  secondsUntilNextMonthUtc,
  spendVerdict,
  utcMonthBounds,
  type ModelSpendLimits,
} from "../lib/agent-model-spend";
import type { RunSettings } from "../lib/run-settings";
import { createAgent } from "../services/agent-auth";
import { runAgent, type AgentEngineOptions } from "../services/agent-engine";
import { costMicroUsd, priceOf } from "../services/llm/pricing";

import { startFakeLlm, type FakeTurn } from "./helpers/fake-llm";
import { enterAs, generateTestId, isDatabaseAvailable } from "./setup";

const ENV = ["KITSUDEN_LLM_MODEL", "OPENAI_MODEL", "ANTHROPIC_API_KEY", "KITSUDEN_MODEL_PRICES"];
const saved = ENV.map((name) => [name, process.env[name]] as const);

let dbAvailable = false;
let llm: ReturnType<typeof startFakeLlm> | undefined;
let admin = { cookie: "", userId: "" };
const createdAgents: string[] = [];

const ASKS_FOR_A_TOOL: FakeTurn = {
  toolCalls: [{ name: "kitsuden_system_status", arguments: {} }],
  usage: { in: 100, out: 20 },
};

type Caps = Partial<{
  tokensPerDay: number;
  tokensPerMonth: number;
  spendMicroUsdPerDay: number;
  spendMicroUsdPerMonth: number;
}>;

async function newAgent(caps: Caps = {}, runSettings?: RunSettings) {
  const { agent } = await createAgent({
    name: `spend-${generateTestId()}`,
    scopes: ["mcp:connect", "mcp:read"],
    systemPrompt: "Model spend.",
  });
  createdAgents.push(agent.id);
  if (Object.keys(caps).length || runSettings) {
    await db
      .update(agentIdentities)
      .set({ ...caps, ...(runSettings ? { runSettings } : {}) })
      .where(eq(agentIdentities.id, agent.id));
  }
  return agent.id;
}

function run(agentId: string, options: Partial<AgentEngineOptions> = {}) {
  return runAgent({
    agentId,
    message: `question ${generateTestId()}`,
    enableMemory: false,
    enableBrainSearch: false,
    ...options,
  });
}

const stepsOf = (traceId: string) =>
  db
    .select()
    .from(agentTraceSteps)
    .where(eq(agentTraceSteps.traceId, traceId))
    .orderBy(asc(agentTraceSteps.stepOrder));

const traceOf = async (traceId: string) =>
  (await db.select().from(agentTraces).where(eq(agentTraces.id, traceId)))[0]!;

/** The last trace of an agent: a run that throws returns no trace id. */
const lastTraceOf = async (agentId: string) =>
  (await db.select().from(agentTraces).where(eq(agentTraces.agentId, agentId)))[0]!;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON bodies read in the test
const json = (r: Response): Promise<any> => r.json();

function asAdmin(method: string, path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = {
    origin: "http://localhost:4321",
    Cookie: admin.cookie,
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return Promise.resolve(
    app.request(
      new Request(`http://localhost:3000${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    )
  );
}

beforeAll(async () => {
  dbAvailable = await isDatabaseAvailable();
  for (const name of ENV) delete process.env[name];
  if (!dbAvailable) return;
  admin = await enterAs(app, {
    email: `spend-admin-${generateTestId()}@example.com`,
    password: "Test-password-123!",
    name: "Spend Admin",
    role: "admin",
  });
});

afterEach(() => {
  llm?.stop();
  llm = undefined;
  delete process.env.KITSUDEN_MODEL_PRICES;
});

afterAll(async () => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  if (createdAgents.length) {
    await db.delete(agentIdentities).where(inArray(agentIdentities.id, createdAgents));
  }
});

describe("prices", () => {
  it("built in: only the default model of each provider, and its dated versions", () => {
    expect(priceOf("openai", "gpt-4o-mini", {})).toEqual({ in: 0.15, out: 0.6 });
    expect(priceOf("openai", "gpt-4o-mini-2024-07-18", {})).toEqual({ in: 0.15, out: 0.6 });
    // Another model that merely starts with the same letters has no price.
    expect(priceOf("openai", "gpt-4o", {})).toBeNull();
    expect(priceOf("openai", "gpt-4o-minimal", {})).toBeNull();
    expect(priceOf("ollama", "anything", {})).toEqual({ in: 0, out: 0 });
  });

  it("the operator's table wins, the longest key first, then the provider's wildcard", () => {
    const env = {
      KITSUDEN_MODEL_PRICES: JSON.stringify({
        "openai:gpt-4o": { in: 2, out: 8 },
        "openai:gpt-4o-mini": { in: 1, out: 1 },
        "acme:*": { in: 3, out: 3 },
      }),
    };
    expect(priceOf("openai", "gpt-4o-2026-01-01", env)).toEqual({ in: 2, out: 8 });
    expect(priceOf("openai", "gpt-4o-mini", env)).toEqual({ in: 1, out: 1 });
    expect(priceOf("acme", "whatever", env)).toEqual({ in: 3, out: 3 });
    // Dollars per million tokens, in micro-USD, rounded up.
    expect(costMicroUsd("openai", "gpt-4o", 1_000_000, 500_000, env)).toBe(6_000_000);
    expect(costMicroUsd("openai", "gpt-4o", 1, 0, env)).toBe(2);
    expect(costMicroUsd("nobody", "m", 10, 10, env)).toBeNull();
  });

  it("a malformed table is ignored whole", () => {
    const env = { KITSUDEN_MODEL_PRICES: '{"openai:gpt-4o": {"in": "cheap"}}' };
    expect(priceOf("openai", "gpt-4o", env)).toBeNull();
    expect(priceOf("openai", "gpt-4o-mini", env)).toEqual({ in: 0.15, out: 0.6 });
  });
});

describe("the verdict on what was spent", () => {
  const none: ModelSpendLimits = {
    tokensPerDay: null,
    tokensPerMonth: null,
    spendMicroUsdPerDay: null,
    spendMicroUsdPerMonth: null,
  };
  const usage = {
    tokensToday: 100,
    tokensThisMonth: 900,
    microUsdToday: 50,
    microUsdThisMonth: 70,
  };
  const midMonth = Date.UTC(2027, 0, 15, 12);

  it("no cap, or room under each: allowed", () => {
    expect(spendVerdict(none, usage).allowed).toBe(true);
    expect(spendVerdict({ ...none, tokensPerDay: 101, tokensPerMonth: 901 }, usage).allowed).toBe(
      true
    );
  });

  it("reached (not only passed): refused, with when the window opens", () => {
    const day = spendVerdict({ ...none, tokensPerDay: 100 }, usage, midMonth);
    expect(day).toMatchObject({ allowed: false, limit: "tokens_per_day", max: 100, spent: 100 });
    expect(day.allowed === false && day.retryAfter).toBe(12 * 3600);

    const month = spendVerdict({ ...none, spendMicroUsdPerMonth: 60 }, usage, midMonth);
    expect(month).toMatchObject({ allowed: false, limit: "spend_usd_per_month", spent: 70 });
    expect(month.allowed === false && month.retryAfter).toBe(secondsUntilNextMonthUtc(midMonth));
  });

  it("a month is its calendar month in UTC", () => {
    expect(utcMonthBounds(Date.UTC(2028, 1, 29, 23, 59))).toEqual({
      month: "2028-02",
      first: "2028-02-01",
      last: "2028-02-29",
    });
    expect(secondsUntilNextMonthUtc(Date.UTC(2027, 11, 31, 23, 59, 30))).toBe(30);
  });
});

describe("a run's model calls", () => {
  it("are a step each, with tokens, latency and cost, and add up to the trace", async () => {
    if (!dbAvailable) return;
    llm = startFakeLlm([ASKS_FOR_A_TOOL, { text: "all good", usage: { in: 300, out: 40 } }]);
    const agentId = await newAgent();
    const result = await run(agentId);
    expect(result.response).toBe("all good");

    const steps = await stepsOf(result.traceId);
    // Every step has its own place, in the order things happened.
    const orders = steps.map((s) => s.stepOrder);
    expect(new Set(orders).size).toBe(orders.length);
    expect(steps.map((s) => s.stepType)).toEqual([
      "user_input",
      "llm_call",
      "tool_call",
      "llm_call",
    ]);

    const calls = steps.filter((s) => s.stepType === "llm_call");
    expect(calls.map((s) => [s.tokensIn, s.tokensOut])).toEqual([
      [100, 20],
      [300, 40],
    ]);
    for (const call of calls) {
      expect(call.durationMs).toBeGreaterThanOrEqual(0);
      expect(call.metadata).toMatchObject({ provider: "openai", model: "gpt-4o-mini" });
    }
    expect(calls[0]!.metadata).toMatchObject({ toolCalls: 1, finishReason: "tool_calls" });
    // gpt-4o-mini: $0.15 and $0.60 per million tokens.
    expect(calls[0]!.costMicroUsd).toBe(Math.ceil(100 * 0.15 + 20 * 0.6));
    expect(calls[1]!.costMicroUsd).toBe(Math.ceil(300 * 0.15 + 40 * 0.6));
    // The answer is on the last call, and only there: the history reads it from an llm_call step.
    expect(calls[0]!.content).toBeNull();
    expect(calls[1]!.content).toBe("all good");

    const trace = await traceOf(result.traceId);
    expect(trace.status).toBe("success");
    expect(trace.tokensIn).toBe(400);
    expect(trace.tokensOut).toBe(60);
    expect(trace.estimatedCost).toBeCloseTo(
      (calls[0]!.costMicroUsd! + calls[1]!.costMicroUsd!) / 1e6,
      9
    );

    // And on the agent's day.
    const usage = await modelSpendUsage(agentId);
    expect(usage).toMatchObject({ tokensToday: 460, tokensThisMonth: 460, callsToday: 2 });
    expect(usage.microUsdToday).toBe(calls[0]!.costMicroUsd! + calls[1]!.costMicroUsd!);
  });

  it("a model without a price: tokens are counted, the cost is unknown, not zero", async () => {
    if (!dbAvailable) return;
    llm = startFakeLlm([{ text: "done", usage: { in: 10, out: 5 } }]);
    const agentId = await newAgent({}, { model: "some-model" });
    const { traceId } = await run(agentId);
    const [call] = (await stepsOf(traceId)).filter((s) => s.stepType === "llm_call");
    expect(call!.tokensIn).toBe(10);
    expect(call!.costMicroUsd).toBeNull();
    expect((await traceOf(traceId)).estimatedCost).toBeNull();
    expect(await modelSpendUsage(agentId)).toMatchObject({ tokensToday: 15, microUsdToday: 0 });
  });

  it("a run that fails closes its trace as an error, with the failed call as a step", async () => {
    if (!dbAvailable) return;
    llm = startFakeLlm([ASKS_FOR_A_TOOL, { error: "the prompt was refused" }]);
    const agentId = await newAgent();
    await expect(run(agentId)).rejects.toThrow();

    const trace = await lastTraceOf(agentId);
    expect(trace.status).toBe("error");
    expect(trace.errorMessage).toBeTruthy();
    expect(trace.completedAt).not.toBeNull();
    // What the first call spent is not lost.
    expect(trace.tokensIn).toBe(100);
    expect(trace.tokensOut).toBe(20);

    const calls = (await stepsOf(trace.id)).filter((s) => s.stepType === "llm_call");
    expect(calls).toHaveLength(2);
    expect(calls[1]!.errorMessage).toContain("model call failed");
    expect(calls[1]!.tokensIn).toBeNull();
    expect(calls[1]!.metadata).toMatchObject({ failed: true });
  });
});

describe("an agent's spend caps", () => {
  it("tokens per day: the call that crosses it is paid, the next run is refused", async () => {
    if (!dbAvailable) return;
    const agentId = await newAgent({ tokensPerDay: 100 });

    llm = startFakeLlm([{ text: "first", usage: { in: 90, out: 30 } }]);
    const first = await run(agentId);
    expect(first.response).toBe("first");
    expect(first.blocked).toBeUndefined();
    llm.stop();

    llm = startFakeLlm([{ text: "second" }]);
    let refused: unknown;
    await run(agentId).catch((err: unknown) => (refused = err));
    expect(refused).toBeInstanceOf(ModelSpendCapError);
    // The provider was never called.
    expect(llm.requests).toHaveLength(0);

    const problem = (refused as ModelSpendCapError).problem;
    expect(problem).toMatchObject({
      code: "KITSUDEN_E_QUOTA_EXCEEDED",
      status: 429,
      quota: "tokens_per_day",
      limit: 100,
      spent: 120,
    });
    expect(problem.retry_after).toBeGreaterThan(0);
    expect(problem.retry_after).toBeLessThanOrEqual(86_400);

    // The refused run has a trace, closed, that says why.
    const traces = await db.select().from(agentTraces).where(eq(agentTraces.agentId, agentId));
    const failed = traces.find((t) => t.id !== first.traceId)!;
    expect(failed.status).toBe("error");
    expect(failed.errorMessage).toContain("100 tokens per day");
    expect(failed.tokensIn).toBe(0);
  });

  it("reached in the middle of a run: it stops with what it did, and says so", async () => {
    if (!dbAvailable) return;
    llm = startFakeLlm([ASKS_FOR_A_TOOL, { text: "never asked" }]);
    const agentId = await newAgent({ tokensPerDay: 50 });
    const result = await run(agentId);

    expect(llm.requests).toHaveLength(1);
    expect(result.blocked).toEqual({
      processor: "spend-cap",
      reason: "spend-cap: tokens_per_day",
      where: "answer",
    });
    expect(result.response).toContain("50 tokens per day");
    expect(result.toolCalls?.map((c) => c.name)).toEqual(["kitsuden_system_status"]);
    const trace = await traceOf(result.traceId);
    expect(trace.status).toBe("success");
    expect(trace.tokensIn).toBe(100);
  });

  it("per month: earlier days of the month count, last month's do not", async () => {
    if (!dbAvailable) return;
    const agentId = await newAgent({ tokensPerMonth: 1000 });
    const { first } = utcMonthBounds();
    const lastMonth = new Date(Date.parse(`${first}T00:00:00Z`) - 86_400_000);
    await recordModelSpend(agentId, 5000, 0, lastMonth.getTime());

    llm = startFakeLlm([{ text: "fine" }]);
    expect((await run(agentId)).response).toBe("fine");
    llm.stop();

    // Enough on the first day of this month to reach the cap (today's own is added to it).
    await db
      .insert(agentQuotaUsage)
      .values({ agentId, day: first, writes: 0, units: 0, modelTokens: 1000 })
      .onConflictDoUpdate({
        target: [agentQuotaUsage.agentId, agentQuotaUsage.day],
        set: { modelTokens: 1000 },
      });
    llm = startFakeLlm([{ text: "no" }]);
    const refused = await run(agentId).catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(ModelSpendCapError);
    expect((refused as ModelSpendCapError).refusal.limit).toBe("tokens_per_month");
  });

  it("in dollars: a model without a price is refused; with one, it is counted", async () => {
    if (!dbAvailable) return;
    const agentId = await newAgent({ spendMicroUsdPerDay: 1_000_000 }, { model: "some-model" });

    llm = startFakeLlm([{ text: "x" }]);
    const unpriced = await run(agentId).catch((err: unknown) => err);
    expect(unpriced).toBeInstanceOf(ModelSpendCapError);
    expect((unpriced as ModelSpendCapError).problem).toMatchObject({
      quota: "unpriced_model",
      retryable: false,
    });
    expect(llm.requests).toHaveLength(0);
    llm.stop();

    // $1 per million tokens each way: 600,000 tokens are $0.60, 1,200,000 are $1.20.
    process.env.KITSUDEN_MODEL_PRICES = JSON.stringify({ "openai:some-model": { in: 1, out: 1 } });
    llm = startFakeLlm([{ text: "priced", usage: { in: 500_000, out: 100_000 } }]);
    expect((await run(agentId)).response).toBe("priced");
    expect((await modelSpendUsage(agentId)).microUsdToday).toBe(600_000);
    expect((await run(agentId)).response).toBe("priced");

    const capped = await run(agentId).catch((err: unknown) => err);
    expect(capped).toBeInstanceOf(ModelSpendCapError);
    expect((capped as ModelSpendCapError).refusal).toMatchObject({
      limit: "spend_usd_per_day",
      max: 1_000_000,
      spent: 1_200_000,
    });
    expect((capped as ModelSpendCapError).message).toContain("$1.00 per day");
  });

  it("raising a cap takes effect on the next call", async () => {
    if (!dbAvailable) return;
    const agentId = await newAgent({ tokensPerDay: 10 });
    llm = startFakeLlm([{ text: "ok", usage: { in: 20, out: 0 } }]);
    await run(agentId);
    await expect(run(agentId)).rejects.toBeInstanceOf(ModelSpendCapError);
    await db
      .update(agentIdentities)
      .set({ tokensPerDay: 1000 })
      .where(eq(agentIdentities.id, agentId));
    expect((await run(agentId)).response).toBe("ok");
  });
});

describe("the quota routes", () => {
  it("set the caps in tokens and dollars, and show what was spent", async () => {
    if (!dbAvailable) return;
    const agentId = await newAgent();
    const route = `/api/v1/agents/${agentId}/quotas`;

    const put = await asAdmin("PUT", route, {
      modelTokensPerDay: 50_000,
      modelSpendUsdPerDay: 2.5,
      modelSpendUsdPerMonth: 40,
    });
    expect(put.status).toBe(200);
    expect((await json(put)).limits).toMatchObject({
      modelTokensPerDay: 50_000,
      modelTokensPerMonth: null,
      modelSpendUsdPerDay: 2.5,
      modelSpendUsdPerMonth: 40,
    });
    const [row] = await db.select().from(agentIdentities).where(eq(agentIdentities.id, agentId));
    expect(row!.spendMicroUsdPerDay).toBe(2_500_000);
    expect(row!.tokensPerDay).toBe(50_000);

    llm = startFakeLlm([{ text: "hi", usage: { in: 1000, out: 1000 } }]);
    await run(agentId);
    const read = await json(await asAdmin("GET", route));
    expect(read.modelSpend).toMatchObject({
      tokensToday: 2000,
      tokensThisMonth: 2000,
      callsToday: 1,
      usdToday: 0.00075,
    });

    // null lifts a cap; the others stay.
    const lifted = await json(await asAdmin("PUT", route, { modelSpendUsdPerDay: null }));
    expect(lifted.limits).toMatchObject({ modelSpendUsdPerDay: null, modelSpendUsdPerMonth: 40 });

    // Under a cent, zero and negative are not caps.
    for (const bad of [0, -1, 0.001]) {
      expect((await asAdmin("PUT", route, { modelSpendUsdPerDay: bad })).status).toBe(422);
    }
    expect((await asAdmin("PUT", route, { modelTokensPerDay: 0 })).status).toBe(422);
    // Eight requests through the whole app and a run: past bun's 5 s default on a busy machine.
  }, 30_000);

  it("the playground answers 429 problem+json when the cap is reached", async () => {
    if (!dbAvailable) return;
    const agentId = await newAgent({ tokensPerDay: 5 });
    await recordModelSpend(agentId, 5, 0);
    llm = startFakeLlm([{ text: "no" }]);
    const res = await asAdmin("POST", `/api/admin/agents/${agentId}/chat`, { message: "hello" });
    expect(res.status).toBe(429);
    expect(res.headers.get("content-type")).toContain("application/problem+json");
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await json(res)).toMatchObject({
      success: false,
      code: "KITSUDEN_E_QUOTA_EXCEEDED",
      quota: "tokens_per_day",
    });
    expect(llm.requests).toHaveLength(0);
  });
});
