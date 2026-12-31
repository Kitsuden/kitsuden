/**
 * ═══════════════════════════════════════════════════════════════════════════
 * Agent Tools — Kitsuden Agents Engine
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Combines dynamic MCP tools (defined by kons via @kitsuden/engine)
 * with Kitsuden's hardcoded MCP tools to expose them to the LLM.
 *
 * Used by Agent Engine for tool calling.
 */

import { carriesOnBehalf } from "@kitsuden/shared";

// Deep import of the submodule (NOT the @kitsuden/engine facade): the facade
// re-exports modules from apps/api and this file takes part in the graph of
// agents — importing it closed the mega-cycle agent-handler → agent-engine →
// agent-tools → engine-index → ... → agent-handler.
import { executeMCPTool, listMCPTools } from "../../../../packages/engine/src/actions";
import { messageOf } from "../../../../packages/engine/src/errors";
import {
  DECISION_TOOL,
  DECISION_TOOL_DEFINITION,
  decisionView,
  parseDecision,
  recordDecision,
} from "../lib/agent-decisions";
import type { McpAgent } from "../lib/approvals-mcp";
import type { CustomerDataGuard } from "../lib/customer-data";
import { offersKonTool, type EngineToolsets } from "../lib/engine-toolsets";
import type { WrapperMode } from "../lib/mcp-settings";
import type { SessionAgent } from "../lib/operations-mcp";
import { END_UNTRUSTED, START_UNTRUSTED, wrapText } from "../lib/provenance";

import { logToolCall } from "./agent-audit";
import { argumentNames, delegateOf, traceText, type Delegate } from "./agent-delegation";
import { approvalOf } from "./agent-narrowing";
import type { LLMTool, LLMToolParameter } from "./llm/types";
import {
  listHardcodedMCPTools,
  executeHardcodedTool,
  assertToolScope,
  writingTool,
} from "./mcp-tools";

/** The longest text of a kon operation the model gets; the rest is cut, with a notice. */
export const MAX_KON_RESULT_CHARS = 100_000;

export interface AgentToolContext {
  agentId: string;
  agentName: string;
  scopes?: string[];
  traceId?: string;
  keyId?: string;
  /** The agent's `allowedTools` list (empty = no list: the scope decides). */
  allowedTools?: string[];
  /**
   * The kon operations this run was offered (`listKonTools`). No other one can
   * run: an empty `allowedTools` admits every tool, so it cannot tell.
   */
  konTools?: readonly string[];
  /** The agent's human signer, for the kon operations it calls. */
  sponsor?: SessionAgent["sponsor"];
  /** Nobody waits for this run (a cron or event action started it): lib/approvals.ts. */
  unattended?: boolean;
  /** Hold every write for human approval (see `McpAgent.holdWrites`). */
  holdWrites?: boolean;
  /**
   * The run's customer-data guard (lib/customer-data.ts): what the run read and
   * where it may go. External MCP tools check their arguments with it.
   */
  customerData?: CustomerDataGuard;
  /**
   * The run's short-lived credential (services/agent-short-tokens.ts). When set,
   * it is checked before EVERY tool call (not revoked, not expired, agent still
   * active), its id is the call's `keyId`, and the call's scopes are the agent's
   * NOW narrowed by the credential's.
   */
  runCredentialId?: string;
  /**
   * The agent's daily quotas (`agent_identities.writes_per_day` and
   * `budget_units_per_day`, lib/agent-quotas.ts). Each tool call spends them as
   * a `tools/call` over /api/mcp does. `null` or absent: no limit.
   */
  writesPerDay?: number | null;
  budgetUnitsPerDay?: number | null;
  /** The agent's wrapper for untrusted content (`mcpSettings.untrustedWrap`), as over MCP. */
  untrustedWrap?: WrapperMode;
  /**
   * The person the run acts for. Only their id: who they are and whether the agent
   * may still act for them is read again on every call (`executeDelegatedTool`).
   */
  onBehalfOf?: { userId: string };
  /** Told when the call waits for a person's approval: its result is only text. */
  onHeld?: (held: { proposalId: string }) => void;
}

/**
 * A kon tool action's result as the model reads it. The action may return text
 * someone else wrote (a customer's message, a page it fetched): with a wrapper
 * set, it is wrapped like the rows of a core tool. `none` leaves it as it is.
 */
export function wrapToolActionResult(text: string, mode: WrapperMode | undefined): string {
  if (!mode || mode === "none") return text;
  const wrapped = wrapText(text, mode);
  return typeof wrapped === "string" ? wrapped : JSON.stringify(wrapped);
}

