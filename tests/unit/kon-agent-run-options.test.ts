/**
 * What `ctx.agents.run({ asRequester })` hands the engine: the person the handle stands
 * for, and never a person the kon names. A handle that is not valid refuses the run.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { bindKonContext, konAgentRunOptions } from "../../apps/api/src/lib/kon-setup";
import {
  issueRequester,
  markLiveRequest,
  REQUESTER_TTL_MS,
} from "../../apps/api/src/lib/requester";
import { createTestKonContext } from "../../apps/api/src/lib/test-kon-context";
import { traceArguments, traceText } from "../../apps/api/src/services/agent-delegation";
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
    });
  });
});

describe("what a trace keeps", () => {
  it("of a delegated run: how long a text was, and the names of the arguments", () => {
    expect(traceText("x".repeat(1234), true)).toBe("[not stored: 1234 characters]");
    expect(traceArguments({ q: "a private word", limit: 2 }, true)).toEqual({
      argumentNames: ["limit", "q"],
    });
    expect(traceArguments({}, true)).toEqual({ argumentNames: [] });
  });

  it("an argument name that is a text is not kept either", () => {
    expect(traceArguments({ "the contract of Ana": 1 }, true)).toEqual({
      argumentNames: ["[not stored: 19 characters]"],
    });
    // What the model wrote may be any JSON.
    expect(traceArguments(null as never, true)).toEqual({ argumentNames: [] });
  });

  it("of any other run: all of it", () => {
    const args = { q: "a word" };
    expect(traceText("the answer", false)).toBe("the answer");
    expect(traceArguments(args, false)).toBe(args);
  });
});
