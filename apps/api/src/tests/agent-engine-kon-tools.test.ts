/**
 * Agents run in the engine use the kons' SDK operations, through the path of
 * /api/mcp (lib/operations-mcp.ts): a real run on the test Postgres against a
 * fake provider, and the same calls over a real MCP session to compare.
 */

import { defineOperation, type KonContext } from "@kitsuden/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import {
  operationsRouter,
  registerMountedOperations,
} from "../../../../packages/engine/src/operations";
import { db } from "../db";
import { agentAuditLogs, agentIdentities, agentProposals, agentTraceSteps } from "../db/schema";
import { app } from "../index";
import { agentUsage } from "../lib/agent-quotas";
import { approvalsSnapshot, saveAgentUnattended, saveApprovalsConfig } from "../lib/approvals";
import { trackStartupKon } from "../lib/kon-activation";
import { bindKonContext } from "../lib/kon-setup";
import { logger } from "../lib/logger";
import { registerKonToolsets } from "../lib/mcp-settings";
import type { RunSettings } from "../lib/run-settings";
import { createTestKonContext } from "../lib/test-kon-context";
import { optionalAuth, requireAuth } from "../middleware/auth";
import { flushAgentAudit } from "../services/agent-audit";
import { createAgent } from "../services/agent-auth";
import { runAgent, type AgentEngineOptions } from "../services/agent-engine";
import { mintRunCredential } from "../services/agent-short-tokens";
import {
  executeAgentTool,
  listAgentTools,
  MAX_KON_RESULT_CHARS,
  type AgentToolContext,
} from "../services/agent-tools";

import { startFakeLlm } from "./helpers/fake-llm";
import { generateTestId, isDatabaseAvailable } from "./setup";

const KON = "kon-qa-engine";
const MOUNT = "/api/qa-engine";
const LIST = "qa-engine__list-things";
const CREATE = "qa-engine__create-thing";
const SECRET = "qa-engine__secret-things";
const BIG = "qa-engine__big-things";
const NAMED = "qa_engine_named";

const SCOPES = ["mcp:connect", "mcp:read", "qa-engine:read", "qa-engine:write"];
const created: string[] = [];

const read = { scopes: ["qa-engine:read"] };
const Things = z.object({ items: z.array(z.object({ id: z.string(), title: z.string() })) });
const things = () => ({ items: [{ id: "t1", title: "a thing somebody wrote" }] });

const operations = [
  defineOperation({
    id: "list-things",
    method: "GET",
    route: "/things",
    summary: "List things",
    description: "The things there are.",
    unpaginated: "A fixed list of one thing.",
    access: "session",
    permission: read,
    output: { schema: Things },
    handle: things,
  }),
  defineOperation({
    id: "create-thing",
    method: "POST",
    route: "/things",
    summary: "Create a thing",
    description: "Creates a thing with a title.",
    access: "session",
    permission: { scopes: ["qa-engine:write"] },
    input: { body: z.object({ title: z.string() }) },
    output: { status: 201, schema: z.object({ title: z.string() }) },
    handle: ({ body }) => {
      created.push(body.title);
      return { title: body.title };
    },
  }),
  defineOperation({
    id: "secret-things",
    method: "GET",
    route: "/secret",
    summary: "Secret things",
    description: "Things a person must approve reading.",
    access: "session",
    permission: read,
    sensitive: true,
    output: { schema: Things },
    handle: things,
  }),
  defineOperation({
    id: "big-things",
    method: "GET",
    route: "/big",
    summary: "Big things",
    description: "More text than a model should read.",
    access: "session",
    permission: read,
    output: { schema: z.object({ text: z.string() }) },
    handle: () => ({ text: "x y".repeat(100_000) }),
  }),
  defineOperation({
    id: "named-things",
    method: "GET",
    route: "/named",
    summary: "Things under a fixed name",
    description: "An operation whose tool has a name of its own.",
    access: "session",
    permission: read,
    mcp: { name: NAMED },
    output: { schema: Things },
    handle: things,
  }),
];

const ctx = createTestKonContext({
  auth: { requireAuth, optionalAuth } as unknown as KonContext["auth"],
});
const router = operationsRouter(KON, operations, ctx);

let dbAvailable = false;
let llm: ReturnType<typeof startFakeLlm> | undefined;
const createdAgents: string[] = [];
const closers: (() => Promise<void>)[] = [];

