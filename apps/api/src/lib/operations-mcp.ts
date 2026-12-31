/**
 * Kons SDK operations as MCP tools
 * ============================================================================
 *
 * Each mounted operation of an SDK kon is a tool (except those
 * excluded with a reason), with the SAME schema as its REST route
 * (`operations-openapi.ts`).
 *
 * ── HOW A TOOL IS EXECUTED ─────────────────────────────────────────────────
 *
 * The handler is not called directly: the operation's HTTP request is built and
 * passed through an internal PIPELINE with the same pieces the API
 * puts in front of a kon, in the same order:
 *
 *   request context (requestId, trace, request-scope)
 *   → identity = the MCP session's agent (`agent` + `user` with their scopes,
 *     just as global authentication leaves it with `Bearer kitsuden_agent_*`)
 *   → the prefix gates of `auth-guard` (`ADMIN_ONLY_ROUTES`)
 *   → `Idempotency-Key` (if the agent sends `idempotency_key`)
 *   → errors as problem+json
 *   → in production, no internal detail in a 5xx for an agent without `admin`
 *     (`errorsWithoutDetail`, as REST; `withoutServerDetail` on the result)
 *   → the kon's RLS transaction (`mountKonRls`)
 *   → the kon's router (validation, permission, handler)
 *
 * This way a tool CANNOT do anything the same key could not do
 * over REST: it inherits authorization, RLS and idempotency without duplicating them.
 * What the MCP session adds on top is its `allowedTools` list.
 *
 * ── ON BEHALF OF A PERSON (`SessionAgent.onBehalfOf`) ──────────────────────
 *
 * Only for operations marked `delegable`, and what runs must be allowed twice:
 *
 *   1. to the AGENT, without running anything: by its scopes alone
 *      (`agentMayDelegate`) and by `delegationGate()` (its denials and the prefix
 *      gates), with its scopes narrowed to what that person could have given it;
 *   2. to the PERSON, running it: the pipeline above with them as `user` and no
 *      `agent`, so gates, policies, RLS and the kon's code treat it as their own
 *      request, and nothing that reads the agent's scopes finds them. Only the
 *      agent's DENIALS go on counting: in `can()` and in the datasets' RLS.
 *
 * The kon can tell by `c.get("actingAgent")`, `user.actingAgent` and the
 * settings `app.acting_agent_*` (engine/src/rls-request.ts).
 *
 * What does NOT go through here (known differences from REST): the per-kon request
 * limit (MCP has its own, 200/min), the Origin check
 * (it is for cookies) and REST's format negotiation: the result text comes out in the
 * shortest LOSSLESS format (`auto`, lib/formats.ts)
 * and `_meta["kitsuden/format"]` says which; `structuredContent` carries the data.
 */

import {
  concedeScope,
  grantsByScopes,
  operationCost,
  operationDenial,
  exclusionMcp,
  isDelegable,
  toolName,
  buildProblem,
  errorCodeFromLegacy,
  errorCodeForStatus,
  type AgentSigner,
  type OperationUser,
  type ProblemDetails,
} from "@kitsuden/shared";
import { Hono, type Context, type Next } from "hono";

import { policyReadsResource } from "../../../../packages/engine/src/authz";
import { failureKind } from "../../../../packages/engine/src/errors";
import { readSseEvents } from "../../../../packages/engine/src/flows";
import {
  failureWithoutText,
  grantsOperation,
  isOnBehalf,
  mountedOperations,
  mountedOperationsVersion,
  ON_BEHALF_FAILURE,
  routeOperation,
  type AnyOperation,
} from "../../../../packages/engine/src/operations";
import { db } from "../db";
import { agentDenials, adminGate, ADMIN_ONLY_ROUTES } from "../middleware/auth-guard";
import { errorsWithoutDetail } from "../middleware/errors-without-detail";
import { idempotency } from "../middleware/idempotency";
import { httpProblems } from "../middleware/problems-http";
import { requestContextMiddleware } from "../middleware/telemetry";
import { enrichUserContext } from "../middleware/user-context";
import { delegatedScopes, type Delegate } from "../services/agent-delegation";

