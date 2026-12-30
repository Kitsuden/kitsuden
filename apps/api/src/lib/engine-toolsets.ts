/**
 * Which kon tools (SDK operations) a run in the engine offers
 * ============================================================================
 *
 * Two toolsets may name them: the run's (`runAgent({ toolset })`) and the
 * agent's own (`run_settings.toolset`). With both, only what is in both; with
 * neither, none: the engine's runs have the core's tools and that is all.
 * Only kon toolsets count here (`kon:<id>`, `kon:<id>/<set>`). The agent's MCP
 * toolset (`mcp_settings`) is another setting: a run never reads it.
 */

import { inToolset, parseToolset, type Toolset } from "./mcp-settings";

export interface EngineToolsets {
  run: Toolset | null;
  agent: Toolset | null;
}

/** Holds no tool: for an agent whose stored toolset can no longer be read. */
export const NO_KON_TOOLS: Toolset = { all: false, fixedItems: new Set(), kons: new Set() };

/** The kon toolset in `text`, or why it is not one: a fixed toolset, an unknown one or none at all. */
function readKonToolset(
  text: string
): { ok: true; toolset: Toolset } | { ok: false; error: string } {
  const parsed = parseToolset(text);
  if (!parsed.ok) return parsed;
  const { toolset } = parsed;
  if (toolset.all || toolset.fixedItems.size > 0) {
    return {
      ok: false,
      error: `Toolset '${text.slice(0, 80)}' is not allowed here: only kon:<id> or kon:<id>/<set> (comma-separated).`,
    };
  }
  return parsed;
}

/**
 * Why a toolset is not made of kons only (`kon:<id>` or `kon:<id>/<set>`,
 * comma-separated), or `null` if it is.
 */
export function konToolsetProblem(text: string): string | null {
  const read = readKonToolset(text);
  return read.ok ? null : read.error;
}

function konToolset(text: string | undefined): Toolset | null {
  // Empty is "not given", as a kon passes a setting nobody filled in.
  if (!text) return null;
  const read = readKonToolset(text);
  if (!read.ok) throw new Error(read.error);
  return read.toolset;
}

/** Reads both toolsets. Throws on anything that is not made of kons only. */
export function engineToolsets(run?: string, agent?: string): EngineToolsets {
  return { run: konToolset(run), agent: konToolset(agent) };
}

/** `crm__list-deals` → `crm`. */
function konInName(toolName: string): string | null {
  const i = toolName.indexOf("__");
  return i > 0 ? toolName.slice(0, i) : null;
}

/**
 * Is this kon tool in every toolset given? `false` with none. `kon` is the
 * tool's kon when it is known: an operation may have a name of its own
 * (`brain_search`), which does not say it.
 */
export function offersKonTool(
  t: EngineToolsets,
  toolName: string,
  kon: string | null = konInName(toolName)
): boolean {
  const given = [t.run, t.agent].filter((set) => set !== null);
  const card = {
    name: toolName,
    source: kon ? ("kon" as const) : ("core" as const),
    kon,
    readOnly: false,
  };
  return given.length > 0 && given.every((set) => inToolset(set, card));
}