interface TestAgent {
  id: string;
  name: string;
  token: string;
  scopes: string[];
  allowedTools: string[];
}

async function newAgent(
  o: { scopes?: string[]; allowedTools?: string[]; runSettings?: RunSettings; mcp?: object } = {}
): Promise<TestAgent> {
  const scopes = o.scopes ?? SCOPES;
  const allowedTools = o.allowedTools ?? [];
  const name = `kon-tools-${generateTestId()}`;
  const { agent, plainApiKey } = await createAgent({
    name,
    scopes,
    allowedTools,
    rateLimit: 100_000,
  });
  createdAgents.push(agent.id);
  if (o.runSettings || o.mcp) {
    await db
      .update(agentIdentities)
      .set({
        ...(o.runSettings ? { runSettings: o.runSettings } : {}),
        ...(o.mcp ? { mcpSettings: o.mcp } : {}),
      })
      .where(eq(agentIdentities.id, agent.id));
  }
  return { id: agent.id, name, token: plainApiKey, scopes, allowedTools };
}

function run(agent: TestAgent, options: Partial<AgentEngineOptions> = {}) {
  return runAgent({
    agentId: agent.id,
    message: `question ${generateTestId()}`,
    enableMemory: false,
    enableBrainSearch: false,
    ...options,
  });
}

/** The tool names the model was offered in its first turn. */
const offered = (): string[] =>
  (llm!.requests[0].tools ?? []).map((t: { function: { name: string } }) => t.function.name);

/** The last tool result the model received. */
const lastToolResult = (): string =>
  llm!.requests.at(-1).messages.findLast((m: { role: string }) => m.role === "tool").content;

const coreTools = async (a: TestAgent) =>
  (await listAgentTools({ scopes: a.scopes, allowedTools: a.allowedTools })).map(
    (t) => t.function.name
  );

interface Outcome {
  refused: boolean;
  text: string;
}

/** The call as the engine makes it. */
async function inEngine(
  agent: TestAgent,
  name: string,
  args: Record<string, unknown>,
  context: Partial<AgentToolContext> = {}
): Promise<Outcome> {
  const credential = await mintRunCredential(agent.id, agent.scopes, crypto.randomUUID());
  try {
    const text = await executeAgentTool(name, args, {
      agentId: agent.id,
      agentName: agent.name,
      allowedTools: agent.allowedTools,
      konTools: [name],
      runCredentialId: credential.id,
      ...context,
    });
    return { refused: false, text };
  } catch (err) {
    return { refused: true, text: (err as Error).message };
  }
}

/** The same call over /api/mcp. */
async function overMcp(
  agent: TestAgent,
  name: string,
  args: Record<string, unknown>
): Promise<Outcome> {
  const headers = { Authorization: `Bearer ${agent.token}`, "Content-Type": "application/json" };
  const stream = await app.request(new Request("http://localhost:3000/api/mcp", { headers }));
  const reader = stream.body!.getReader();
  closers.push(() => reader.cancel().catch(() => {}));
  let text = "";
  while (!text.includes("\n\n")) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  const sessionId = text.match(/sessionId=([a-zA-Z0-9-]+)/)![1]!;
  const res = await app.request(
    new Request(`http://localhost:3000/api/mcp?sessionId=${sessionId}`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    })
  );
  const body = (await res.json()) as {
    error?: { message: string };
    result?: { isError?: boolean; content: { text: string }[] };
  };
  if (body.error) return { refused: true, text: body.error.message };
  return { refused: body.result!.isError === true, text: body.result!.content[0]!.text };
}

beforeAll(async () => {
  dbAvailable = await isDatabaseAvailable();
  registerKonToolsets(KON, { reader: ["list-things"] });
  registerMountedOperations(KON, MOUNT, operations, router);
});

afterEach(() => {
  llm?.stop();
  llm = undefined;
  created.length = 0;
});

afterAll(async () => {
  for (const close of closers) await close();
  // Mounted operations cannot be unmounted one kon at a time: leave this one with none.
  registerMountedOperations(KON, MOUNT, [], router);
  registerKonToolsets(KON, undefined);
  if (createdAgents.length) {
    await db.delete(agentIdentities).where(inArray(agentIdentities.id, createdAgents));
  }
});

