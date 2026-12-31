/**
 * What `ctx.agents.run({ asRequester })` hands the engine: the person the handle stands
 * for, and never a person the kon names. A handle that is not valid refuses the run.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { bindKonContext, konAgentRunOptions } from "../../apps/api/src/lib/kon-setup";
import {
  issueRequester,
  markLiveRequest,
  REQUESTER_TTL_MS,
} from "../../apps/api/src/lib/requester";
import { createTestKonContext } from "../../apps/api/src/lib/test-kon-context";
import { argumentNames, traceText } from "../../apps/api/src/services/agent-delegation";
import { runInRequestScope } from "../../packages/engine/src/request-scope";

const KON = "kon-chat";
const RUN = { agentId: "ag_1", message: "hi" };

const handleOf = (userId: string, kon = KON) =>
  runInRequestScope({}, () => {
    markLiveRequest(userId);
    return issueRequester(kon);
  });
const optionsOf = (extra: object, kon: string | undefined = KON) =>
  konAgentRunOptions({ ...RUN, ...extra } as never, kon) as Record<string, unknown>;

afterEach(() => {
  vi.useRealTimers();
});

describe("a run on behalf of the person who asks", () => {
  it("carries who the handle stands for", () => {
    expect(optionsOf({ asRequester: handleOf("u1") })).toMatchObject({
      ...RUN,
      onBehalfOf: { userId: "u1" },
    });
  });

  it("a person the kon names is dropped, with or without a handle", () => {
    const named = { onBehalfOf: { userId: "admin-1" } };
    expect(optionsOf(named)).not.toHaveProperty("onBehalfOf");
    expect(optionsOf({ ...named, asRequester: handleOf("u1") }).onBehalfOf).toEqual({
      userId: "u1",
    });
  });

  it("a handle that is not valid throws: it does not run as the agent", () => {
    const forged = [null, undefined, {}, { kind: "requester" }, { ...handleOf("u1") }, "u1"];
    for (const asRequester of forged) {
      expect(() => optionsOf({ asRequester }), String(asRequester)).toThrow(
        /^KITSUDEN: unknown requester handle/
      );
    }
    expect(() => optionsOf({ asRequester: handleOf("u1", "kon-other") })).toThrow(/another kon/);
    expect(() => konAgentRunOptions({ ...RUN, asRequester: handleOf("u1") })).toThrow(
      /another kon/
    );
    vi.useFakeTimers();
    const asRequester = handleOf("u1");
    vi.advanceTimersByTime(REQUESTER_TTL_MS + 1);
    expect(() => optionsOf({ asRequester })).toThrow(/expired/);
  });

  it("does not continue after an approval", () => {
    const resume = { queue: "answers" };
    expect(() => optionsOf({ asRequester: handleOf("u1"), resume })).toThrow(/asRequester.*resume/);
    expect(optionsOf({ resume })).toHaveProperty("resume");
  });

  it("a kon can tell that this core does it", () => {
    const agents = { run: async () => ({}) } as never;
    expect(bindKonContext(createTestKonContext({ agents }), KON).agents!.supports).toEqual({
      konTools: true,
      asRequester: true,
      output: true,
    });
  });
});

describe("a run whose message the core wrote", () => {
  it("is not something a kon can say: its messages are filtered", () => {
    const resume = { queue: "answers" };
    for (const extra of [{}, { resume }, { asRequester: handleOf("u1") }]) {
      expect(optionsOf({ ...extra, messageFromCore: true })).not.toHaveProperty("messageFromCore");
    }
  });
});

describe("a run that returns data", () => {
  it("carries the output's name and schema, and nothing else of it", () => {
    const schema = z.object({ a: z.string() });
    const output = { name: "contact", schema, holdWrites: true };
    expect(optionsOf({ output }).output).toStrictEqual({ name: "contact", schema });
  });

  it("one that is not valid goes on as it is, for the engine to refuse: it is not ignored", () => {
    const jsonSchema = { type: "object" };
    const nothing = { name: undefined, schema: undefined };
    for (const [output, passed] of [
      [null, nothing],
      ["x", nothing],
      [
        { name: "x", schema: undefined },
        { name: "x", schema: undefined },
      ],
      [
        { name: "x", schema: jsonSchema },
        { name: "x", schema: jsonSchema },
      ],
    ] as const) {
      expect(optionsOf({ output }).output, JSON.stringify(output)).toStrictEqual(passed);
    }
    expect(optionsOf({ output: undefined })).not.toHaveProperty("output");
  });

  it("does not hide a resume it cannot be combined with", () => {
    const output = { name: "x", schema: z.string() };
    const options = optionsOf({ output, resume: { queue: "answers" } });
    expect(options).toHaveProperty("output");
    expect(options).toHaveProperty("resume");
  });
});

describe("what a trace keeps", () => {
  it("of a delegated run: how long a text was, and the names of the arguments", () => {
    expect(traceText("x".repeat(1234), true)).toBe("[not stored: 1234 characters]");
    expect(argumentNames({ q: "a private word", limit: 2 }, ["limit", "page", "q"])).toEqual([
      "limit",
      "q",
    ]);
    expect(argumentNames({}, ["q"])).toEqual([]);
  });

  it("an argument the tool does not declare is only counted, however much it looks like a name", () => {
    const args = { "Perez-Lopez": 1, "2026-0457-B": 1, "the contract of Ana": 1, q: 1 };
    expect(argumentNames(args, ["q"])).toEqual(["q", "[3 not declared]"]);
    expect(argumentNames({ constructor: 1 }, [])).toEqual(["[1 not declared]"]);
    // What the model wrote may be any JSON.
    expect(argumentNames(null, ["q"])).toEqual([]);
    expect(argumentNames("ab" as never, ["q"])).toEqual(["[2 not declared]"]);
  });

  it("of any other run: all of it", () => {
    expect(traceText("the answer", false)).toBe("the answer");
  });
});
