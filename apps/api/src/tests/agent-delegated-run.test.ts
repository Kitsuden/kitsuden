/**
 * A run on behalf of the person who asks: a real run of the engine against a fake
 * provider and the test Postgres. What it may use, when it stops being allowed to,
 * and what is left of it afterwards.
 */

import type { KonContext } from "@kitsuden/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { count, eq, inArray, sql } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";

import { definePolicy } from "../../../../packages/engine/src/authz";
import {
  operationsRouter,
  registerMountedOperations,
  type AnyOperation,
} from "../../../../packages/engine/src/operations";
import { runInRequestScope } from "../../../../packages/engine/src/request-scope";
import { db } from "../db";
import {
  agentAuditLogs,
  agentDecisions,
  agentIdentities,
  agentMemory,
  agentProposals,
  agentRunScores,
  agentShortTokens,
  agentTraces,
  agentTraceSteps,
  authUsers,
} from "../db/schema";
import { DECISION_TOOL } from "../lib/agent-decisions";
import { approvalsSnapshot, saveApprovalsConfig } from "../lib/approvals";
import { bindKonContext } from "../lib/kon-setup";
import { logger } from "../lib/logger";
import { createKonContext } from "../lib/module-loader";
import { endLiveRequest, markLiveRequest } from "../lib/requester";
import type { RunSettings } from "../lib/run-settings";
import { flushAgentAudit } from "../services/agent-audit";
import { createAgent } from "../services/agent-auth";
import { runAgent, type AgentEngineOptions, type AgentRunEvent } from "../services/agent-engine";

import {
  createPeople,
  createPerson,
  createRows,
  ctx,
  KON,
  MOUNT,
  ran,
  reads,
  removePeopleAndRows,
  rows,
  T,
  type People,
} from "./helpers/delegation-kon";
import { startFakeLlm, type FakeTurn } from "./helpers/fake-llm";
import { generateTestId, isDatabaseAvailable } from "./setup";

const LIST = `${T}list-rows`;
const MORE = `${T}more-rows`;
const TOOLSET = "kon:qa-delegation";
/** Opens the core's tools too: only the delegation keeps them out. */
const SCOPES = ["mcp:read", "mcp:write", "qa-delegation:read", "user:on-behalf"];

/** Texts of the person that must not be found afterwards where others can read. */
const ROW = "of-the-editor";
const ANSWER = "the-private-answer";
const CONTEXT = "the-private-context";
const HISTORY = "the-private-history";
const PRIVATE = [ROW, ANSWER, CONTEXT, HISTORY];

const operations: AnyOperation[] = [
  reads("list-rows", {}),
  reads("more-rows", { input: { query: z.object({ q: z.string().optional() }) } }),
  reads("not-marked", { delegable: false }),
  reads("only-admins", { permission: { scopes: ["qa-delegation:read"], roles: ["admin"] } }),
  reads("secret", { sensitive: true }),
  reads("fails", {
    handle: (_i, h) => h.c.json({ code: null, error: `no access to ${ROW}` }, 409),
  }),
  reads("breaks", {
    handle: () =>
      new Response(
        new ReadableStream({
          pull(c) {
            c.error(new Error(`while reading ${ROW}`));
          },
        })
      ),
  }),
  reads("throws", {
    handle: () => {
      throw new Error(`while reading ${ROW}`);
    },
  }),
  // The query's parameters travel in the error.
  reads("bad-query", { handle: () => rows(sql`SELECT ${ROW}::int`) }),
  reads("throws-answer", {
    handle: () => {
      throw new HTTPException(409, { message: "not now" });
    },
  }),
  reads("flows", {
    output: { flow: true, schema: z.object({ id: z.string() }) },
    async *handle() {
      yield { id: "first" };
      throw new Error(`while reading ${ROW}`);
    },
  }),
  reads("flows-wrong", {
    output: { flow: true, schema: z.object({ id: z.literal("first") }) },
    async *handle() {
      yield { id: ROW } as never;
    },
  }),
  reads("swallows", {
    route: "/swallows/:id",
    input: { params: z.object({ id: z.string() }) },
    handle: async () => {
      await rows(sql`SELECT ${ROW}::int`).catch(() => {});
      return { swallowed: true };
    },
  }),
  // Asked of the person without a row: whether to offer it cannot be told.
  reads("rule-breaks", {
    permission: {
      scopes: ["qa-delegation:read"],
      policy: { resource: "qa-delegated-rule", action: "read" },
    },
  }),
  // Postgres takes no NUL: asking who wrote the row fails, with the id in the parameters.
  reads("bad-author", { handle: () => [{ id: "1", authorId: `${ROW}\0` }] }),
  reads("looks-held", {
    handle: () => ({
      code: "KITSUDEN_E_APPROVAL_REQUIRED",
      proposal: { id: "00000000-0000-4000-8000-000000000000" },
    }),
  }),
];
definePolicy("qa-delegated-rule", {
  read: () => {
    throw new RangeError(`no row like ${ROW}`);
  },
});
const router = operationsRouter(KON, operations, ctx);