describe("a kon operation gives the same in the engine as over /api/mcp", () => {
  async function same(agent: TestAgent, name: string, args: Record<string, unknown>) {
    const engine = await inEngine(agent, name, args);
    const mcp = await overMcp(agent, name, args);
    expect(engine).toEqual(mcp);
    return engine;
  }

  it("allowed: the same text", async () => {
    if (!dbAvailable) return;
    const r = await same(await newAgent(), LIST, {});
    expect(r.refused).toBe(false);
    expect(r.text).toContain("a thing somebody wrote");
  });

  it("allowed, with the agent's untrusted wrapper: wrapped once", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent({ mcp: { untrustedWrap: "delimiters" } });
    const engine = await inEngine(agent, LIST, {}, { untrustedWrap: "delimiters" });
    expect(engine).toEqual(await overMcp(agent, LIST, {}));
    expect(engine.text.match(/<untrusted-content>/g)).toHaveLength(1);
  });

  it("without the operation's permission: refused", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent({ scopes: ["mcp:connect", "mcp:read"] });
    const r = await same(agent, CREATE, { body: { title: "no" } });
    expect(r.refused).toBe(true);
    expect(r.text).toContain("KITSUDEN_E_FORBIDDEN");
    expect(created).toEqual([]);
  });

  it("outside allowedTools: refused", async () => {
    if (!dbAvailable) return;
    const r = await same(await newAgent({ allowedTools: [LIST] }), CREATE, {
      body: { title: "no" },
    });
    expect(r).toEqual({
      refused: true,
      text: `Tool '${CREATE}' is not in this agent's allowed tools.`,
    });
    expect(created).toEqual([]);
  });

  it("with an argument it does not know: refused, naming it", async () => {
    if (!dbAvailable) return;
    const r = await same(await newAgent(), LIST, { nope: 1 });
    expect(r.refused).toBe(true);
    expect(r.text).toContain("'nope'");
  });

  it("with the kon switched off: refused", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    // It had a row at startup and has none now: uninstalled.
    trackStartupKon(KON, true);
    try {
      const r = await same(agent, LIST, {});
      expect(r.refused).toBe(true);
      expect(r.text).toContain("404");
    } finally {
      trackStartupKon(KON, false);
    }
  });

  it("a sensitive one with approvals on: each leaves its proposal", async () => {
    if (!dbAvailable) return;
    const before = (await approvalsSnapshot()).config.enabled;
    await saveApprovalsConfig({ enabled: true }, "agent-engine-kon-tools");
    try {
      for (const call of [inEngine, overMcp]) {
        const agent = await newAgent();
        const r = await call(agent, SECRET, {});
        expect(r.text).toContain("KITSUDEN_E_APPROVAL_REQUIRED");
        expect(r.text).not.toContain("a thing somebody wrote");
        const proposals = await db
          .select({ tool: agentProposals.tool, status: agentProposals.status })
          .from(agentProposals)
          .where(eq(agentProposals.agentId, agent.id));
        expect(proposals).toEqual([{ tool: SECRET, status: "pending" }]);
      }
    } finally {
      await saveApprovalsConfig({ enabled: before }, "agent-engine-kon-tools");
    }
  });
});

describe("what a kon is told", () => {
  it("ctx.agents.supports says that a run's toolset reaches the kons' operations", () => {
    const agents = { run: async () => ({}) } as unknown as KonContext["agents"];
    const bound = (base: Partial<KonContext>) => bindKonContext(createTestKonContext(base), KON);
    expect(bound({ agents }).agents!.supports).toEqual({ konTools: true });
    expect(bound({}).agents).toBeUndefined();
  });
});

describe("a held call in a run nobody waits for", () => {
  it("is refused with the alternative, as an error, when the agent is set to deny", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    const before = (await approvalsSnapshot()).config.enabled;
    await saveApprovalsConfig({ enabled: true }, "agent-engine-kon-tools");
    try {
      await saveAgentUnattended(
        agent.id,
        { mode: "deny", alternative: "List the public things." },
        "agent-engine-kon-tools"
      );
      const r = await inEngine(agent, SECRET, {}, { unattended: true });
      expect(r.refused).toBe(true);
      expect(r.text).toContain("List the public things.");
    } finally {
      await saveApprovalsConfig({ enabled: before }, "agent-engine-kon-tools");
    }
  });
});

