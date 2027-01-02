/**
 * What a model call costs
 * ============================================================================
 *
 * One place for prices, used by the run trace (what each call cost) and by the
 * spend caps (lib/agent-model-spend.ts). Money is counted in MICRO-USD
 * (millionths of a US dollar) as integers: a cap is compared against a sum, and
 * a sum of floats drifts.
 *
 * ── WHERE A PRICE COMES FROM ───────────────────────────────────────────────
 *
 *   1. `KITSUDEN_MODEL_PRICES`: the operator's own table, JSON, in US dollars
 *      per MILLION tokens:
 *
 *        {"anthropic:claude-opus-5-5": {"in": 4, "out": 20},
 *         "openai:*": {"in": 0.15, "out": 0.6}}
 *
 *      Keys are `provider:model`; `provider:*` covers every model of that
 *      provider the table does not name. A model matches its own key or a key
 *      it starts with followed by `-` (providers answer with a dated version of
 *      the model asked for: `gpt-4o-mini-2024-07-18`). The longest key wins.
 *   2. The built-in table: only the default model of each cloud provider, as
 *      the engine has always estimated them. Prices change and this file does
 *      not follow them: an operator who caps spend in dollars should set 1.
 *   3. Ollama is 0: it runs on the operator's own machine, whatever the model.
 *
 * Anything else has NO price (`null`), which is not the same as free: a trace
 * shows the cost as unknown, and an agent with a dollar cap is refused the
 * call (a cap that counted unknown as 0 would never stop anything).
 */

import { logger } from "@/lib/logger";

export interface ModelPrice {
  /** US dollars per million input tokens. */
  in: number;
  /** US dollars per million output tokens. */
  out: number;
}

const BUILT_IN: Record<string, ModelPrice> = {
  "openai:gpt-4o-mini": { in: 0.15, out: 0.6 },
  "anthropic:claude-opus-5-5": { in: 4, out: 20 },
  "deepseek:deepseek-chat": { in: 0.14, out: 0.28 },
};

type Env = Record<string, string | undefined>;

let parsedFrom: string | undefined;
let parsed: Record<string, ModelPrice> = {};

/** The operator's table. A malformed one is ignored whole, and said once: half a table is a trap. */
export function operatorPrices(env: Env = process.env): Record<string, ModelPrice> {
  const raw = (env["KITSUDEN_MODEL_PRICES"] ?? "").trim();
  if (raw === parsedFrom) return parsed;
  parsedFrom = raw;
  parsed = {};
  if (!raw) return parsed;
  try {
    const table: unknown = JSON.parse(raw);
    if (!table || typeof table !== "object" || Array.isArray(table))
      throw new Error("not an object");
    const out: Record<string, ModelPrice> = {};
    for (const [key, value] of Object.entries(table as Record<string, unknown>)) {
      const price = value as Partial<ModelPrice> | null;
      const ok = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;
      if (!/^[a-z0-9_-]+:.+$/i.test(key) || !price || !ok(price.in) || !ok(price.out)) {
        throw new Error(`entry "${key}" needs {"in": number, "out": number}, both >= 0`);
      }
      out[key.toLowerCase()] = { in: price.in, out: price.out };
    }
    parsed = out;
  } catch (err) {
    logger.warn(
      { reason: err instanceof Error ? err.message : String(err) },
      "[pricing] KITSUDEN_MODEL_PRICES is not valid: ignored, the built-in prices apply"
    );
  }
  return parsed;
}

function lookup(table: Record<string, ModelPrice>, provider: string, model: string) {
  let best: { key: string; price: ModelPrice } | null = null;
  const wanted = `${provider}:${model}`.toLowerCase();
  for (const [key, price] of Object.entries(table)) {
    if (key.endsWith(":*")) continue;
    const k = key.toLowerCase();
    if (wanted !== k && !wanted.startsWith(`${k}-`)) continue;
    if (!best || k.length > best.key.length) best = { key: k, price };
  }
  return best?.price ?? table[`${provider.toLowerCase()}:*`] ?? null;
}

/** The price of a model, or `null` when nobody set one. */
export function priceOf(
  provider: string,
  model: string,
  env: Env = process.env
): ModelPrice | null {
  const own = lookup(operatorPrices(env), provider, model);
  if (own) return own;
  if (provider === "ollama") return { in: 0, out: 0 };
  return lookup(BUILT_IN, provider, model);
}

/** What a call cost in micro-USD (rounded up: a cap errs on the side of stopping), or `null`. */
export function costMicroUsd(
  provider: string,
  model: string,
  tokensIn: number,
  tokensOut: number,
  env: Env = process.env
): number | null {
  const price = priceOf(provider, model, env);
  if (!price) return null;
  // Dollars per million tokens × tokens = micro-USD.
  return Math.ceil(Math.max(0, tokensIn) * price.in + Math.max(0, tokensOut) * price.out);
}

export const microUsdToUsd = (micro: number): number => micro / 1_000_000;