let dbAvailable = false;
let people = {} as People;
let llm: ReturnType<typeof startFakeLlm> | undefined;
const agents: string[] = [];
const extraPeople: string[] = [];

async function newAgent(
  scopes = SCOPES,
  over: { runSettings?: RunSettings; scoreSampleRate?: number } = {}
): Promise<string> {
  const { agent } = await createAgent({
    name: `delegated-${generateTestId()}`,
    scopes,
    rateLimit: 100_000,
  });
  agents.push(agent.id);
  if (Object.keys(over).length) {
    await db.update(agentIdentities).set(over).where(eq(agentIdentities.id, agent.id));
  }
  return agent.id;
}

/** Runs the agent for the person, with the model answering `turns`. */
function run(
  agentId: string,
  person: { userId: string } | null,
  turns: FakeTurn[],
  options: Partial<AgentEngineOptions> = {}
) {
  llm?.stop();
  llm = startFakeLlm(turns);
  return runAgent({
    agentId,
    message: `question ${generateTestId()}`,
    toolset: TOOLSET,
    ...(person ? { onBehalfOf: { userId: person.userId } } : {}),
    ...options,
  });
}

const call = (name: string, args: Record<string, unknown> | string = {}): FakeTurn => ({
  toolCalls: [{ name, arguments: args }],
});
const DONE: FakeTurn = { text: ANSWER };

const offered = (): string[] =>
  (llm!.requests[0].tools ?? []).map((t: { function: { name: string } }) => t.function.name);
/** Everything the model was sent, as text. */
const sent = () => JSON.stringify(llm!.requests);
const lastToolResult = (): string =>
  llm!.requests.at(-1).messages.findLast((m: { role: string }) => m.role === "tool").content;

const rowsOf = async (
  table: typeof agentTraces | typeof agentMemory | typeof agentProposals,
  id: string
) =>
  (
    await db
      .select({ n: count() })
      .from(table as typeof agentTraces)
      .where(eq((table as typeof agentTraces).agentId, id))
  )[0]!.n;

async function audited(agentId: string) {
  await flushAgentAudit();
  return db
    .select()
    .from(agentAuditLogs)
    .where(eq(agentAuditLogs.agentId, agentId))
    .orderBy(agentAuditLogs.seq);
}

/** What reaches the process log at `warn` or above, by the logger or the console, until `stop()`. */
function listen() {
  const spies = [
    spyOn(console, "error"),
    spyOn(console, "warn"),
    spyOn(logger, "error"),
    spyOn(logger, "warn"),
  ];
  let calls: unknown[][] = [];
  let printed: unknown[][] = [];
  return {
    /** What `console.error` was given. */
    printed: () => printed,
    /** The lines, each with all its arguments. */
    lines: () => calls.map((c) => Bun.inspect(c, { depth: 10 })),
    text: () => Bun.inspect(calls, { depth: 10 }),
    stop() {
      printed = [...spies[0]!.mock.calls] as unknown[][];
      calls = spies.flatMap((spy) => spy.mock.calls as unknown[][]);
      for (const spy of spies) spy.mockRestore();
    },
  };
}

const withoutPrivate = (stored: unknown) => {
  const text = JSON.stringify(stored);
  for (const mark of PRIVATE) expect(text).not.toContain(mark);
};

beforeAll(async () => {
  dbAvailable = await isDatabaseAvailable();
  if (!dbAvailable) return;
  people = await createPeople();
  await createRows(people);
  registerMountedOperations(KON, MOUNT, operations, router);
}, 60_000);