/**
 * Returns all the tools available to an agent.
 * If allowedTools is provided, filters to only those.
 */
export function getAgentTools(allowedTools?: string[]): LLMTool[] {
  const dynamicTools: LLMTool[] = listMCPTools().map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description || `Tool: ${t.name}`,
      parameters: (t.inputSchema as LLMToolParameter) || { type: "object", properties: {} },
    },
  }));

  const hardcodedTools = listHardcodedMCPTools();
  // What it chose not to do (lib/agent-decisions.ts), as over MCP.
  const decisionTool: LLMTool = {
    type: "function",
    function: {
      name: DECISION_TOOL,
      description: DECISION_TOOL_DEFINITION.description,
      parameters: DECISION_TOOL_DEFINITION.inputSchema as unknown as LLMToolParameter,
    },
  };
  const allTools = [...dynamicTools, ...hardcodedTools, decisionTool];

  if (!allowedTools || allowedTools.length === 0) {
    return allTools;
  }

  return allTools.filter((tool) => allowedTools.includes(tool.function.name));
}

/**
 * `getAgentTools` plus the approved external MCP tools this agent has an
 * explicit `mcp-external:…` scope for (lib/external-mcp-bridge.ts).
 */
export async function listAgentTools(agent: {
  scopes?: string[];
  allowedTools?: string[];
}): Promise<LLMTool[]> {
  const allowed = agent.allowedTools ?? [];
  const tools = getAgentTools(allowed.length > 0 ? allowed : undefined);
  const { externalToolsFor, externalToolDefinition } = await import("../lib/external-mcp-bridge");
  const taken = new Set(tools.map((t) => t.function.name));
  for (const e of await externalToolsFor({ scopes: agent.scopes ?? [], allowedTools: allowed })) {
    if (taken.has(e.exposedName)) continue;
    const d = externalToolDefinition(e);
    tools.push({
      type: "function",
      function: {
        name: d.name,
        description: d.description,
        parameters: d.inputSchema as unknown as LLMToolParameter,
      },
    });
  }
  return tools;
}

/**
 * The kon operations a run offers: those `agent` can see (its `allowedTools`,
 * its permission for each one, the kon switched on) that are in the run's toolsets.
 */
export async function listKonTools(agent: SessionAgent, t: EngineToolsets): Promise<LLMTool[]> {
  if (!t.run && !t.agent) return [];
  const { operationTools, operationToolCard } = await import("../lib/operations-mcp");
  // The toolsets first: the rules of a kon the run does not use are not asked.
  const offered = (name: string) => offersKonTool(t, name, operationToolCard(name)?.kon);
  return (await operationTools(agent, offered)).map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema as unknown as LLMToolParameter,
    },
  }));
}

/** A kon operation's text as the model gets it: at most `MAX_KON_RESULT_CHARS`, and a notice when cut. */
function cutKonResult(text: string, guard: CustomerDataGuard | undefined): string {
  if (text.length <= MAX_KON_RESULT_CHARS) return text;
  // Never half a customer's value: the guard would not find it. Nor half a surrogate
  // pair: some providers refuse the whole request for it.
  const end = guard?.marked.cutPoint(text, MAX_KON_RESULT_CHARS) ?? MAX_KON_RESULT_CHARS;
  const kept = text.slice(0, end).replace(/[\uD800-\uDBFF]$/, "");
  // The notice is ours: it does not go inside the untrusted text the cut left open.
  const open = kept.lastIndexOf(START_UNTRUSTED) > kept.lastIndexOf(END_UNTRUSTED);
  return `${kept}${open ? END_UNTRUSTED : ""}\n[Result cut: the first ${kept.length} of ${text.length} characters. Ask for less: filter, or read it page by page.]`;
}

/** Spends the agent's daily quota for one call, or throws. Returns how to give it back. */
async function spendQuota(
  context: AgentToolContext,
  usage: { write: boolean; units: number }
): Promise<() => Promise<void>> {
  const { consumeQuota, quotaProblem } = await import("../lib/agent-quotas");
  const quota = await consumeQuota(
    {
      agentId: context.agentId,
      rateLimit: null,
      writesPerDay: context.writesPerDay ?? null,
      budgetUnitsPerDay: context.budgetUnitsPerDay ?? null,
    },
    { request: false, ...usage }
  );
  if (!quota.allowed) {
    throw new Error(String(quotaProblem(quota, "agent-engine").detail ?? "Agent quota exceeded."));
  }
  return quota.giveBack;
}