import { inProduction } from "./environment";
import { encodeResponse, META_FORMAT } from "./formats";
import { VALID_IDEMPOTENCY_KEY, requestFingerprint, savedRepetition } from "./idempotency";
import { defaultStores } from "./idempotency-stores";
import { konSwitchedOff } from "./kon-activation";
import { logger } from "./logger";
import type { WrapperMode } from "./mcp-settings";
import { mountKonRls } from "./module-loader";
import {
  ARG_BODY,
  ARG_IDEMPOTENCY,
  mcpTool,
  requestFromArguments,
  guideUri,
  type McpTool,
} from "./operations-openapi";
import { errorResult, withoutServerDetail } from "./problems-mcp";
import { wrapRows, META_PROVENANCE, rowProvenance, type Provenance } from "./provenance";

/** What the MCP knows about a session's agent. */
export interface SessionAgent {
  agentId: string;
  agentName: string;
  apiKeyId: string;
  scopes: string[];
  allowedTools: string[];
  /** The agent's human signer (see @kitsuden/shared signer.ts). */
  sponsor?: AgentSigner | null;
  /** Wrapping for untrusted content (panel; lib/provenance.ts). */
  untrustedWrap?: WrapperMode;
  /**
   * Gets what an operation answered (errors too) as it came, before it is
   * wrapped and encoded: a run tracks the customer data it read from it.
   */
  onAnswer?: (body: unknown) => void;
  /**
   * The person the agent acts for, just read from the database (`delegateOf`):
   * it is trusted as it comes. Whoever sets it has checked `carriesOnBehalf`.
   */
  onBehalfOf?: Delegate;
}

interface Input {
  konId: string;
  mountPath: string;
  op: AnyOperation;
  tool: McpTool;
}

let index: { version: number; byName: Map<string, Input> } | null = null;

/**
 * Builds the request of a tool and refuses it when its path parameters land on
 * ANOTHER operation's route (an `id` equal to a sibling's static segment, such
 * as `/items/export` next to `/items/:id`): the call would run that operation
 * under this tool's name, past the agent's `allowedTools` (security audit
 * 2026-11-19). Throws with a message for the model.
 */
export function toolHttpRequest(e: Pick<Input, "mountPath" | "op">, args: Record<string, unknown>) {
  const request = requestFromArguments(e.mountPath, e.op, args);
  const served = routeOperation(e.op.method, new URL(request.url).pathname);
  if (served && served.op !== e.op) {
    throw new Error(
      "the path parameters reach a different operation than this tool's; use that operation's own tool"
    );
  }
  return request;
}

function tools(): Map<string, Input> {
  const version = mountedOperationsVersion();
  if (index?.version === version) return index.byName;
  const byName = new Map<string, Input>();
  for (const { konId, mountPath, operations: operations } of mountedOperations()) {
    for (const op of operations) {
      const tool = mcpTool(konId, mountPath, op);
      if (!tool) continue;
      if (byName.has(tool.name)) {
        logger.warn({ tool: tool.name }, "[mcp] duplicate tool name; the first one is kept");
        continue;
      }
      byName.set(tool.name, { konId, mountPath, op, tool });
    }
  }
  index = { version, byName };
  return byName;
}

/**
 * The scopes the agent acts with. For a person, without what that person could
 * not have given it, whether or not the caller already removed it.
 */
function actingScopes(a: SessionAgent): string[] {
  return a.onBehalfOf ? delegatedScopes(a.onBehalfOf.role, a.scopes) : a.scopes;
}

/** The user the session's agent reaches the operations as. */
function agentUser(a: SessionAgent) {
  return {
    id: a.agentId,
    name: a.agentName,
    role: "agent",
    scopes: actingScopes(a),
    sponsor: a.sponsor ?? null,
  };
}

/** The user of a call on behalf of `person`. No `scopes`: they would be read as an agent's. */
function personUser(a: SessionAgent, person: Delegate) {
  return {
    id: person.userId,
    name: person.name,
    email: person.email,
    role: person.role,
    image: null,
    actingAgent: { id: a.agentId, scopes: actingScopes(a) },
  };
}