beforeEach(() => {
  ran.length = 0;
});

afterEach(() => {
  llm?.stop();
  llm = undefined;
});

afterAll(async () => {
  registerMountedOperations(KON, MOUNT, [], router);
  if (!dbAvailable) return;
  await removePeopleAndRows(people);
  if (extraPeople.length) await db.delete(authUsers).where(inArray(authUsers.id, extraPeople));
  if (agents.length) await db.delete(agentIdentities).where(inArray(agentIdentities.id, agents));
});

describe("who may be acted for, and by whom", () => {
  it("without user:on-behalf the run is refused before the model is asked", async () => {
    if (!dbAvailable) return;
    for (const scopes of [
      ["qa-delegation:read"],
      ["admin"],
      ["user:*", "qa-delegation:read"],
      [...SCOPES, "!user:*"],
    ]) {
      const agent = await newAgent(scopes);
      await expect(run(agent, people.admin, [DONE])).rejects.toThrow(
        "This agent may not act on behalf of people (it needs the scope user:on-behalf)."
      );
      expect(llm!.requests).toHaveLength(0);
      expect(await rowsOf(agentTraces, agent)).toBe(0);
    }
  });

  it("nor for somebody who is not an administrator or an editor, or is not there", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    const reader = await createPerson("editor");
    extraPeople.push(reader.userId);
    await db.update(authUsers).set({ role: "user" }).where(eq(authUsers.id, reader.userId));
    await expect(run(agent, reader, [DONE])).rejects.toThrow(/not an administrator or an editor/);
    expect(llm!.requests).toHaveLength(0);
    await expect(run(agent, { userId: "nobody" }, [DONE])).rejects.toThrow(/no longer exists/);
    expect(llm!.requests).toHaveLength(0);
  });

  it("nor to continue after an approval", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    await expect(run(agent, people.editor, [DONE], { resume: {} })).rejects.toThrow(/resume/);
    expect(llm!.requests).toHaveLength(0);
  });
});

describe("what it can use", () => {
  it("only the kon's delegable operations, on the person's rows", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    const result = await run(agent, people.editor, [call(LIST), DONE]);
    expect(result.response).toBe(ANSWER);
    expect(offered().sort()).toEqual(
      operations
        .map((o) => o.id)
        .filter((id) => !["not-marked", "only-admins", "rule-breaks"].includes(id))
        .map((id) => T + id)
        .sort()
    );
    expect(lastToolResult()).toContain(ROW);
    expect(lastToolResult()).not.toContain("of-the-other");
  });

  it("the agent as itself keeps its other tools", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent(SCOPES, { runSettings: { toolset: TOOLSET } });
    await run(agent, null, [DONE], { toolset: undefined });
    expect(offered()).toContain(DECISION_TOOL);
    expect(offered()).toContain(`${T}not-marked`);
    // For the person, the agent's own toolset is enough, and the others go.
    await run(agent, people.editor, [DONE], { toolset: undefined });
    expect(offered().every((name) => name.startsWith(T))).toBe(true);
    expect(offered()).not.toContain(`${T}not-marked`);
  });

  it("without a toolset, no tools: it answers", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    const result = await run(agent, people.editor, [DONE], { toolset: undefined });
    expect(result.response).toBe(ANSWER);
    expect(offered()).toEqual([]);
  });

  it("a tool it was not offered is refused each time the model asks", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    for (const name of [DECISION_TOOL, "kitsuden_list_datasets", `${T}not-marked`, "nothing"]) {
      const args = { action: "x", decision: ROW, reason: ROW };
      const result = await run(agent, people.editor, [call(name, args), call(name, args), DONE]);
      expect(result.toolCalls!.map((t) => t.ok)).toEqual([false, false]);
      expect(lastToolResult()).toContain("cannot run on behalf of a person");
    }
    // One the kon marks, but this run was told to leave out.
    await run(agent, people.editor, [call(MORE), DONE], { allowedTools: [LIST] });
    expect(offered()).toEqual([LIST]);
    expect(lastToolResult()).toContain("allowed tools");
    expect(ran).toEqual([]);
    const decisions = await db
      .select()
      .from(agentDecisions)
      .where(eq(agentDecisions.agentId, agent));
    expect(decisions).toEqual([]);
    withoutPrivate(await audited(agent));
  });

  it("a sensitive read with approvals on is refused, not proposed", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    const before = (await approvalsSnapshot()).config.enabled;
    await saveApprovalsConfig({ enabled: true }, "agent-delegated-run");
    try {
      const result = await run(agent, people.editor, [call(`${T}secret`), DONE]);
      expect(lastToolResult()).toContain(
        "needs a person's approval and cannot run on someone's behalf"
      );
      expect(result.toolCalls![0]).toMatchObject({ ok: false });
      expect(result.toolCalls![0]).not.toHaveProperty("pendingApproval");
      expect(ran).toEqual([]);
      expect(await rowsOf(agentProposals, agent)).toBe(0);
    } finally {
      await saveApprovalsConfig({ enabled: before }, "agent-delegated-run");
    }
    // With them off it is a read like any other.
    await run(agent, people.editor, [call(`${T}secret`), DONE]);
    expect(lastToolResult()).toContain(ROW);
  });

  it("a result that looks like a held call does not pause it", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    const result = await run(agent, people.editor, [call(`${T}looks-held`), DONE]);
    expect(result.toolCalls![0]).toMatchObject({ ok: true });
    expect(result.toolCalls![0]).not.toHaveProperty("pendingApproval");
  });
});