/** The run's agent as the approval rules take it. */
function approvalAgent(context: AgentToolContext): McpAgent {
  return {
    agentId: context.agentId,
    agentName: context.agentName,
    apiKeyId: context.keyId ?? "",
    scopes: context.scopes ?? [],
    allowedTools: context.allowedTools ?? [],
    sponsor: context.sponsor,
    unattended: context.unattended === true,
    holdWrites: context.holdWrites === true,
  };
}

/** What a call held for a person's approval answers (an error if it is refused), or `null`: it runs. */
async function heldForApproval(
  name: string,
  args: Record<string, unknown>,
  context: AgentToolContext,
  operation: boolean
) {
  // Deferred import: approvals-mcp pulls in the engine facade, and this
  // file cannot import it at the top (see the comment on the imports).
  const { holdToolIfNeeded } = await import("../lib/approvals-mcp");
  const held = await holdToolIfNeeded(name, args, approvalAgent(context), { operation });
  const waiting = held && !held.isError ? approvalOf(held.structuredContent) : undefined;
  if (waiting) context.onHeld?.(waiting);
  return held;
}

/**
 * An operation may store the proposal itself and answer the 202 (kon-registry's installs):
 * that call waits too, if the proposal is this agent's.
 */
async function heldByOperation(
  answer: { status?: number; data?: unknown } | undefined,
  context: AgentToolContext
): Promise<void> {
  const waiting = answer?.status === 202 ? approvalOf(answer.data) : undefined;
  if (!waiting) return;
  const { proposalById } = await import("../lib/approvals");
  const proposal = await proposalById(waiting.proposalId).catch(() => null);
  if (proposal?.agentId === context.agentId) context.onHeld?.(waiting);
}

/**
 * Runs a kon operation as `tools/call` over /api/mcp does (routes/mcp.ts): the
 * same order (quota, approval, the operation) and the same path, so the agent
 * can do here what it can do there and nothing else.
 *
 * For `person` (`executeDelegatedTool`), a call that would wait for approval is
 * refused, and what is audited does not repeat what the operation answered.
 */
async function executeKonTool(
  name: string,
  args: Record<string, unknown>,
  context: AgentToolContext,
  person?: Delegate
): Promise<string> {
  const { isToolRepetition, operationToolArguments, operationToolUsage, runOperationTool } =
    await import("../lib/operations-mcp");
  const start = Date.now();
  let error: string | undefined;
  try {
    // Offered, but its kon went away during the run: nothing else takes its place.
    const usage = operationToolUsage(name);
    if (!usage) throw new Error(`Tool '${name}' is no longer available.`);
    // A repeat (same idempotency_key and arguments) spends nothing.
    const giveBack = (await isToolRepetition(name, args, context.agentId))
      ? null
      : await spendQuota(context, usage);
    if (person) {
      const { operationNeedsApproval } = await import("../lib/approvals-mcp");
      if (await operationNeedsApproval(name, args, approvalAgent(context))) {
        throw new Error(
          `Tool '${name}' needs a person's approval and cannot run on someone's behalf.`
        );
      }
    }
    const held = person ? null : await heldForApproval(name, args, context, true);
    if (held && !held.isError) return JSON.stringify(held.structuredContent);
    const result =
      held ??
      (await runOperationTool(name, args, {
        agentId: context.agentId,
        agentName: context.agentName,
        apiKeyId: context.keyId ?? "",
        scopes: context.scopes ?? [],
        allowedTools: context.allowedTools ?? [],
        sponsor: context.sponsor,
        untrustedWrap: context.untrustedWrap,
        // From the structure, as core tools do: the text is often not JSON, and may be cut.
        onAnswer: (body) => context.customerData?.marked.collect(body),
        onBehalfOf: person,
      }).catch((err: unknown) => {
        if (person) error = traceText(messageOf(err, String(err)), true);
        throw err;
      }));
    if (!result) throw new Error(`Tool '${name}' is no longer available.`);
    const answer = result.structuredContent as
      { idempotentReplayed?: boolean; code?: string; status?: number; data?: unknown } | undefined;
    // Nor does one whose first call finished meanwhile: it ran nothing.
    if (answer?.idempotentReplayed || answer?.code === "KITSUDEN_E_IDEMPOTENCY_NOT_REPLAYABLE") {
      await giveBack?.();
    }
    const text = cutKonResult(result.content.map((c) => c.text).join("\n"), context.customerData);
    if (result.isError) {
      // The code, as over MCP: the text may repeat what the arguments carried.
      error = answer?.code;
      if (person && !/^KITSUDEN_E_\w+$/.test(error ?? "")) error = traceText(text, true);
      throw new Error(text);
    }
    if (usage.write) await heldByOperation(answer, context);
    return text;
  } catch (err: unknown) {
    error ??= messageOf(err, String(err));
    throw err;
  } finally {
    logToolCall(
      context.agentId,
      context.keyId || "unknown",
      name,
      person ? argumentNames(args, operationToolArguments(name)) : Object.keys(args ?? {}).sort(),
      Date.now() - start,
      error === undefined,
      error,
      person?.userId
    );
  }
}

