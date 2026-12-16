/**
 * Rules with branches and waits (docs/automation.md)
 * ============================================================================
 *
 * `core:branch` jumps forward on conditions over the event and earlier step results; `core:wait`
 * parks the rest of the rule on `kitsuden-rule-resume`, and the job runs it later only if the rule
 * is still active and unchanged. What a rule may store: ids unique, targets that exist and lie
 * ahead (so every rule ends), waits of a known length up to 30 days. The dry run follows the path
 * the sample takes and marks the rest.
 *
 * The steps that do work here are `core:enqueue` into a queue opened to rules, so what ran is
 * what was dispatched.
 */
import { ruleConfigProblem, waitConfigProblem, waitDelayMs } from "@kitsuden/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  stored: null as null | Record<string, unknown>,
  executed: [] as Array<Record<string, unknown>>,
}));

vi.mock("../../apps/api/src/db", () => ({
  db: { select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }) },
}));

vi.mock("../../apps/api/src/lib/actions/engine", async () => {
  const rules = await import("../../apps/api/src/lib/actions/rules");
  return {
    getAction: async (id: string) => (state.stored && state.stored.id === id ? state.stored : null),
    executeAction: async (action: never, trigger: Record<string, unknown>) => {
      const result = await rules.executeRuleAction(action, {
        ...trigger,
        executionId: `exec-resumed-${state.executed.length + 1}`,
      } as never);
      state.executed.push({ trigger, result });
      return result;
    },
  };
});

import {
  dryRunAction,
  executeRuleAction,
  RULE_RESUME_QUEUE,
  resumeRule,
  ruleProblem,
} from "../../apps/api/src/lib/actions/rules";
import { configureQueue, queue } from "../../packages/engine/src/queue";

const OPEN = "test-rule-open";
const dispatched: Array<{
  queue: string;
  name: string;
  payload: Record<string, unknown>;
  options: Record<string, unknown>;
}> = [];

beforeAll(() => {
  queue.handle(OPEN, async () => undefined, { rules: { label: "Test", description: "records" } });
  configureQueue({
    dispatch: async (q: string, name: string, payload: unknown, options: unknown) => {
      dispatched.push({
        queue: q,
        name,
        payload: payload as Record<string, unknown>,
        options: options as Record<string, unknown>,
      });
      return { id: `job-${dispatched.length}` };
    },
  } as never);
});

afterAll(() => configureQueue(null));

beforeEach(() => {
  dispatched.length = 0;
  state.executed.length = 0;
  state.stored = null;
});

const work = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  handler: "core:enqueue",
  config: { queue: OPEN, job: id, payload: { step: id } },
  ...extra,
});

function rule(steps: unknown[], id = "rule-1") {
  return {
    id,
    name: "Big deals",
    type: "rule",
    status: "active",
    createdById: "admin-1",
    config: { steps },
  } as never;
}

const ctx = (data: Record<string, unknown>) =>
  ({
    executionId: "exec-1",
    trigger: "event",
    event: { name: "deal.created", data, timestamp: new Date().toISOString() },
  }) as never;

const ran = () => dispatched.filter((d) => d.queue === OPEN).map((d) => d.name);

