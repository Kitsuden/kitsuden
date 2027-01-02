/**
 * The meter of a run: every model call, counted where it happens
 * ============================================================================
 *
 * A run is many model calls (one per step of the tool loop, plus the one that
 * shapes a structured answer). Before this, the engine added their tokens up
 * and wrote ONE `llm_call` step with the run's totals when it ended well, and
 * nothing when it did not: a trace could not say which call was slow or
 * expensive, and a run that failed lost what it had already spent.
 *
 * `meterProvider` wraps the run's provider once, so every path that calls the
 * model goes through it without knowing (the loop, `structuredAnswer`):
 *
 *   before a call   the agent's spend caps (lib/agent-model-spend.ts). Over one,
 *                   the call is not made: `ModelSpendCapError`.
 *   after a call    one `llm_call` step: model, tokens in and out, latency, cost
 *                   (`cost_micro_usd`; NULL when the model has no price), finish
 *                   reason and how many tools it asked for. And the spend is
 *                   added to the agent's day.
 *   a failed call   the same step with `error_message` and no tokens: the
 *                   provider billed nothing it told us about.
 *
 * The steps carry no text: the answer is put on the last one when the run ends
 * (`agent-engine.ts`, finalizeTrace), so a trace's steps add up to its totals
 * and the conversation history still finds each answer in an `llm_call` step.
 *
 * Writing a step or the spend must not break a run that the provider already
 * answered: failures are logged. The CHECK before the call is different, it
 * fails closed (see agent-model-spend.ts).
 */

import { db } from "@/db";
import { agentTraceSteps } from "@/db/schema";
import {
  checkModelSpend,
  currentModelSpendLimits,
  ModelSpendCapError,
  recordModelSpend,
} from "@/lib/agent-model-spend";
import { logger } from "@/lib/logger";

import type { LLMProviderAdapter, LLMRequestOptions, LLMResponse } from "./llm";
import { costMicroUsd, priceOf } from "./llm/pricing";

export interface RunMeter {
  /** The provider to use for the run: the same one, counted. */
  provider: LLMProviderAdapter;
  /** The next `step_order` of the trace. Every step of the run takes its order here. */
  nextOrder(): number;
  totals(): RunTotals;
  /** The id of the last `llm_call` step written, or null when no call was made. */
  lastCallStepId(): string | null;
}

export interface RunTotals {
  calls: number;
  tokensIn: number;
  tokensOut: number;
  /** Micro-USD of the priced calls. */
  costMicroUsd: number;
  /** Whether some call had no price: the cost above is then a floor, and the trace says unknown. */
  unpriced: boolean;
}

/** How a provider error is written on a step. Never its message when the run is on behalf of a person. */
export function errorKind(err: unknown): string {
  const e = (err ?? {}) as { name?: unknown; status?: unknown; code?: unknown };
  const parts = [e.name, typeof e.status === "number" ? `HTTP ${e.status}` : undefined, e.code]
    .filter((v): v is string => typeof v === "string" && /^[\w .-]{1,64}$/.test(v))
    .join(", ");
  return parts || "no details";
}

export function meterProvider(
  inner: LLMProviderAdapter,
  run: {
    agentId: string;
    traceId: string;
    /** Steps hold no text of a run on behalf of a person, errors included. */
    delegated: boolean;
    /** The first free `step_order` (a reused trace already has steps). */
    firstOrder: number;
  }
): RunMeter {
  let order = run.firstOrder;
  let lastStepId: string | null = null;
  const totals: RunTotals = {
    calls: 0,
    tokensIn: 0,
    tokensOut: 0,
    costMicroUsd: 0,
    unpriced: false,
  };

  async function guard(model: string): Promise<void> {
    // Read at each call: a cap an admin lowers mid-run applies to the next call.
    const limits = await currentModelSpendLimits(run.agentId);
    const check = await checkModelSpend(run.agentId, limits, priceOf(inner.name, model) !== null);
    if (!check.allowed) throw new ModelSpendCapError(check);
  }

  async function writeStep(values: typeof agentTraceSteps.$inferInsert): Promise<void> {
    try {
      const [row] = await db
        .insert(agentTraceSteps)
        .values(values)
        .returning({ id: agentTraceSteps.id });
      if (row) lastStepId = row.id;
    } catch (err) {
      logger.warn({ err, traceId: run.traceId }, "[meter] could not write a model call step");
    }
  }

  async function metered(
    request: LLMRequestOptions,
    call: () => Promise<LLMResponse>
  ): Promise<LLMResponse> {
    const asked = request.model || inner.defaultModel;
    await guard(asked);
    const stepOrder = order++;
    const started = Date.now();
    let response: LLMResponse;
    try {
      response = await call();
    } catch (err) {
      await writeStep({
        traceId: run.traceId,
        stepOrder,
        stepType: "llm_call",
        durationMs: Date.now() - started,
        errorMessage: run.delegated
          ? `model call failed (${errorKind(err)})`
          : `model call failed: ${err instanceof Error ? err.message : String(err)}`.slice(0, 2000),
        metadata: { provider: inner.name, model: asked, failed: true },
        createdAt: new Date(),
      });
      throw err;
    }
    const durationMs = Date.now() - started;
    const tokensIn = response.usage.promptTokens;
    const tokensOut = response.usage.completionTokens;
    // By the model ASKED for: the answer may name a dated version the price table does not.
    const cost = costMicroUsd(inner.name, asked, tokensIn, tokensOut);
    totals.calls++;
    totals.tokensIn += tokensIn;
    totals.tokensOut += tokensOut;
    if (cost === null) totals.unpriced = true;
    else totals.costMicroUsd += cost;

    await writeStep({
      traceId: run.traceId,
      stepOrder,
      stepType: "llm_call",
      durationMs,
      tokensIn,
      tokensOut,
      costMicroUsd: cost,
      metadata: {
        provider: inner.name,
        model: response.model || asked,
        finishReason: response.finishReason,
        toolCalls: response.toolCalls?.length ?? 0,
        ...(request.responseSchema ? { structured: true } : {}),
      },
      createdAt: new Date(),
    });
    await recordModelSpend(run.agentId, tokensIn + tokensOut, cost).catch((err: unknown) =>
      logger.warn({ err, agentId: run.agentId }, "[meter] could not record the model spend")
    );
    return response;
  }

  const provider: LLMProviderAdapter = {
    name: inner.name,
    defaultModel: inner.defaultModel,
    structuredMode: inner.structuredMode,
    complete: (request) => metered(request, () => inner.complete(request)),
    embed: (text, options) => inner.embed(text, options),
    isConfigured: () => inner.isConfigured(),
    ...(inner.completeStream
      ? {
          completeStream: (request: LLMRequestOptions, onText: (delta: string) => void) =>
            metered(request, () => inner.completeStream!(request, onText)),
        }
      : {}),
  };

  return {
    provider,
    nextOrder: () => order++,
    totals: () => ({ ...totals }),
    lastCallStepId: () => lastStepId,
  };
}