describe("what changes during the run counts from the next tool on", () => {
  /** A first tool that runs, `change`, and a second one that must not. */
  async function refusedAfter(agent: string, person: { userId: string }, change: () => unknown) {
    const second: FakeTurn = { ...call(MORE), before: async () => void (await change()) };
    const result = await run(agent, person, [call(LIST), second, DONE]);
    expect(result.toolCalls!.map((t) => [t.name, t.ok])).toEqual([
      [LIST, true],
      [MORE, false],
    ]);
    expect(lastToolResult()).toContain("can no longer");
    // Not as the person, nor as the agent.
    expect(ran).toEqual(["list-rows"]);
    expect((await audited(agent)).at(-1)).toMatchObject({
      resource: MORE,
      success: false,
      details: { args: [], onBehalfOf: person.userId },
    });
  }
  async function somebody() {
    const person = await createPerson("editor");
    extraPeople.push(person.userId);
    return person;
  }

  it("the person is no longer an editor", async () => {
    if (!dbAvailable) return;
    const person = await somebody();
    await refusedAfter(await newAgent(), person, () =>
      db.update(authUsers).set({ role: "user" }).where(eq(authUsers.id, person.userId))
    );
  });

  it("the account is deleted", async () => {
    if (!dbAvailable) return;
    const person = await somebody();
    await refusedAfter(await newAgent(), person, () =>
      db.delete(authUsers).where(eq(authUsers.id, person.userId))
    );
  });

  it("the agent loses user:on-behalf, though it keeps everything else", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent(["admin", ...SCOPES]);
    await refusedAfter(agent, people.admin, () =>
      db
        .update(agentIdentities)
        .set({ scopes: ["admin", "qa-delegation:read"] })
        .where(eq(agentIdentities.id, agent))
    );
  });

  it("the administrator becomes an editor: what only administrators do is refused", async () => {
    if (!dbAvailable) return;
    const person = await createPerson("admin");
    extraPeople.push(person.userId);
    const agent = await newAgent();
    const demoted: FakeTurn = {
      ...call(`${T}only-admins`),
      before: async () => {
        await db.update(authUsers).set({ role: "editor" }).where(eq(authUsers.id, person.userId));
      },
    };
    const result = await run(agent, person, [call(`${T}only-admins`), demoted, DONE]);
    expect(result.toolCalls!.map((t) => t.ok)).toEqual([true, false]);
    expect(ran).toEqual(["only-admins"]);
  });
});