describe("what a rule may store", () => {
  it("branch targets must exist and lie ahead; ids are unique", () => {
    const branch = (then: string, el?: string) => ({
      id: "check",
      handler: "core:branch",
      config: {
        conditions: [{ field: "event.amount", op: "gt", value: 500 }],
        then,
        ...(el ? { else: el } : {}),
      },
    });
    expect(ruleConfigProblem({ steps: [branch("big"), work("big")] })).toBeNull();
    expect(ruleConfigProblem({ steps: [branch("end"), work("big")] })).toBeNull();
    expect(ruleConfigProblem({ steps: [branch("nowhere"), work("big")] })).toMatch(
      /no step has as id/
    );
    expect(ruleConfigProblem({ steps: [work("first"), { ...branch("first"), id: "b" }] })).toMatch(
      /only jumps forward/
    );
    expect(ruleConfigProblem({ steps: [branch("check"), work("x")] })).toMatch(
      /only jumps forward/
    );
    expect(ruleConfigProblem({ steps: [work("same"), work("same")] })).toMatch(/already used/);
    expect(ruleConfigProblem({ steps: [work("Bad Id")] })).toMatch(/id must be/);
    expect(ruleConfigProblem({ steps: [{ id: "end", handler: "core:enqueue" }] })).toMatch(
      /reserved/
    );
    expect(
      ruleConfigProblem({
        steps: [{ handler: "core:branch", config: { conditions: [], then: "end" } }],
      })
    ).toMatch(/at least one condition/);
    expect(
      ruleConfigProblem({
        steps: [
          {
            handler: "core:branch",
            config: { conditions: [{ field: "event.a", op: "eq", value: 1 }] },
          },
        ],
      })
    ).toMatch(/"then" or "else"/);
    expect(
      ruleConfigProblem({
        steps: [
          {
            handler: "core:branch",
            config: { conditions: [{ field: "amount", op: "gt", value: 1 }], then: "end" },
          },
        ],
      })
    ).toMatch(/reads "event/);
  });

  it("a wait says how long, up to 30 days, and never continues on error", () => {
    expect(waitConfigProblem({ minutes: 30 })).toBeNull();
    expect(waitConfigProblem({ days: 1, hours: 2 })).toBeNull();
    expect(waitConfigProblem({ until: "{{event.dueAt}}" })).toBeNull();
    expect(waitConfigProblem({ until: "{{event.dueAt}}" }, false)).toMatch(/ISO date/);
    expect(waitConfigProblem({ until: "{{event.dueAt" })).toMatch(/ISO date/);
    // A long run of "{{" answers at once (CodeQL js/polynomial-redos on the regex this replaced).
    const started = performance.now();
    expect(waitConfigProblem({ until: "{{".repeat(50_000) })).toMatch(/ISO date/);
    expect(performance.now() - started).toBeLessThan(200);
    expect(waitConfigProblem({})).toMatch(/how long/);
    expect(waitConfigProblem({ days: 31 })).toMatch(/at most 30 days/);
    expect(waitConfigProblem({ minutes: -1 })).toMatch(/0 or more/);
    expect(waitConfigProblem({ weeks: 1 })).toMatch(/unknown key/);
    expect(waitConfigProblem({ until: "2030-01-01T00:00:00Z", minutes: 1 })).toMatch(/not both/);
    expect(
      ruleConfigProblem({
        steps: [{ handler: "core:wait", config: { minutes: 1 }, continueOnError: true }],
      })
    ).toMatch(/does not apply/);
    expect(waitDelayMs({ minutes: 2 })).toBe(120_000);
    expect(waitDelayMs({ until: "2000-01-01T00:00:00Z" })).toBe(0);
    expect(waitDelayMs({ until: "2999-01-01T00:00:00Z" })).toBe(30 * 86_400_000);
  });

  it("the host's check knows both steps", async () => {
    expect(
      await ruleProblem({ steps: [{ handler: "core:wait", config: { hours: 1 } }, work("later")] })
    ).toBeNull();
    expect(await ruleProblem({ steps: [{ handler: "core:wait", config: {} }] })).toMatch(
      /core:wait/
    );
  });
});

describe("running a rule with a branch", () => {
  const steps = [
    work("always"),
    {
      id: "check",
      handler: "core:branch",
      config: {
        conditions: [{ field: "event.amount", op: "gt", value: 500 }],
        then: "big",
        else: "small",
      },
    },
    work("big", { config: { queue: OPEN, job: "big" } }),
    {
      handler: "core:branch",
      config: { conditions: [{ field: "event.amount", op: "exists" }], then: "end" },
    },
    work("small"),
  ];

  it("takes `then` when the conditions hold and records what it jumped over", async () => {
    const result = await executeRuleAction(rule(steps), ctx({ amount: 900 }));
    expect(result.success).toBe(true);
    expect(ran()).toEqual(["always", "big"]);
    const outcomes = (
      result.result as { steps: Array<{ id?: string; status: string; result?: unknown }> }
    ).steps;
    expect(outcomes.find((o) => o.id === "check")!.result).toEqual({ passed: true, next: "big" });
    expect(outcomes.find((o) => o.id === "small")!.status).toBe("skipped");
  });

  it("takes `else` otherwise", async () => {
    const result = await executeRuleAction(rule(steps), ctx({ amount: 100 }));
    expect(result.success).toBe(true);
    expect(ran()).toEqual(["always", "small"]);
    const outcomes = (result.result as { steps: Array<{ id?: string; status: string }> }).steps;
    expect(outcomes.find((o) => o.id === "big")!.status).toBe("skipped");
  });

  it("reads the result of an earlier step with an id", async () => {
    const result = await executeRuleAction(
      rule([
        work("first"),
        {
          handler: "core:branch",
          config: {
            conditions: [{ field: "steps.first.deduplicated", op: "eq", value: true }],
            then: "dup",
            else: "fresh",
          },
        },
        work("dup"),
        {
          handler: "core:branch",
          config: { conditions: [{ field: "event.x", op: "exists", value: false }], then: "end" },
        },
        work("fresh"),
      ]),
      ctx({})
    );
    expect(result.success).toBe(true);
    expect(ran()).toEqual(["first", "fresh"]);
  });

  it("a failing step still stops the rule and the rest is skipped", async () => {
    const result = await executeRuleAction(
      rule([
        { id: "bad", handler: "core:enqueue", config: { queue: "closed-queue" } },
        work("never"),
      ]),
      ctx({})
    );
    expect(result.success).toBe(false);
    expect(ran()).toEqual([]);
    const outcomes = (result.result as { steps: Array<{ id?: string; status: string }> }).steps;
    expect(outcomes.map((o) => o.status)).toEqual(["error", "skipped"]);
  });
});

describe("running a rule with a wait", () => {
  const steps = [
    work("now"),
    { id: "pause", handler: "core:wait", config: { hours: 2 } },
    {
      id: "check",
      handler: "core:branch",
      config: {
        conditions: [{ field: "steps.now.deduplicated", op: "eq", value: false }],
        then: "later",
      },
    },
    work("later"),
  ];

  it("parks the rest on the resume queue, with a delay, once per run", async () => {
    const result = await executeRuleAction(rule(steps), ctx({ amount: 1 }));
    expect(result.success).toBe(true);
    expect(ran()).toEqual(["now"]);
    const job = dispatched.find((d) => d.queue === RULE_RESUME_QUEUE)!;
    expect(job.options).toMatchObject({ delayMs: 2 * 3_600_000, dedupeKey: "exec-1:2" });
    expect(job.payload).toMatchObject({
      actionId: "rule-1",
      fromStep: 2,
      rootExecutionId: "exec-1",
      waits: 1,
      results: { now: { jobId: "job-1", deduplicated: false } },
    });
    const r = result.result as {
      waiting: { resumeAt: number; until: string };
      steps: Array<{ status: string }>;
    };
    expect(r.waiting.resumeAt).toBe(2);
    expect(r.steps.map((s) => s.status)).toEqual(["success", "waiting"]);
  });

  it("the job runs the rest as a new execution, with the results it carried", async () => {
    await executeRuleAction(rule(steps), ctx({ amount: 1 }));
    const job = dispatched.find((d) => d.queue === RULE_RESUME_QUEUE)!;
    state.stored = rule(steps) as never;
    dispatched.length = 0;
    await resumeRule({ payload: job.payload });
    expect(ran()).toEqual(["later"]);
    expect(state.executed[0]!.trigger).toMatchObject({
      ruleResume: { fromStep: 2, rootExecutionId: "exec-1" },
    });
    expect(
      (state.executed[0]!.result as { result: { resumedFrom: unknown } }).result.resumedFrom
    ).toEqual({ executionId: "exec-1", step: 2 });
  });

  it("does nothing if the rule was paused, deleted or edited meanwhile", async () => {
    await executeRuleAction(rule(steps), ctx({ amount: 1 }));
    const job = dispatched.find((d) => d.queue === RULE_RESUME_QUEUE)!;
    dispatched.length = 0;

    state.stored = null;
    await resumeRule({ payload: job.payload });
    state.stored = { ...(rule(steps) as object), status: "paused" };
    await resumeRule({ payload: job.payload });
    state.stored = rule([
      ...steps.slice(0, 3),
      work("later", { config: { queue: OPEN, job: "changed" } }),
    ]) as never;
    await resumeRule({ payload: job.payload });
    expect(ran()).toEqual([]);
    expect(state.executed).toHaveLength(0);
  });

  it("a date already past does not wait; without a queue a wait fails", async () => {
    const past = await executeRuleAction(
      rule([{ handler: "core:wait", config: { until: "{{event.dueAt}}" } }, work("after")]),
      ctx({ dueAt: "2000-01-01T00:00:00Z" })
    );
    expect(past.success).toBe(true);
    expect(ran()).toEqual(["after"]);

    configureQueue(null);
    try {
      const none = await executeRuleAction(
        rule([{ handler: "core:wait", config: { minutes: 5 } }, work("after")]),
        ctx({})
      );
      expect(none.success).toBe(false);
      expect(none.error).toMatch(/needs the job queue/);
    } finally {
      configureQueue({
        dispatch: async (q: string, name: string, payload: unknown, options: unknown) => {
          dispatched.push({
            queue: q,
            name,
            payload: payload as Record<string, unknown>,
            options: options as Record<string, unknown>,
          });
          return { id: `job-${dispatched.length}` };
        },
      } as never);
    }
  });

  it("a placeholder that is not a date fails the wait instead of skipping it", async () => {
    const result = await executeRuleAction(
      rule([{ handler: "core:wait", config: { until: "{{event.dueAt}}" } }, work("after")]),
      ctx({ dueAt: "next tuesday" })
    );
    expect(result.success).toBe(false);
    expect(ran()).toEqual([]);
  });
});

describe("dry run", () => {
  it("follows the path the sample takes, marks the rest, and shows the wait", async () => {
    const result = await dryRunAction(
      rule([
        {
          id: "check",
          handler: "core:branch",
          config: {
            conditions: [{ field: "event.amount", op: "gt", value: 500 }],
            then: "big",
            else: "end",
          },
        },
        { id: "pause", handler: "core:wait", config: { days: 1 } },
        work("big"),
      ]),
      { event: "deal.created", payload: { amount: 10 } }
    );
    expect(dispatched).toHaveLength(0);
    expect(result.steps[0]!.preview).toMatchObject({ passed: false, next: "end" });
    expect(result.steps[1]).toMatchObject({ id: "pause", skipped: true });
    expect(result.steps[2]).toMatchObject({ id: "big", skipped: true });

    const taken = await dryRunAction(
      rule([
        {
          id: "check",
          handler: "core:branch",
          config: {
            conditions: [{ field: "event.amount", op: "gt", value: 500 }],
            then: "pause",
            else: "end",
          },
        },
        { id: "pause", handler: "core:wait", config: { days: 1 } },
        work("big"),
      ]),
      { event: "deal.created", payload: { amount: 900 } }
    );
    expect(taken.steps[1]).toMatchObject({ id: "pause", preview: { waitSeconds: 86_400 } });
    expect(taken.steps[1]!.skipped).toBeUndefined();
    expect(taken.steps[2]).toMatchObject({ id: "big", afterWait: true });
    expect(dispatched).toHaveLength(0);
  });
});