/**
 * May the agent run this operation for a person at all? Only if its SCOPES say so:
 * the operation's, or the one of its policy's action. The policy's rule and
 * `roles` are not asked for the agent. A rule answers about a row, and
 * the handler and the row checks will run as the person: a rule that is public,
 * or that leaves the decision to the handler, would let the agent in and nobody
 * would ask about it again. What the person may do is asked apart.
 */
function agentMayDelegate(agent: SessionAgent, e: Input): boolean {
  if (!isDelegable(e.op)) return false;
  const scopes = actingScopes(agent);
  if (operationDenial(scopes, e.konId, e.op)) return false;
  if (grantsByScopes(scopes, e.konId, e.op).granted) return true;
  const policy = e.op.permission?.policy;
  return policy !== undefined && concedeScope(scopes, `${policy.resource}:${policy.action}`);
}

/**
 * Should this agent SEE the tool? If its `allowedTools` list allows it and
 * if the operation's permission grants it (the SAME check the REST route does:
 * scopes ∪ roles ∪ the kon's policy): advertising those it cannot
 * use only invites failure.
 *
 * A policy checked in the handler (`policy.inHandler`) is advertised only when
 * its rule reads the resource (update, delete of one's own…): that is decided
 * at execution time. A rule that ignores the resource (create, vote, moderate:
 * the handlers call `h.can({})`) is checked here like any other. Before, a
 * read-only agent searching for "comment" was offered `comments__create-comment`
 * and got 403 when it called it.
 *
 * On behalf of a person: only if it can be delegated, the agent's scopes grant it
 * and that person would see it.
 *
 * An operation whose rule throws here is hidden, with a warning.
 */
async function visible(agent: SessionAgent, e: Input): Promise<boolean> {
  if (agent.allowedTools.length > 0 && !agent.allowedTools.includes(e.tool.name)) return false;
  // A kon disabled or uninstalled since startup: its tools are no longer advertised
  // (and the pipeline's guard refuses the call).
  if (await konSwitchedOff(e.konId)) return false;
  const person = agent.onBehalfOf;
  if (person && !agentMayDelegate(agent, e)) return false;
  try {
    return await visibleTo(person ? personUser(agent, person) : agentUser(agent), e);
  } catch (err) {
    // A rule that reads its row and got none. One operation less, not a list less.
    logger.warn(
      { ...failureKind(err), tool: e.tool.name },
      `[mcp] the operation's rule failed without a resource: it is not offered${person ? " on behalf of a person" : ""}`
    );
    return false;
  }
}

async function visibleTo(user: OperationUser, e: Input): Promise<boolean> {
  const permission = e.op.permission;
  if (!permission) return true;
  const policy = permission.policy;
  if (policy?.inHandler && policyReadsResource(policy.resource, policy.action) !== false) {
    return true;
  }
  return grantsOperation(e.konId, e.op, user);
}

/**
 * The operation tools this session can see (for `tools/list`). With `only`, of those: the
 * permission of the others is not asked.
 */
export async function operationTools(
  agent: SessionAgent,
  only: (name: string) => boolean = () => true
): Promise<McpTool[]> {
  const output: McpTool[] = [];
  for (const e of tools().values()) {
    if (only(e.tool.name) && (await visible(agent, e))) output.push(e.tool);
  }
  return output;
}

/**
 * What a call to this SDK tool spends from the quota:
 * a write if it is not GET, and the declared `cost` (1 by default). `null` if
 * it is not an SDK tool.
 */
export function operationToolUsage(name: string): { write: boolean; units: number } | null {
  const e = tools().get(name);
  if (!e) return null;
  return { write: e.op.method !== "GET", units: operationCost(e.op) };
}

/** The arguments an SDK tool declares; none if it is not one. */
export function operationToolArguments(name: string): string[] {
  return Object.keys((tools().get(name)?.tool.inputSchema.properties ?? {}) as object);
}

/**
 * The REST request this SDK tool would make (to decide whether
 * it needs approval and store it as a proposal). `null` if it is not an SDK tool;
 * `{ error }` if the arguments are not valid (then it is not proposed: the call
 * goes on and returns its validation error).
 */