describe("a kon that asked for the person during their request", () => {
  /** The real `ctx` of a kon, and the handle it took in a request of `userId`. */
  function konWithHandle(userId: string) {
    const kon: KonContext = bindKonContext(createKonContext(), KON);
    const asRequester = runInRequestScope({}, () => {
      markLiveRequest(userId);
      try {
        return kon.agents!.requester!();
      } finally {
        endLiveRequest();
      }
    });
    return { kon, asRequester };
  }

  it("runs the agent as them later, outside the request", async () => {
    if (!dbAvailable) return;
    const agentId = await newAgent();
    const { kon, asRequester } = konWithHandle(people.editor.userId);
    llm = startFakeLlm([call(LIST), DONE]);
    const result = await kon.db.background!(() =>
      kon.agents!.run({ agentId, message: "mine?", toolset: TOOLSET, asRequester })
    );
    expect(result).toMatchObject({ response: ANSWER, toolCalls: [{ name: LIST, ok: true }] });
    expect(lastToolResult()).toContain(ROW);
    expect(lastToolResult()).not.toContain("of-the-other");
  });

  it("without the handle, or with a person it names, it is the agent", async () => {
    if (!dbAvailable) return;
    const agentId = await newAgent();
    const { kon } = konWithHandle(people.editor.userId);
    llm = startFakeLlm([call(LIST), DONE]);
    const named = { onBehalfOf: { userId: people.admin.userId } };
    await kon.agents!.run({ agentId, message: "mine?", toolset: TOOLSET, ...named });
    // With this scope the agent itself sees no row; the administrator would see both.
    expect(lastToolResult()).not.toContain("of-the");
  });
});