/** A tool's name as a delegated run may store it: the model may write anything in a name nobody offered it. */
export function storedToolName(
  name: string,
  context: Pick<AgentToolContext, "konTools" | "onBehalfOf">
): string {
  return context.onBehalfOf && !context.konTools?.includes(name) ? "[not an offered tool]" : name;
}

/**
 * A call of a run on behalf of a person: only a kon operation the run was offered,
 * and only while the agent may act for them. Both are read again here, with the
 * agent's scopes as they are now: an account is deleted or demoted, and a scope
 * removed, while the model thinks. What does not pass is refused and audited; it
 * never runs as the agent.
 */
async function executeDelegatedTool(
  name: string,
  args: Record<string, unknown>,
  context: AgentToolContext,
  userId: string
): Promise<string> {
  const { operationToolArguments } = await import("../lib/operations-mcp");
  const offered = context.konTools?.includes(name) ?? false;
  const refuse: (reason: string) => never = (reason) => {
    logToolCall(
      context.agentId,
      context.keyId || "unknown",
      storedToolName(name, context),
      argumentNames(args, offered ? operationToolArguments(name) : []),
      0,
      false,
      reason,
      userId
    );
    throw new Error(reason);
  };
  const scopes = context.scopes ?? [];
  if (!carriesOnBehalf(scopes)) {
    refuse("This run can no longer act on behalf of people: the agent lost user:on-behalf.");
  }
  const found = await delegateOf(userId, scopes);
  if (!found.ok) refuse(`This run can no longer act for this person: ${found.reason}.`);
  if (!offered) refuse("This tool cannot run on behalf of a person.");
  const allowed = context.allowedTools ?? [];
  if (allowed.length > 0 && !allowed.includes(name)) {
    refuse(`Tool '${name}' is not in this agent's allowed tools.`);
  }
  return executeKonTool(name, args, { ...context, scopes: found.scopes }, found.person);
}

/**
 * Runs a tool by name.
 * First looks in the kons' operations, then in dynamic tools, then in hardcoded ones.
 */