describe("which kon tools the model is offered", () => {
  it("none without a toolset: the core's tools, as before", async () => {
    if (!dbAvailable) return;
    for (const agent of [await newAgent(), await newAgent({ mcp: { toolset: "kon:qa-engine" } })]) {
      llm = startFakeLlm([{ text: "done" }]);
      await run(agent);
      expect(offered()).toEqual(await coreTools(agent));
      expect(offered().filter((n) => n.startsWith("qa-engine__") || n === NAMED)).toEqual([]);
      llm.stop();
    }
  });

  it("without a toolset, one asked for anyway is refused, even in allowedTools", async () => {
    if (!dbAvailable) return;
    for (const agent of [await newAgent(), await newAgent({ allowedTools: [CREATE] })]) {
      llm = startFakeLlm([
        { toolCalls: [{ name: CREATE, arguments: { body: { title: "no" } } }] },
        { text: "done" },
      ]);
      const result = await run(agent);
      expect(result.toolCalls![0]).toMatchObject({ name: CREATE, ok: false });
      expect(lastToolResult()).toContain("is not in this agent's allowed tools");
      expect(created).toEqual([]);
      llm.stop();
    }
  });

  it("the run's toolset: only its tools", async () => {
    if (!dbAvailable) return;
    llm = startFakeLlm([{ text: "done" }]);
    await run(await newAgent(), { toolset: "kon:qa-engine/reader" });
    expect(offered()).toEqual([LIST]);
  });

  it("the agent's toolset: the core's tools and its own", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent({ runSettings: { toolset: "kon:qa-engine/reader" } });
    llm = startFakeLlm([{ text: "done" }]);
    await run(agent);
    expect(offered()).toEqual([...(await coreTools(agent)), LIST]);
  });

  it("the run's cannot go outside the agent's", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent({ runSettings: { toolset: "kon:qa-engine/reader" } });
    llm = startFakeLlm([{ text: "done" }]);
    await run(agent, { toolset: "kon:qa-engine" });
    expect(offered()).toEqual([LIST]);
  });

  it("a whole kon: also the tool with a name of its own, and only what the scopes grant", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent({ scopes: ["mcp:connect", "qa-engine:read"] });
    llm = startFakeLlm([{ text: "done" }]);
    await run(agent, { toolset: "kon:qa-engine" });
    expect(offered().toSorted()).toEqual([BIG, LIST, SECRET, NAMED].toSorted());
  });

  it("a bad toolset given by the run fails it", async () => {
    if (!dbAvailable) return;
    llm = startFakeLlm([{ text: "done" }]);
    const agent = await newAgent();
    await expect(run(agent, { toolset: "kons" })).rejects.toThrow(/only kon:<id>/);
    expect(llm.requests).toHaveLength(0);
  });

  it.each(["kon:qa-engine/gone", "kon:qa-removed"])(
    "the agent's toolset %j no longer resolves: no kon tools, a warning, and the run goes on",
    async (toolset) => {
      if (!dbAvailable) return;
      const agent = await newAgent({ runSettings: { toolset } });
      const warn = spyOn(logger, "warn");
      try {
        llm = startFakeLlm([{ text: "done" }]);
        expect((await run(agent)).response).toBe("done");
        expect(offered()).toEqual(await coreTools(agent));
        expect(warn).toHaveBeenCalledWith(
          expect.objectContaining({ agentId: agent.id, toolset }),
          expect.stringContaining("no kon tools")
        );
        llm.stop();
        // Nor does the run's own toolset take its place.
        llm = startFakeLlm([{ text: "done" }]);
        await run(agent, { toolset: "kon:qa-engine" });
        expect(offered()).toEqual([]);
      } finally {
        warn.mockRestore();
      }
    }
  );
});