export function toolRequest(
  name: string,
  args: unknown
):
  | { konId: string; op: AnyOperation; method: string; path: string; query: string; body: unknown }
  | { error: string }
  | null {
  const e = tools().get(name);
  if (!e) return null;
  const argsObject = (
    args && typeof args === "object" && !Array.isArray(args) ? args : {}
  ) as Record<string, unknown>;
  const valid = Object.keys((e.tool.inputSchema.properties ?? {}) as Record<string, unknown>);
  if (Object.keys(argsObject).some((k) => !valid.includes(k)))
    return { error: "unknown arguments" };
  try {
    const request = toolHttpRequest(e, argsObject);
    const url = new URL(request.url);
    return {
      konId: e.konId,
      op: e.op,
      method: e.op.method,
      path: url.pathname,
      query: url.search,
      body: argsObject[ARG_BODY],
    };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

/**
 * Is this call the REPLAY of one already made (same
 * `idempotency_key`, same arguments)? Then no quota is charged: the pipeline's
 * idempotency will replay it without executing anything.
 */
export async function isToolRepetition(
  name: string,
  args: unknown,
  agentId: string
): Promise<boolean> {
  const e = tools().get(name);
  if (!e) return false;
  const argsObject = (
    args && typeof args === "object" && !Array.isArray(args) ? args : {}
  ) as Record<string, unknown>;
  const key = argsObject[ARG_IDEMPOTENCY];
  if (typeof key !== "string" || !VALID_IDEMPOTENCY_KEY.test(key)) return false;
  try {
    const request = toolHttpRequest(e, argsObject);
    const url = new URL(request.url);
    const headers = (request.init.headers ?? {}) as Record<string, string>;
    const body =
      typeof request.init.body === "string"
        ? new TextEncoder().encode(request.init.body)
        : new Uint8Array();
    const fingerprint = requestFingerprint({
      method: e.op.method,
      path: url.pathname,
      query: url.search,
      type: headers["content-type"] ?? "",
      body,
    });
    return await savedRepetition(defaultStores(), `agent:${agentId}`, key, fingerprint);
  } catch {
    return false;
  }
}

export interface GuideResource {
  uri: string;
  name: string;
  mimeType: "text/markdown";
  description: string;
}

/**
 * The guides (`kitsuden://guide/<tool>`) of the tools this
 * session SEES: the same visibility as `tools/list`, so as not to describe what
 * the agent cannot use.
 */
export async function guideResources(agent: SessionAgent): Promise<GuideResource[]> {
  const output: GuideResource[] = [];
  for (const e of tools().values()) {
    if (!e.op.guide || !(await visible(agent, e))) continue;
    output.push({
      uri: guideUri(e.tool.name),
      name: `Guide: ${e.tool.name}`,
      mimeType: "text/markdown",
      description: `How to use ${e.tool.name}: when, prerequisites, examples, common mistakes`,
    });
  }
  return output;
}

/**
 * The guide text of a tool, or `null` if the URI is not for a
 * guide, the tool has none or this session does not see it (answered the same as
 * for one that does not exist).
 */
export async function readGuide(uri: string, agent: SessionAgent): Promise<string | null> {
  const prefix = guideUri("");
  if (!uri.startsWith(prefix)) return null;
  const e = tools().get(uri.slice(prefix.length));
  if (!e?.op.guide || !(await visible(agent, e))) return null;
  return markdownGuide(e);
}

function markdownGuide(e: Input): string {
  const g = e.op.guide!;
  const h = e.tool;
  const lines = [`# ${h.name}`, "", h.title, ""];
  if (g.whenToUse) lines.push("## When to use", "", g.whenToUse, "");
  if (g.before?.length)
    lines.push("## Before calling it", "", ...g.before.map((a) => `- ${a}`), "");
  if (g.examples?.length) {
    lines.push("## Examples", "");
    for (const ej of g.examples) {
      lines.push(`### ${ej.title}`, "", "```json", JSON.stringify(ej.args, null, 2), "```", "");
    }
  }
  if (g.traps?.length) {
    lines.push("## Common mistakes", "", ...g.traps.map((t) => `- **${t.if}** → ${t.then}`), "");
  }
  lines.push("## Contract", "", h.description, "");
  return lines.join("\n");
}

/**
 * For toolsets (lib/mcp-settings.ts): which kon an SDK tool belongs to
 * and whether it only reads (GET). `null` if it is not an SDK tool.
 */
export function operationToolCard(name: string): { kon: string; readOnly: boolean } | null {
  const e = tools().get(name);
  if (!e) return null;
  return { kon: e.konId.replace(/^kon-/, ""), readOnly: e.op.method === "GET" };
}

/** Is it a tool generated by the SDK? */
export function isOperationTool(name: string): boolean {
  return tools().has(name);
}

/** For coverage: each mounted operation, with its tool or its reason. */
export function operationsMcpInventory(): {
  route: string;
  name: string | null;
  excluded: string | null;
}[] {
  const output: { route: string; name: string | null; excluded: string | null }[] = [];
  for (const { konId, mountPath, operations: operations } of mountedOperations()) {
    for (const op of operations) {
      const route = `${op.method} ${op.route === "/" ? mountPath : `${mountPath}${op.route}`}`;
      const excluded = exclusionMcp(op);
      output.push({ route, name: excluded === null ? toolName(konId, op) : null, excluded });
    }
  }
  return output;
}

// ── El pipeline ─────────────────────────────────────────────────────────────

type EnvPipeline = { Bindings: { agent: SessionAgent } };

let pipeline: { version: number; app: Hono<EnvPipeline> } | null = null;

function agentIdentity() {
  return async (c: Context<EnvPipeline>, next: Next) => {
    const a = c.env.agent;
    const set = c.set as (k: string, v: unknown) => void;
    set("agent", {
      agentId: a.agentId,
      agentName: a.agentName,
      scopes: actingScopes(a),
      keyId: a.apiKeyId,
      allowedTools: a.allowedTools,
      sponsor: a.sponsor ?? null,
      rateLimit: 0,
      writesPerDay: null,
      budgetUnitsPerDay: null,
    });
    // The same shape that global authentication (index.ts) leaves for an agent
    set("user", {
      ...agentUser(a),
      email: `agent@${a.agentId}.kitsuden.local`,
      image: null,
    });
    set("session", null);
    await next();
  };
}

/** The person's, if the agent acts for one; otherwise the agent's. */
function callerIdentity() {
  const asAgent = agentIdentity();
  return async (c: Context<EnvPipeline>, next: Next) => {
    const a = c.env.agent;
    const person = a.onBehalfOf;
    if (!person) return asAgent(c, next);
    const set = c.set as (k: string, v: unknown) => void;
    set("user", personUser(a, person));
    set("session", null);
    set("actingAgent", {
      agentId: a.agentId,
      agentName: a.agentName,
      scopes: actingScopes(a),
    });
    // The kon's handler gets this context: the session's agent is not for it.
    c.env = {} as EnvPipeline["Bindings"];
    return enrichUserContext(c as never, next);
  };
}

/**
 * Hono's own handler, which prints the whole error (a database one carries the
 * query's parameters), except that on behalf of a person the log gets what kind of
 * error it was. The answer is the same for both.
 */
function onPipelineError(err: Error, c: Context<EnvPipeline>): Response {
  if ("getResponse" in err) {
    const res = (err as { getResponse(): Response }).getResponse();
    return c.newResponse(res.body, res);
  }
  // `delegationGate` runs as the agent: there, only the session tells.
  if (isOnBehalf(c) || c.env.agent?.onBehalfOf) {
    logger.error(failureWithoutText(c, err), `[mcp] ${ON_BEHALF_FAILURE}`);
  } else {
    console.error(err);
  }
  return c.text("Internal Server Error", 500);
}

let gate: Hono<EnvPipeline> | null = null;

/** The gates in front of every kon, as the agent, and nothing behind them: 204 if it passes. */
function delegationGate(): Hono<EnvPipeline> {
  if (gate) return gate;
  gate = new Hono<EnvPipeline>();
  gate.onError(onPipelineError);
  gate.use("*", requestContextMiddleware() as never);
  gate.use("*", agentIdentity());
  gate.use("*", agentDenials as never);
  gate.use("*", adminGate(ADMIN_ONLY_ROUTES) as never);
  gate.all("*", (c) => c.body(null, 204));
  return gate;
}

function buildPipeline(): Hono<EnvPipeline> {
  const app = new Hono<EnvPipeline>();
  app.onError(onPipelineError);
  app.use("*", requestContextMiddleware() as never);
  app.use("*", callerIdentity());
  app.use("*", agentDenials as never);
  app.use("*", adminGate(ADMIN_ONLY_ROUTES) as never);
  app.use(
    "/api/*",
    idempotency({
      stores: defaultStores,
      notify: (message, data) => logger.warn(data, message),
    }) as never
  );
  app.use("*", httpProblems() as never);
  // The same net as REST (index.ts): in production a kon's 5xx does not hand its
  // internal message (SQL, paths) to an agent without `admin`. Inside
  // httpProblems, so the masked body still becomes a problem+json.
  app.use("*", errorsWithoutDetail(inProduction) as never);
  for (const { konId, mountPath, router } of mountedOperations()) {
    mountKonRls(app as never, mountPath, konId);
    app.route(mountPath, router as never);
  }
  return app;
}

function app(): Hono<EnvPipeline> {
  const version = mountedOperationsVersion();
  if (pipeline?.version !== version) pipeline = { version, app: buildPipeline() };
  return pipeline.app;
}

/** Keys under which a kon usually returns its list. */
const LIST_KEYS = ["items", "data", "entries", "results", "rows", "posts", "records"] as const;

/**
 * The rows of a kon response: the array, the list under a
 * known key, or the whole object as one row. It also returns how to
 * rebuild the response with the changed rows.
 */
function responseRows(body: object): { rows: unknown[]; mount: (rows: unknown[]) => unknown } {
  if (Array.isArray(body)) return { rows: body, mount: (f) => f };
  const o = body as Record<string, unknown>;
  for (const k of LIST_KEYS) {
    const v = o[k];
    if (Array.isArray(v) && v.every((x) => x && typeof x === "object")) {
      return { rows: v, mount: (f) => ({ ...o, [k]: f }) };
    }
  }
  return { rows: [o], mount: (f) => f[0] };
}

async function markProvenance(
  body: object,
  agent: SessionAgent
): Promise<{ data: unknown; provenance: Provenance } | null> {
  try {
    const { rows: rows, mount } = responseRows(body);
    const mode = agent.untrustedWrap ?? "none";
    // agent_identities has no RLS: the global connection is enough to classify.
    const provenance = await rowProvenance(rows, db as never, {
      reader: agent.agentId,
      wrap: mode,
    });
    return { data: mode === "none" ? body : mount(wrapRows(rows, provenance, mode)), provenance };
  } catch (err) {
    logger.warn(
      agent.onBehalfOf ? failureKind(err) : { err },
      "[mcp] could not compute provenance"
    );
    return null;
  }
}

export interface McpResult {
  content: { type: "text"; text: string }[];
  structuredContent?: unknown;
  isError?: boolean;
  _meta?: Record<string, unknown>;
}

function argumentsProblem(
  name: string,
  detail: string,
  extra?: Record<string, unknown>
): ProblemDetails {
  return buildProblem({
    code: "KITSUDEN_E_VALIDATION",
    detail: `Invalid arguments for '${name}': ${detail}`,
    instance: "/api/mcp",
    extensions: extra,
  });
}

function notAllowed(detail: string): McpResult {
  return errorResult(buildProblem({ code: "KITSUDEN_E_FORBIDDEN", detail, instance: "/api/mcp" }));
}

function jsonOrText(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/**
 * Executes an SDK tool. `null` if the name is not an operation
 * (the call continues through the usual tools).
 */
export async function runOperationTool(
  name: string,
  args: unknown,
  agent: SessionAgent
): Promise<McpResult | null> {
  const e = tools().get(name);
  if (!e) return null;

  if (agent.allowedTools.length > 0 && !agent.allowedTools.includes(name)) {
    return notAllowed(`Tool '${name}' is not in this agent's allowed tools.`);
  }
  if (agent.onBehalfOf && !agentMayDelegate(agent, e)) {
    return notAllowed(
      isDelegable(e.op)
        ? `This agent has no permission for '${name}'.`
        : `Tool '${name}' cannot run on behalf of a person.`
    );
  }

  const argsObject = (
    args && typeof args === "object" && !Array.isArray(args) ? args : {}
  ) as Record<string, unknown>;
  const valid = Object.keys((e.tool.inputSchema.properties ?? {}) as Record<string, unknown>);
  const extras = Object.keys(argsObject).filter((k) => !valid.includes(k));
  if (extras.length > 0) {
    return errorResult(
      argumentsProblem(
        name,
        `does not know ${extras.map((s) => `'${s}'`).join(", ")}. Valid arguments: ${valid.join(", ") || "(none)"}.` +
          (e.op.input?.body ? ` The body goes whole in '${ARG_BODY}'.` : ""),
        { unknownKeys: extras, validKeys: valid }
      )
    );
  }
  let request;
  try {
    request = toolHttpRequest(e, argsObject);
  } catch (err) {
    return errorResult(argumentsProblem(name, (err as Error).message));
  }

  let res: Response | null = null;
  if (agent.onBehalfOf) {
    res = await delegationGate().request(request.url, request.init, { agent });
    if (res.status === 204) res = null;
  }
  res ??= await app().request(request.url, request.init, { agent });
  const type = res.headers.get("content-type") ?? "";
  const text = await res.text();
  let body: unknown = type.includes("json") && text ? jsonOrText(text) : text;
  agent.onAnswer?.(body);
  // Whose scopes say whether a server error is shown: for a person, nobody's.
  const readerScopes = agent.onBehalfOf ? [] : agent.scopes;
  // A flow (plan C5): over MCP, the LIST of its events. An
  // `error` event is the tool's error (with its problem+json).
  if (res.status === 200 && type.includes("text/event-stream")) {
    const events = readSseEvents(text);
    agent.onAnswer?.(events.map((ev) => jsonOrText(ev.data)));
    const failure = events.find((ev) => ev.event === "error");
    if (failure) {
      let p: unknown;
      try {
        p = JSON.parse(failure.data);
      } catch {
        p = null;
      }
      return errorResult(
        withoutServerDetail(
          p && typeof p === "object" && "code" in (p as object)
            ? (p as ProblemDetails)
            : buildProblem({ code: "KITSUDEN_E_INTERNAL", status: 500, instance: "/api/mcp" }),
          readerScopes,
          inProduction()
        )
      );
    }
    body = events
      .filter((ev) => !ev.event || ev.event === "message")
      .map((ev) => jsonOrText(ev.data));
  }

  if (res.status >= 400) {
    const problem =
      body && typeof body === "object" && "code" in (body as object)
        ? (body as ProblemDetails)
        : buildProblem({
            code:
              errorCodeFromLegacy((body as { code?: unknown })?.code) ??
              errorCodeForStatus(res.status),
            status: res.status,
            detail: typeof body === "string" ? body.slice(0, 500) : undefined,
            instance: "/api/mcp",
          });
    return errorResult(withoutServerDetail(problem, readerScopes, inProduction()));
  }

  const replay = res.headers.get("idempotent-replayed") === "true";
  // A read brings what others wrote: who is marked (and it is wrapped
  // if the agent asked). Writes return what the agent sent.
  const flagged =
    e.op.method === "GET" && res.status !== 204 && body && typeof body === "object"
      ? await markProvenance(body, agent)
      : null;
  const data = res.status === 204 ? null : (flagged?.data ?? body);
  const output =
    typeof data === "string" ? null : encodeResponse(data, "auto", { key: `mcp:${name}` });
  const meta: Record<string, unknown> = {};
  if (output) meta[META_FORMAT] = output.format;
  if (flagged)
    meta[META_PROVENANCE] = {
      ...flagged.provenance,
      source: `kon:${e.konId.replace(/^kon-/, "")}`,
    };
  return {
    content: [{ type: "text", text: output ? output.text : (data as string) }],
    ...(Object.keys(meta).length ? { _meta: meta } : {}),
    structuredContent: {
      status: res.status,
      ...(replay ? { idempotentReplayed: true } : {}),
      data,
    },
  };
}