export async function executeAgentTool(
  name: string,
  args: Record<string, unknown>,
  context: AgentToolContext
): Promise<string> {
  // ── The same gates as /api/mcp (security audit) ──
  // `getAgentTools(allowedTools)` only filtered what is SHOWN to the model; what
  // the model asked for (e.g. after a prompt injection) was run
  // all the same, and without going through human approval.
  if (context.runCredentialId) {
    const { runCredentialStatus } = await import("./agent-short-tokens");
    const status = await runCredentialStatus(context.runCredentialId, context.agentId);
    if (!status.ok) {
      const { logAgentAction } = await import("./agent-audit");
      logAgentAction({
        agentId: context.agentId,
        keyId: context.runCredentialId,
        action: "run_credential_refused",
        resource: "tool",
        resourceId: storedToolName(name, context),
        details: {
          reason: status.reason,
          traceId: context.traceId ?? null,
          ...(context.onBehalfOf ? { onBehalfOf: context.onBehalfOf.userId } : {}),
        },
        success: false,
        errorMessage: status.reason,
      });
      throw new Error(`This run can no longer call tools: ${status.reason}.`);
    }
    context = { ...context, keyId: context.runCredentialId, scopes: status.scopes };
  }
  if (context.onBehalfOf) {
    return executeDelegatedTool(name, args, context, context.onBehalfOf.userId);
  }
  const allowedOnes = context.allowedTools ?? [];
  if (allowedOnes.length > 0 && !allowedOnes.includes(name)) {
    throw new Error(`Tool '${name}' is not in this agent's allowed tools.`);
  }
  // Never held for approval and no quota: recording a choice changes nothing.
  if (name === DECISION_TOOL) {
    const row = await recordDecision(
      context.agentId,
      { ...parseDecision(args), traceId: context.traceId ?? null },
      "engine"
    );
    return JSON.stringify(decisionView(row));
  }
  // A kon operation, only if this run was offered it. If it was not, the name may
  // still be a tool action's, which then runs as it always did.
  if (context.konTools?.includes(name)) return executeKonTool(name, args, context);
  const isDynamicTool = listMCPTools().some((t) => t.name === name);
  if (!isDynamicTool) {
    // Deferred import: see the imports.
    const { isOperationTool } = await import("../lib/operations-mcp");
    if (isOperationTool(name)) {
      throw new Error(`Tool '${name}' is not in this agent's allowed tools.`);
    }
  }
  // An external MCP tool: resolved (explicit scope) and checked against the
  // run's customer-data guard BEFORE it can be proposed or called.
  const bridge = await import("../lib/external-mcp-bridge");
  let external: import("../lib/external-mcp-bridge").ExternalToolEntry | null = null;
  if (!isDynamicTool && bridge.isExternalToolName(name)) {
    const r = await bridge.resolveExternalTool(name, context.scopes ?? []);
    if (!r.ok) throw new Error(r.message);
    external = r.entry;
    const { egressProblem } = await import("../lib/customer-data");
    const { serverConnection } = await import("../lib/external-mcp");
    const server = context.customerData ? await serverConnection(external.serverId) : null;
    if (server && context.customerData) {
      const blocked = egressProblem(context.customerData, {
        url: server.url,
        hostname: new URL(server.url).hostname,
        body: JSON.stringify(args ?? {}),
      });
      if (blocked) {
        // Audited like the other channels (fields as labels, never values).
        context.customerData.onBlock?.({
          channel: "external_mcp",
          decision: "refused",
          ...blocked.block,
        });
        throw new Error(blocked.message);
      }
    }
  }
  // Daily quota, as for a `tools/call` over /api/mcp: each call spends one unit,
  // and a write (a kon tool action, an external tool, a core tool that writes)
  // one write. Before, a run in the engine spent nothing (security audit 2026-11-19).
  await spendQuota(context, {
    write: isDynamicTool || external !== null || writingTool(name),
    units: 1,
  });

  // Never a kon operation here, even if one has this name.
  const held = await heldForApproval(name, args, context, false);
  if (held) return JSON.stringify(held.structuredContent ?? held);

  if (external) {
    // Fingerprint checked with the server again, output wrapped as untrusted.
    const result = await bridge.callExternalTool(external, args, {
      agentId: context.agentId,
      keyId: context.keyId,
      origin: "engine",
      customerData: context.customerData,
      // The agent's wrapper; the bridge always wraps (delimiters at least).
      wrap: context.untrustedWrap,
    });
    const text = result.content.map((c) => c.text).join("\n");
    if (result.isError) throw new Error(text);
    return text;
  }

  const dynamicTools = listMCPTools();
  const isDynamic = dynamicTools.find((t) => t.name === name);

  if (isDynamic) {
    // Tool actions need `mcp:write` (`mcp:read` with `meta.readOnly`), then their requiredScopes.
    assertToolScope(name, context.scopes);
    const toolStart = Date.now();
    let success = true;
    let error: string | undefined;
    try {
      const result = await executeMCPTool(name, args, {
        agentId: context.agentId,
        agentName: context.agentName,
        scopes: context.scopes || [],
        preferToon: false,
        traceId: context.traceId,
      });
      return wrapToolActionResult(JSON.stringify(result), context.untrustedWrap);
    } catch (err: unknown) {
      success = false;
      error = messageOf(err, String(err));
      throw err;
    } finally {
      // The argument NAMES, never their values (they may carry personal
      // data or secrets): security audit.
      logToolCall(
        context.agentId,
        context.keyId || "unknown",
        name,
        Object.keys(args ?? {}).sort(),
        Date.now() - toolStart,
        success,
        error
      );
    }
  }

  assertToolScope(name, context.scopes);
  return executeHardcodedTool(name, args, {
    agentId: context.agentId,
    agentName: context.agentName,
    scopes: context.scopes || [],
    apiKeyId: context.keyId,
    // What the tool returns is tracked; the email tool checks what it sends.
    customerData: context.customerData,
    // Rows written by others are wrapped as the agent asked, as over /api/mcp.
    untrustedWrap: context.untrustedWrap,
  });
}