describe("what is left of it", () => {
  const asked = (over: Partial<AgentEngineOptions> = {}): Partial<AgentEngineOptions> => ({
    context: CONTEXT,
    history: [{ role: "assistant", content: HISTORY }],
    ...over,
  });

  it("the trace keeps the question, the tools and for whom, and none of the content", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    const message = `what is mine ${generateTestId()}`;
    const sessionId = generateTestId();
    const turns = [
      call(LIST, { q: ROW, [ROW]: 1 }),
      call(MORE, { q: ROW }),
      call(`${T}fails`),
      DONE,
    ];
    const result = await run(agent, people.editor, turns, asked({ message, sessionId }));
    // The model did get all of it.
    for (const mark of [ROW, CONTEXT, HISTORY]) expect(sent()).toContain(mark);

    const [trace] = await db.select().from(agentTraces).where(eq(agentTraces.id, result.traceId));
    const steps = await db
      .select()
      .from(agentTraceSteps)
      .where(eq(agentTraceSteps.traceId, result.traceId))
      .orderBy(agentTraceSteps.stepOrder);
    withoutPrivate([trace, steps]);
    expect(trace).toMatchObject({
      sessionId,
      status: "success",
      input: { message, sessionId },
      output: { response: `[not stored: ${ANSWER.length} characters]`, cached: false },
      metadata: { onBehalfOf: people.editor.userId },
    });
    expect(steps[0]).toMatchObject({ stepType: "user_input", content: message });
    const tools = steps.filter((s) => s.stepType === "tool_call");
    expect(tools.map((s) => [s.toolName, s.toolInput, s.metadata])).toEqual([
      // Neither is one of its arguments, whatever they look like.
      [LIST, { argumentNames: ["[2 not declared]"] }, { ok: false }],
      [MORE, { argumentNames: ["q"] }, { ok: true }],
      [`${T}fails`, { argumentNames: [] }, { ok: false }],
    ]);
    for (const step of tools) expect(step.content).toMatch(/^\[not stored: \d+ characters\]$/);
    const calls = (await audited(agent)).filter((r) => r.action === "tool_call");
    expect(calls.map((r) => (r.details as { args: string[] }).args)).toEqual([
      ["[2 not declared]"],
      ["q"],
      [],
    ]);
    withoutPrivate(calls);
  });

  it("a run as the agent keeps its trace as before", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    const result = await run(agent, null, [call(LIST, {}), DONE], asked());
    const [trace] = await db.select().from(agentTraces).where(eq(agentTraces.id, result.traceId));
    expect(trace).toMatchObject({
      input: { history: [{ role: "assistant", content: HISTORY }] },
      output: { response: ANSWER },
      metadata: {},
    });
    const steps = await db
      .select()
      .from(agentTraceSteps)
      .where(eq(agentTraceSteps.traceId, result.traceId))
      .orderBy(agentTraceSteps.stepOrder);
    expect(steps[0]!.content).toContain(CONTEXT);
    expect(steps.find((s) => s.stepType === "tool_call")).toMatchObject({
      toolInput: {},
      metadata: {},
    });
  });

  it("conversations do not mix: neither run is sent what the other's trace holds", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    const sessionId = generateTestId();
    await run(agent, null, [{ text: "answer-of-the-agent" }], {
      sessionId,
      message: "question-to-the-agent",
    });
    await run(agent, people.editor, [DONE], { sessionId, message: "question-of-the-editor" });
    expect(sent()).not.toContain("-the-agent");
    // Nor another delegated one, the same person's: the kon keeps the conversation.
    await run(agent, people.editor, [DONE], { sessionId, message: "next" });
    expect(sent()).not.toContain("question-of-the-editor");
    await run(agent, people.editor, [DONE], asked({ sessionId, message: "next" }));
    expect(sent()).toContain(HISTORY);
    await run(agent, null, [{ text: "ok" }], { sessionId, message: "again" });
    expect(sent()).toContain("answer-of-the-agent");
    expect(sent()).not.toContain("question-of-the-editor");
    expect(sent()).not.toContain("not stored");
  });

  it("a trace to continue is not reused: the run keeps its own, marked with the person", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    const sessionId = generateTestId();
    const traceOf = async (id: string) =>
      (await db.select().from(agentTraces).where(eq(agentTraces.id, id)))[0]!;
    const own = await run(agent, null, [{ text: "ok" }], { sessionId, message: "first" });
    const before = await traceOf(own.traceId);

    const question = "question-of-the-editor";
    const delegated = await run(agent, people.editor, [DONE], {
      sessionId,
      message: question,
      traceId: own.traceId,
    });
    expect(delegated.traceId).not.toBe(own.traceId);
    const marked = { metadata: { onBehalfOf: people.editor.userId } };
    expect(await traceOf(delegated.traceId)).toMatchObject(marked);
    expect(await traceOf(own.traceId)).toEqual(before);

    // Nor does a run as the agent that is given the person's trace take the mark away.
    await run(agent, null, [{ text: "ok" }], { sessionId, traceId: delegated.traceId });
    expect(await traceOf(delegated.traceId)).toMatchObject(marked);
    expect(sent()).not.toContain(question);
    await run(agent, null, [{ text: "ok" }], { sessionId, message: "again" });
    expect(sent()).not.toContain(question);
  });

  it("no memory, no cached answer and no score, whatever the caller asked", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent(SCOPES, { scoreSampleRate: 1 });
    await db.insert(agentMemory).values({
      agentId: agent,
      memoryType: "long_term",
      content: "memory-of-the-agent",
    } as never);
    const on = { enableMemory: true, enableBrainSearch: true, toolset: undefined };
    const scores = async () =>
      (await db.select().from(agentRunScores).where(eq(agentRunScores.agentId, agent))).length;

    const message = `the same words ${generateTestId()}`;
    for (let i = 0; i < 2; i++) {
      const result = await run(agent, people.editor, [DONE], { ...on, message });
      expect(result.cached).toBe(false);
      expect(llm!.requests).toHaveLength(1);
      expect(sent()).not.toContain("memory-of-the-agent");
    }
    expect(await rowsOf(agentMemory, agent)).toBe(1);
    expect(await scores()).toBe(0);
    // As the agent, all three work.
    await run(agent, null, [{ text: "ok" }], { ...on, message });
    expect(llm!.requests).toHaveLength(1);
    expect(sent()).toContain("memory-of-the-agent");
    expect(await rowsOf(agentMemory, agent)).toBe(2);
    expect(await scores()).toBeGreaterThan(0);
  });

  it("each tool call is audited as the agent's, with the person and no content", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    const warn = spyOn(logger, "warn");
    try {
      const turns = [call(LIST), call(`${T}fails`), call(`${T}breaks`), DONE];
      await run(agent, people.editor, turns, asked());
      const lines = Bun.inspect(warn.mock.calls, { depth: 10 });
      for (const mark of PRIVATE) expect(lines).not.toContain(mark);
    } finally {
      warn.mockRestore();
    }
    const calls = (await audited(agent)).filter((r) => r.action === "tool_call");
    expect(calls.map((r) => [r.agentId, r.resource, r.success, r.details])).toEqual(
      [
        [LIST, true],
        [`${T}fails`, false],
        [`${T}breaks`, false],
      ].map(([tool, ok]) => [agent, tool, ok, { args: [], onBehalfOf: people.editor.userId }])
    );
    withoutPrivate(calls);
  });

  it("a failed run's error does not repeat what the provider said", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    const refusal: FakeTurn = { error: `cannot process: ${ROW}` };
    const failure = await run(agent, people.editor, [call(LIST), refusal]).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(Error);
    expect(Bun.inspect(failure, { depth: 10 })).not.toContain(ROW);
    expect((failure as Error).message).toContain("HTTP 400");
    expect((failure as Error).message).toContain("bad_prompt");
    // As the agent, it is the provider's own.
    await expect(run(agent, null, [refusal])).rejects.toThrow(ROW);
  });

  it("with someone listening, the provider streams: the same run, and the same reduced error", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    const events: AgentRunEvent[] = [];
    const onEvent = (event: AgentRunEvent) => void events.push(event);
    const result = await run(agent, people.editor, [call(LIST), DONE], { onEvent });
    expect(llm!.requests.map((r) => r.stream)).toEqual([true, true]);
    expect(result).toMatchObject({ response: ANSWER, toolCalls: [{ name: LIST, ok: true }] });
    // Whoever listens is the kon that asked for the person: it gets the text and the rows.
    const deltas = events.flatMap((e) => (e.type === "text-delta" ? [e.delta] : []));
    expect(deltas).toEqual([...ANSWER]);
    expect(events.find((e) => e.type === "tool-result")).toMatchObject({ name: LIST, ok: true });
    expect(JSON.stringify(events)).toContain(ROW);
    expect(JSON.stringify(events)).not.toContain("of-the-other");
    const stored = [
      await db.select().from(agentTraces).where(eq(agentTraces.id, result.traceId)),
      await db.select().from(agentTraceSteps).where(eq(agentTraceSteps.traceId, result.traceId)),
    ];
    withoutPrivate(stored);

    const refusal: FakeTurn = { error: `cannot process: ${ROW}` };
    const failure = await run(agent, people.editor, [call(LIST), refusal], { onEvent }).catch(
      (e: unknown) => e
    );
    expect(llm!.requests.at(-1).stream).toBe(true);
    expect(failure).toBeInstanceOf(Error);
    expect(Bun.inspect(failure, { depth: 10 })).not.toContain(ROW);
    expect((failure as Error).message).toContain("HTTP 400");
    await expect(run(agent, null, [refusal], { onEvent })).rejects.toThrow(ROW);
  });

  it("arguments that are not JSON: the model is told, nothing runs and nothing is written down", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    // What the parser stops at is quoted in its error.
    const word = "ofTheEditor";
    const broken = `{"q": ${word}}`;
    const heard = listen();
    let result;
    try {
      const turns = [call(MORE, broken), call(word, broken), DONE];
      result = await run(agent, people.editor, turns);
    } finally {
      heard.stop();
    }
    expect(result.response).toBe(ANSWER);
    expect(result.toolCalls!.map((t) => t.ok)).toEqual([false, false]);
    expect(lastToolResult()).toContain("Error parsing arguments");
    expect(ran).toEqual([]);
    expect(heard.text()).toContain("Agent tool arguments parse failed");
    expect(heard.text()).toContain(MORE);
    expect(heard.text()).toContain("[not an offered tool]");
    const steps = await db
      .select()
      .from(agentTraceSteps)
      .where(eq(agentTraceSteps.traceId, result.traceId));
    for (const text of [heard.text(), JSON.stringify([steps, await audited(agent)])]) {
      expect(text).not.toContain(word);
    }
  });

  it("a call refused with the run's credential is audited with the person", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    const revoked: FakeTurn = {
      ...call(ROW, { [ROW]: ROW }),
      before: async () => {
        await db
          .update(agentShortTokens)
          .set({ revokedAt: new Date() })
          .where(eq(agentShortTokens.agentId, agent));
      },
    };
    const result = await run(agent, people.editor, [revoked, call(LIST), DONE]);
    expect(result.toolCalls!.map((t) => t.ok)).toEqual([false, false]);
    expect(lastToolResult()).toContain("can no longer call tools");
    expect(ran).toEqual([]);
    const refused = (await audited(agent)).filter((r) => r.action === "run_credential_refused");
    expect(refused.map((r) => [r.resourceId, r.success, r.details])).toEqual(
      ["[not an offered tool]", LIST].map((tool) => [
        tool,
        false,
        {
          reason: "run credential revoked",
          traceId: result.traceId,
          onBehalfOf: people.editor.userId,
        },
      ])
    );
    withoutPrivate(refused);
  });

  it("the quota spent is the agent's", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    await db
      .update(agentIdentities)
      .set({ budgetUnitsPerDay: 1 })
      .where(eq(agentIdentities.id, agent));
    const result = await run(agent, people.editor, [call(LIST), call(MORE), DONE]);
    expect(result.toolCalls!.map((t) => t.ok)).toEqual([true, false]);
  });
});

