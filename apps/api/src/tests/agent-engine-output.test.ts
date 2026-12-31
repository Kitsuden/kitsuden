/**
 * A run that returns validated data (`output`): `runAgent` for real, against a fake
 * provider and the test Postgres. What it costs, what stops it, what the kon gets,
 * and what is left of it when it was for a person.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";

import {
  operationsRouter,
  registerMountedOperations,
} from "../../../../packages/engine/src/operations";
import { runInRequestScope } from "../../../../packages/engine/src/request-scope";
import { db } from "../db";
import {
  agentAuditLogs,
  agentIdentities,
  agentMemory,
  agentTraces,
  agentTraceSteps,
} from "../db/schema";
import { bindKonContext } from "../lib/kon-setup";
import { logger } from "../lib/logger";
import { createKonContext } from "../lib/module-loader";
import { endLiveRequest, markLiveRequest } from "../lib/requester";
import type { RunSettings } from "../lib/run-settings";
import { flushAgentAudit } from "../services/agent-audit";
import { createAgent } from "../services/agent-auth";
import {
  runAgent,
  type AgentEngineOptions,
  type AgentEngineResult,
  type AgentRunEvent,
} from "../services/agent-engine";

import {
  createPeople,
  createRows,
  ctx,
  KON,
  MOUNT,
  reads,
  removePeopleAndRows,
  T,
  type People,
} from "./helpers/delegation-kon";
import { startFakeLlm, type FakeTurn } from "./helpers/fake-llm";
import { generateTestId, isDatabaseAvailable } from "./setup";

const output = { name: "status", schema: z.object({ ok: z.boolean(), note: z.string() }) };
const DATA = { ok: true, note: "all good" };
const TOOL: FakeTurn = {
  toolCalls: [{ name: "kitsuden_system_status", arguments: {} }],
  usage: { in: 10, out: 1 },
};
const TEXT: FakeTurn = { text: "It all works.", usage: { in: 200, out: 20 } };
const SHAPED: FakeTurn = { text: JSON.stringify(DATA), usage: { in: 3000, out: 300 } };
const WRONG: FakeTurn = { text: '{"ok":"yes"}', usage: { in: 3000, out: 300 } };

const operations = [reads("list-rows", {})];
const router = operationsRouter(KON, operations, ctx);

let dbAvailable = false;
let people = {} as People;
let llm: ReturnType<typeof startFakeLlm> | undefined;
const agents: string[] = [];

async function newAgent(
  over: { runSettings?: RunSettings; processors?: object[] } = {},
  scopes = ["mcp:connect", "mcp:read"]
) {
  const { agent } = await createAgent({ name: `output-${generateTestId()}`, scopes });
  agents.push(agent.id);
  if (Object.keys(over).length) {
    await db
      .update(agentIdentities)
      .set(over as never)
      .where(eq(agentIdentities.id, agent.id));
  }
  return agent.id;
}

function run(agentId: string, turns: FakeTurn[], options: Partial<AgentEngineOptions> = {}) {
  llm?.stop();
  llm = startFakeLlm(turns);
  return runAgent({
    agentId,
    message: `question ${generateTestId()}`,
    enableMemory: false,
    enableBrainSearch: false,
    output,
    ...options,
  });
}

async function stored(traceId: string) {
  const [trace] = await db.select().from(agentTraces).where(eq(agentTraces.id, traceId));
  const steps = await db
    .select()
    .from(agentTraceSteps)
    .where(eq(agentTraceSteps.traceId, traceId))
    .orderBy(agentTraceSteps.stepOrder);
  return { trace: trace!, steps };
}

beforeAll(async () => {
  dbAvailable = await isDatabaseAvailable();
  if (!dbAvailable) return;
  people = await createPeople();
  await createRows(people);
  registerMountedOperations(KON, MOUNT, operations, router);
}, 60_000);

afterEach(() => {
  llm?.stop();
  llm = undefined;
});

afterAll(async () => {
  registerMountedOperations(KON, MOUNT, [], router);
  if (!dbAvailable) return;
  await removePeopleAndRows(people);
  if (agents.length) await db.delete(agentIdentities).where(inArray(agentIdentities.id, agents));
});

describe("a run with an output", () => {
  it("uses its tools, answers, and gives that answer its shape; every call counts", async () => {
    if (!dbAvailable) return;
    const result = await run(await newAgent(), [TOOL, TEXT, WRONG, SHAPED]);
    expect(result.data).toEqual(DATA);
    expect(result).not.toHaveProperty("outputError");
    expect(result.response).toBe(JSON.stringify(DATA));
    expect(result.toolCalls!.map((t) => [t.name, t.ok])).toEqual([
      ["kitsuden_system_status", true],
    ]);
    expect(result).toMatchObject({ tokensIn: 6210, tokensOut: 621 });

    const [first, answer, shape, retry] = llm!.requests;
    expect(llm!.requests).toHaveLength(4);
    // All of the loop's last request, with the tool's result; the answer to it; and the petition.
    expect(answer.messages.at(-1).role).toBe("tool");
    expect(shape.messages.slice(0, -2)).toEqual(answer.messages);
    expect(shape.messages.at(-2)).toMatchObject({ role: "assistant", content: TEXT.text });
    expect(shape.messages.at(-1).role).toBe("user");
    expect(shape.response_format).toMatchObject({
      type: "json_schema",
      json_schema: { name: "status", schema: { type: "object", required: ["ok", "note"] } },
    });
    expect(shape.tools).toEqual(first.tools);
    expect(shape.tool_choice).toBe("none");
    expect(retry.messages.at(-1).content).toContain("- ok:");
    // The tool loop itself does not change.
    for (const request of [first, answer]) {
      expect(request).not.toHaveProperty("response_format");
      expect(request).not.toHaveProperty("tool_choice");
    }

    const { trace } = await stored(result.traceId);
    expect(trace).toMatchObject({ tokensIn: 6210, tokensOut: 621 });
    expect(trace.output).toMatchObject({ response: JSON.stringify(DATA) });
  });

  it("an empty answer is not put in the conversation", async () => {
    if (!dbAvailable) return;
    const result = await run(await newAgent(), [TOOL, { text: "" }, SHAPED]);
    expect(result.data).toEqual(DATA);
    const [, answer, shape] = llm!.requests;
    expect(shape.messages.slice(0, -1)).toEqual(answer.messages);
  });

  it("whoever listens hears the tools, and no text", async () => {
    if (!dbAvailable) return;
    const events: AgentRunEvent[] = [];
    const turns = [{ ...TOOL, text: "Let me look." }, TEXT, SHAPED];
    const result = await run(await newAgent(), turns, { onEvent: (e) => void events.push(e) });
    expect(result.data).toEqual(DATA);
    expect(events.map((e) => e.type)).toEqual([
      "step-start",
      "tool-call",
      "tool-result",
      "step-finish",
      "step-start",
      "step-finish",
    ]);
  });

  it("the agent's filter covers the data, and the trace says so", async () => {
    if (!dbAvailable) return;
    const mail: FakeTurn = { text: '{"ok":true,"note":"write to ana@example.com"}' };
    const seen = { text: "It is ana@example.com." };
    const redact = await newAgent({ processors: [{ id: "personal-data", strategy: "redact" }] });
    const redacted = await run(redact, [seen, mail], { message: "who is it?" });
    expect(redacted.data).toEqual({ ok: true, note: "write to [email removed]" });
    expect(JSON.stringify(redacted)).not.toContain("ana@example.com");

    const block = await newAgent({ processors: [{ id: "personal-data", strategy: "block" }] });
    const blocked = await run(block, [seen, mail], { message: "who is it?" });
    expect(blocked).not.toHaveProperty("data");
    expect(blocked.blocked).toMatchObject({ processor: "personal-data", where: "answer" });
    for (const [result, says] of [
      [redacted, "filter matched the answer: personal-data: email"],
      [blocked, "filter blocked the answer: personal-data: email"],
    ] as const) {
      const trace = await stored(result.traceId);
      expect(trace.steps.map((s) => s.content)).toContain(says);
      expect(JSON.stringify(trace)).not.toContain("ana@example.com");
    }
  });
});

describe("what leaves a run without data", () => {
  const without = (result: AgentEngineResult, cause: RegExp) => {
    expect(result).not.toHaveProperty("data");
    expect(result.outputError).toMatch(cause);
  };

  it("its steps ran out before an answer", async () => {
    if (!dbAvailable) return;
    const result = await run(await newAgent({ runSettings: { maxSteps: 2 } }), [TOOL]);
    without(result, /limit of 2 steps/);
    expect(result.response).toMatch(/limit of 2 steps/);
    expect(llm!.requests).toHaveLength(2);
  });

  it("its token limit, reached by a tool call, by the answer, or by an attempt", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent({
      processors: [{ id: "token-limit", strategy: "block", maxTokens: 1000 }],
    });
    const dear = { usage: { in: 1000, out: 1 }, model: "the-last-to-answer" };
    for (const [turns, calls] of [
      [[{ ...TOOL, ...dear }], 1],
      [[TOOL, { ...TEXT, ...dear }], 2],
      [[TOOL, TEXT, { ...WRONG, model: dear.model }], 3],
    ] as const) {
      const result = await run(agent, [...turns, SHAPED]);
      without(result, /token limit \(1000\)/);
      expect(result.blocked).toEqual({
        processor: "token-limit",
        reason: "token-limit: 1000",
        where: "answer",
      });
      expect(llm!.requests).toHaveLength(calls);
      const spent = turns.reduce((n, t) => n + t.usage!.in, 0);
      expect(result.tokensIn).toBe(spent);
      // Who wrote what there is, also when no attempt was made.
      expect(result.model).toBe(dear.model);
      expect((await stored(result.traceId)).trace.tokensIn).toBe(spent);
    }
  });

  it("the model declined: it is not asked for the shape of a refusal", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    for (const [declined, response] of [
      [{ text: "I will not.", finishReason: "refusal" }, "I will not."],
      [{ refusal: "I will not." }, "I will not."],
      [{ text: "Half of", finishReason: "content_filter" }, "The model declined to answer."],
    ] as const) {
      const result = await run(agent, [declined, SHAPED]);
      without(result, /declined/);
      expect(result.response).toBe(response);
      expect(llm!.requests).toHaveLength(1);
    }
  });

  it("without an output, those answers are what they were", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    const plain = { output: undefined };
    const filtered: FakeTurn = { text: "Half of", finishReason: "content_filter" };
    expect((await run(agent, [filtered], plain)).response).toBe("Half of");
    const refused = await run(agent, [{ refusal: "I will not." }], plain);
    expect(refused.response).toBe("");
    expect(refused).not.toHaveProperty("outputError");
  });

  it("no attempt in shape: the last text", async () => {
    if (!dbAvailable) return;
    const result = await run(await newAgent(), [TEXT, WRONG]);
    without(result, /^No valid output after 3 attempts/);
    expect(result.response).toBe(WRONG.text!);
    expect(llm!.requests).toHaveLength(4);
  });
});

describe("what is refused before the model is asked", () => {
  it("resume, a bad name, a huge schema, and one with no JSON Schema", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    const refused = async (options: Partial<AgentEngineOptions>, why: RegExp) => {
      await expect(run(agent, [SHAPED], options)).rejects.toThrow(why);
      expect(llm!.requests).toHaveLength(0);
    };
    await refused({ resume: {} }, /output.*resume/);
    await refused({ output: { ...output, name: "Bad Name" } }, /output\.name/);
    const huge = z.object({ a: z.string().describe("x".repeat(33 * 1024)) });
    await refused({ output: { name: "x", schema: huge } }, /32 KB/);
    await refused({ output: { name: "x", schema: z.date() } }, /JSON Schema/);
    for (const bad of [null, "x", 0]) await refused({ output: bad as never }, /output\.name/);
    const traces = await db.select().from(agentTraces).where(eq(agentTraces.agentId, agent));
    expect(traces).toEqual([]);
  });
});

describe("an output the kon got wrong", () => {
  it("rejects its run instead of giving it one without data", async () => {
    if (!dbAvailable) return;
    const agentId = await newAgent();
    const kon = bindKonContext(createKonContext(), KON);
    llm = startFakeLlm([TEXT]);
    const jsonSchema = { type: "object", properties: { ok: { type: "boolean" } } };
    for (const [options, why] of [
      [{ output: null }, /output\.name/],
      [{ output: { name: "status", schema: jsonSchema } }, /not a Zod 4 schema/],
      [{ output: { name: "status", schema: undefined } }, /not a Zod 4 schema/],
      [{ output, resume: { queue: "answers" } }, /output.*resume/],
    ] as const) {
      const run = kon.agents!.run({ agentId, message: "ok?", ...options } as never);
      await expect(run).rejects.toThrow(why);
    }
    expect(llm.requests).toHaveLength(0);
  });
});

describe("the answer cache", () => {
  it("neither read nor written by a run with an output", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    // The trace of another session: these runs then have no earlier turns, the only cacheable ones.
    const { traceId } = await run(agent, [{ text: "ok" }], { output: undefined });
    const same = async (turns: FakeTurn[], message: string, over: Partial<AgentEngineOptions>) => {
      const result = await run(agent, turns, {
        traceId,
        sessionId: generateTestId(),
        message,
        ...over,
      });
      return { cached: result.cached, response: result.response, calls: llm!.requests.length };
    };
    const plain = { output: undefined };
    const shaped = { cached: false, response: JSON.stringify(DATA), calls: 2 };

    const asked = `cached first ${generateTestId()}`;
    expect(await same([{ text: "plain" }], asked, plain)).toMatchObject({ calls: 1 });
    expect(await same([{ text: "other" }], asked, plain)).toEqual({
      cached: true,
      response: "plain",
      calls: 0,
    });
    expect(await same([TEXT, SHAPED], asked, {})).toEqual(shaped);

    const again = `shaped first ${generateTestId()}`;
    expect(await same([TEXT, SHAPED], again, {})).toEqual(shaped);
    expect(await same([{ text: "plain" }], again, plain)).toMatchObject({
      cached: false,
      response: "plain",
    });
  });
});

describe("through a kon, on behalf of a person", () => {
  const ROW = "of-the-editor";
  const SECRET = "the-private-answer";
  const shape = { name: "mine", schema: z.strictObject({ rows: z.array(z.literal(SECRET)) }) };

  /** The real `ctx` of a kon, in a run for the editor. */
  async function forTheEditor(turns: FakeTurn[], over: object = {}) {
    const agentId = await newAgent({}, ["qa-delegation:read", "user:on-behalf"]);
    const kon = bindKonContext(createKonContext(), KON);
    const asRequester = runInRequestScope({}, () => {
      markLiveRequest(people.editor.userId);
      try {
        return kon.agents!.requester!();
      } finally {
        endLiveRequest();
      }
    });
    llm?.stop();
    llm = startFakeLlm(turns);
    const spies = [
      spyOn(console, "error"),
      spyOn(console, "warn"),
      spyOn(logger, "error"),
      spyOn(logger, "warn"),
    ];
    try {
      const outcome = await kon
        .agents!.run({
          agentId,
          message: "mine?",
          toolset: "kon:qa-delegation",
          asRequester,
          output: shape,
          ...over,
        })
        .catch((e: unknown) => e as Error);
      const logged = Bun.inspect(
        spies.map((s) => s.mock.calls),
        { depth: 10 }
      );
      return { agentId, outcome, logged };
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  }

  /** Everything the run left where others can read. */
  async function left(agentId: string, logged: string) {
    await flushAgentAudit();
    const traces = await db.select().from(agentTraces).where(eq(agentTraces.agentId, agentId));
    const steps = await Promise.all(traces.map((t) => stored(t.id)));
    const audit = await db.select().from(agentAuditLogs).where(eq(agentAuditLogs.agentId, agentId));
    const memory = await db.select().from(agentMemory).where(eq(agentMemory.agentId, agentId));
    expect(traces).toHaveLength(1);
    expect(memory).toEqual([]);
    return JSON.stringify([steps, audit]) + logged;
  }

  const LIST: FakeTurn = { toolCalls: [{ name: `${T}list-rows`, arguments: {} }] };
  const NOTE: FakeTurn = { text: `They are ${SECRET}` };

  it("the kon gets the data; nothing else keeps it", async () => {
    if (!dbAvailable) return;
    const turns = [LIST, NOTE, { text: JSON.stringify({ rows: [SECRET] }) }];
    const { agentId, outcome, logged } = await forTheEditor(turns);
    expect(outcome).toMatchObject({
      data: { rows: [SECRET] },
      response: JSON.stringify({ rows: [SECRET] }),
      toolCalls: [{ ok: true }],
    });
    expect(JSON.stringify(llm!.requests[2])).toContain(ROW);
    const text = await left(agentId, logged);
    expect(text).toContain("not stored");
    for (const mark of [SECRET, ROW]) expect(text).not.toContain(mark);
  });

  it("nor the error, which may quote the answer", async () => {
    if (!dbAvailable) return;
    const wrong = { text: JSON.stringify({ rows: [], [`${SECRET}-key`]: 1 }) };
    const { agentId, outcome, logged } = await forTheEditor([LIST, NOTE, wrong]);
    expect(outcome).not.toHaveProperty("data");
    expect((outcome as { outputError?: string }).outputError).toContain(`${SECRET}-key`);
    expect(await left(agentId, logged)).not.toContain(SECRET);
  });

  it("nor the provider's error while it gives it its shape", async () => {
    if (!dbAvailable) return;
    const refusal: FakeTurn = { error: `cannot process: ${SECRET}` };
    const { agentId, outcome, logged } = await forTheEditor([LIST, NOTE, refusal]);
    expect(outcome).toBeInstanceOf(Error);
    expect((outcome as Error).message).toContain("HTTP 400");
    expect(Bun.inspect(outcome, { depth: 10 })).not.toContain(SECRET);
    expect(await left(agentId, logged)).not.toContain(SECRET);
  });

  it("a kon without an output gets neither field", async () => {
    if (!dbAvailable) return;
    const { outcome } = await forTheEditor([NOTE], { output: undefined });
    expect(outcome).toMatchObject({ response: NOTE.text });
    expect(outcome).not.toHaveProperty("data");
    expect(outcome).not.toHaveProperty("outputError");
  });
});