describe("a run that calls kon tools", () => {
  it("one it was not offered is refused every time, until its steps run out", async () => {
    if (!dbAvailable) return;
    llm = startFakeLlm([{ toolCalls: [{ name: CREATE, arguments: { body: { title: "no" } } }] }]);
    const result = await run(await newAgent(), { toolset: "kon:qa-engine/reader" });
    expect(llm.requests).toHaveLength(5);
    expect(result.toolCalls).toHaveLength(5);
    for (const call of result.toolCalls!) {
      expect(call.ok).toBe(false);
      expect(call.result).toContain("is not in this agent's allowed tools");
    }
    expect(created).toEqual([]);
    expect(result.response).toContain("limit of 5 steps");
  });

  it("a refusal by the kon reaches the model as an error", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    llm = startFakeLlm([
      {
        // Offered when the run started; the permission is taken away before the call.
        before: async () => {
          await db
            .update(agentIdentities)
            .set({ scopes: ["mcp:connect", "qa-engine:read"] })
            .where(eq(agentIdentities.id, agent.id));
        },
        toolCalls: [{ name: CREATE, arguments: { body: { title: "no" } } }],
      },
      { text: "done" },
    ]);
    const result = await run(agent, { toolset: "kon:qa-engine" });
    expect(offered()).toContain(CREATE);
    expect(result.toolCalls![0]!.ok).toBe(false);
    expect(lastToolResult()).toContain("KITSUDEN_E_FORBIDDEN");
    expect(created).toEqual([]);
  });

  it("a huge result is cut, with a notice; the trace keeps what the model got", async () => {
    if (!dbAvailable) return;
    llm = startFakeLlm([{ toolCalls: [{ name: BIG, arguments: {} }] }, { text: "done" }]);
    const result = await run(await newAgent(), { toolset: "kon:qa-engine" });
    const text = lastToolResult();
    const notice = text.slice(MAX_KON_RESULT_CHARS);
    expect(MAX_KON_RESULT_CHARS).toBe(100_000);
    expect(text.slice(0, MAX_KON_RESULT_CHARS)).not.toContain("cut");
    expect(notice).toContain("cut");
    expect(notice.length).toBeLessThan(300);
    const [step] = await db
      .select({ content: agentTraceSteps.content })
      .from(agentTraceSteps)
      .where(
        and(eq(agentTraceSteps.traceId, result.traceId), eq(agentTraceSteps.stepType, "tool_call"))
      );
    expect(step!.content).toBe(text);
  });

  it("a cut inside wrapped text closes the wrapper before the notice", async () => {
    if (!dbAvailable) return;
    const { text } = await inEngine(await newAgent(), BIG, {}, { untrustedWrap: "delimiters" });
    expect(text.match(/<untrusted-content>/g)).toHaveLength(1);
    expect(text.indexOf("</untrusted-content>")).toBeGreaterThan(99_000);
    expect(text.indexOf("</untrusted-content>")).toBeLessThan(text.lastIndexOf("cut"));
  });

  it("a write spends one write; its repetition with the same key spends none", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    const args = { body: { title: "once" }, idempotency_key: `engine-${generateTestId()}` };
    const limits = { writesPerDay: 10, budgetUnitsPerDay: 10 };
    const first = await inEngine(agent, CREATE, args, limits);
    expect(first.refused, first.text).toBe(false);
    expect(await agentUsage(agent.id)).toMatchObject({ writesToday: 1, unitsToday: 1 });
    expect(await inEngine(agent, CREATE, args, limits)).toEqual(first);
    expect(await agentUsage(agent.id)).toMatchObject({ writesToday: 1, unitsToday: 1 });
    expect(created).toEqual(["once"]);
    // A read spends a unit and no write.
    await inEngine(agent, LIST, {}, limits);
    expect(await agentUsage(agent.id)).toMatchObject({ writesToday: 1, unitsToday: 2 });
  });

  it("over quota, it does not run", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    const limits = { writesPerDay: 1 };
    await inEngine(agent, CREATE, { body: { title: "one" } }, limits);
    const second = await inEngine(agent, CREATE, { body: { title: "two" } }, limits);
    expect(second.refused).toBe(true);
    expect(created).toEqual(["one"]);
  });

  it("each call is audited with its argument names and its error code, never values", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    const secret = `do-not-store-${generateTestId()}`;
    await inEngine(agent, CREATE, { body: { title: secret } });
    await inEngine(agent, LIST, { arg: secret });
    await flushAgentAudit();
    const rows = await db
      .select()
      .from(agentAuditLogs)
      .where(and(eq(agentAuditLogs.agentId, agent.id), eq(agentAuditLogs.action, "tool_call")))
      .orderBy(agentAuditLogs.createdAt);
    expect(rows.map((r) => [r.resource, r.success, r.errorMessage, r.details])).toEqual([
      [CREATE, true, null, { args: ["body"] }],
      [LIST, false, "KITSUDEN_E_VALIDATION", { args: ["arg"] }],
    ]);
    expect(JSON.stringify(rows)).not.toContain(secret);
  });
});