describe("an operation that fails: what the process log says", () => {
  /** Runs `op` once for `person` (or as the agent): what the model was told, and what was logged. */
  async function failing(op: string, person: { userId: string } | null, args = {}) {
    const agent = await newAgent();
    const heard = listen();
    try {
      await run(agent, person, [call(T + op, args), DONE]);
    } finally {
      heard.stop();
    }
    // The ids of the request are its own.
    const told = lastToolResult().replace(/[0-9a-f]{32}|[0-9a-f-]{36}/g, "<id>");
    return { told, heard };
  }

  const cases = [
    { op: "throws", kind: ["Error"] },
    { op: "bad-query", kind: ["DrizzleQueryError", "22P02"] },
    { op: "flows", kind: ["Error"] },
    { op: "flows-wrong", kind: ["FlowEventError"], own: "does not match the schema" },
    { op: "swallows", kind: ["22P02"], args: { id: ROW } },
  ];

  for (const { op, kind, args, own: logged = ROW } of cases) {
    it(`${op}: for a person, which operation and what kind of error, and no content`, async () => {
      if (!dbAvailable) return;
      const { told, heard } = await failing(op, people.editor, args);
      withoutPrivate(heard.text());
      const line = heard.lines().find((l) => l.includes(`operation: "${op}"`));
      expect(line).toBeDefined();
      expect(line).toContain(`kon: "${KON}"`);
      expect(line).toMatch(/requestId: "[^"]+"/);
      for (const k of kind) expect(line).toContain(`"${k}"`);

      // As the agent, the log is the one there was, and the model is told the same.
      const own = await failing(op, null, args);
      expect(own.told).toBe(told);
      expect(own.heard.text()).toContain(logged);
      expect(own.heard.text()).not.toContain(`operation: "${op}"`);
    });
  }

  it("what is computed around the operation follows the same rule", async () => {
    if (!dbAvailable) return;
    const { heard } = await failing("bad-author", people.editor);
    withoutPrivate(heard.text());
    const line = (text: string) => heard.lines().find((l) => l.includes(text));
    expect(line("could not compute provenance")).toContain('error: "DrizzleQueryError"');
    expect(line("failed without a resource")).toContain('error: "RangeError"');
    expect(line("failed without a resource")).toContain(`${T}rule-breaks`);
    expect((await failing("bad-author", null)).heard.text()).toContain(ROW);
  });

  it("a normal call logs what it always did, by the same channel", async () => {
    if (!dbAvailable) return;
    const thrown = (await failing("throws", null)).heard;
    // The error itself, to the console, as Hono's own handler does.
    expect(thrown.printed().map((args) => (args[0] as Error).message)).toEqual([
      `while reading ${ROW}`,
    ]);
    const flow = (await failing("flows", null)).heard;
    expect(flow.text()).toContain(`[stream] ${KON}/flows: while reading ${ROW}`);
    const swallowed = (await failing("swallows", null, { id: ROW })).heard;
    expect(swallowed.text()).toContain(`path: "${MOUNT}/swallows/${ROW}"`);
    expect(swallowed.text()).toContain("sqlError: ");
  });

  it("an error with its own answer is that answer, and is not logged as a failure", async () => {
    if (!dbAvailable) return;
    for (const person of [people.editor, null]) {
      const { told, heard } = await failing("throws-answer", person);
      expect(told).toContain("not now");
      expect(told).toContain("409");
      expect(heard.text()).not.toContain("HTTPException");
      expect(heard.text()).not.toContain('operation: "throws-answer"');
    }
  });
});
