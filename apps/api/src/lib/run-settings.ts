/**
 * Run settings of an agent: its model and the limits of its runs
 * ============================================================================
 *
 * Stored in `agent_identities.run_settings` (migration 0105) and edited by an
 * admin (`PUT /api/v1/agents/:id/run-settings`). They are part of the agent's
 * version. `{}` = the values below, the engine's usual ones.
 *
 * The server caps (`AGENT_MAX_STEPS`, `AGENT_MAX_OUTPUT_TOKENS`) win over the
 * agent; a run may only lower `maxSteps` and `maxOutputTokens`.
 */

import { z } from "zod";

import { listAvailableProviders, type LLMProviderName } from "../services/llm";

import { parseToolset } from "./mcp-settings";

const PROVIDERS = [
  "openai",
  "anthropic",
  "deepseek",
  "ollama",
] as const satisfies readonly LLMProviderName[];

export interface RunSettings {
  maxSteps?: number;
  maxOutputTokens?: number;
  temperature?: number;
  provider?: LLMProviderName;
  model?: string;
  toolset?: string;
}

export interface RunLimits {
  maxSteps: number;
  maxOutputTokens: number;
  temperature: number;
}

const DEFAULTS: RunLimits = { maxSteps: 5, maxOutputTokens: 2048, temperature: 0.7 };
const DEFAULT_CAPS = { maxSteps: 25, maxOutputTokens: 16_000 };

const FIELDS = {
  maxSteps: z.number().int().min(1).max(50),
  maxOutputTokens: z.number().int().min(256).max(32_000),
  temperature: z.number().min(0).max(2),
  provider: z.enum(PROVIDERS),
  model: z.string().trim().min(1).max(100),
  toolset: z.string().max(500),
};

const optional = <T extends z.ZodType>(field: T, description: string) =>
  field.nullable().optional().describe(description);

/** What a save takes: only the fields sent change; `null` removes one. */
export const RunSettingsSchema = z
  .object({
    maxSteps: optional(FIELDS.maxSteps, "Model turns per run. Default: 5."),
    maxOutputTokens: optional(FIELDS.maxOutputTokens, "Tokens per model answer. Default: 2048."),
    temperature: optional(FIELDS.temperature, "Default: 0.7."),
    provider: optional(FIELDS.provider, "LLM provider. Default: the server's."),
    model: optional(FIELDS.model, "Model name. Default: the provider's."),
    toolset: optional(
      FIELDS.toolset,
      "Kon tools of its runs: kon:<id> or kon:<id>/<set>, comma-separated."
    ),
  })
  .strict();

/** Reads `run_settings` from the database without trusting its shape (it is jsonb). */
export function readRunSettings(raw: unknown): RunSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const stored = raw as Record<string, unknown>;
  const output: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(FIELDS)) {
    const r = field.safeParse(stored[name]);
    if (r.success) output[name] = r.data;
  }
  return output as RunSettings;
}

/**
 * Why a toolset is not made of kons only (`kon:<id>` or `kon:<id>/<set>`,
 * comma-separated), or `null` if it is.
 */
export function konToolsetProblem(text: string): string | null {
  const parsed = parseToolset(text);
  if (!parsed.ok) return parsed.error;
  const { toolset } = parsed;
  if (toolset.all || toolset.fixedItems.size > 0) {
    return `Toolset '${text.slice(0, 80)}' is not allowed here: only kon:<id> or kon:<id>/<set> (comma-separated).`;
  }
  return null;
}

/** Why these settings cannot be saved, beyond their shape; `null` if they can. */
export function runSettingsProblem(s: RunSettings): string | null {
  if (s.provider !== undefined && !listAvailableProviders().includes(s.provider)) {
    return `Provider '${s.provider}' is not configured on this server.`;
  }
  return s.toolset === undefined ? null : konToolsetProblem(s.toolset);
}

function capFromEnv(name: string, fallback: number): number {
  const value = Math.floor(Number(process.env[name]));
  return Number.isFinite(value) && value >= 1 ? value : fallback;
}

export function serverCaps(): { maxSteps: number; maxOutputTokens: number } {
  return {
    maxSteps: capFromEnv("AGENT_MAX_STEPS", DEFAULT_CAPS.maxSteps),
    maxOutputTokens: capFromEnv("AGENT_MAX_OUTPUT_TOKENS", DEFAULT_CAPS.maxOutputTokens),
  };
}

/** The limit a run asks for, never above `limit` and never below 1. */
function lowered(limit: number, asked: number | undefined): number {
  if (asked === undefined || !Number.isFinite(asked)) return limit;
  return Math.min(limit, Math.max(1, Math.floor(asked)));
}

export function effectiveLimits(
  s: RunSettings,
  run?: { maxSteps?: number; maxOutputTokens?: number }
): RunLimits {
  const caps = serverCaps();
  return {
    maxSteps: lowered(Math.min(s.maxSteps ?? DEFAULTS.maxSteps, caps.maxSteps), run?.maxSteps),
    maxOutputTokens: lowered(
      Math.min(s.maxOutputTokens ?? DEFAULTS.maxOutputTokens, caps.maxOutputTokens),
      run?.maxOutputTokens
    ),
    temperature: s.temperature ?? DEFAULTS.temperature,
  };
}
