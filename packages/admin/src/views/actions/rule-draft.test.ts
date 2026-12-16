/**
 * The rule editor's drafts become the rule the API stores, and back
 * ============================================================================
 *
 * What the editor sends is what docs/automation.md documents: triggerConfig with the event and its
 * conditions, steps with ids, a branch with targets (a missing one is "the next step"), a wait as
 * one unit. A stored rule read back and sent again is the same rule. Problems are caught before the
 * request: bad JSON, a branch that goes back, a wait of nothing.
 */
import { describe, expect, it } from "vitest";

import { emptyRule, emptyStep, fromRule, laterTargets, parseValue, toRule } from "./rule-draft";

const stored = {
  id: "r1",
  name: "Big deals",
  description: "Follow up",
  trigger: "event",
  triggerConfig: {
    eventName: "crm:deal.won",
    conditions: [
      { field: "amount", op: "gte", value: 100000 },
      { field: "stage", op: "in", value: ["won", "closed"] },
      { field: "owner", op: "exists" },
    ],
    match: "any",
  },
  config: {
    steps: [
      {
        id: "notify",
        handler: "core:webhook",
        config: { url: "https://example.com/h" },
        continueOnError: true,
      },
      {
        handler: "core:branch",
        config: {
          conditions: [{ field: "steps.notify.statusCode", op: "eq", value: 200 }],
          then: "later",
          else: "end",
        },
      },
      { id: "later", handler: "core:wait", config: { days: 2 } },
      { handler: "core:wait", config: { until: "{{event.dueAt}}" } },
      { handler: "kon-crm:create-activity", config: { dealId: "{{event.dealId}}" } },
    ],
  },
};

describe("rule drafts", () => {
  it("a stored rule read and sent again is the same rule", () => {
    const result = toRule(fromRule(stored));
    expect("rule" in result).toBe(true);
    if (!("rule" in result)) return;
    expect(result.rule).toEqual({
      name: "Big deals",
      description: "Follow up",
      type: "rule",
      trigger: "event",
      triggerConfig: stored.triggerConfig,
      config: stored.config,
    });
  });

  it("a wait is read in the largest unit it divides into", () => {
    const draft = fromRule({
      ...stored,
      config: { steps: [{ handler: "core:wait", config: { hours: 1, minutes: 30 } }] },
    });
    expect(draft.steps[0]).toMatchObject({ waitMode: "duration", amount: "90", unit: "minutes" });
    const days = fromRule({
      ...stored,
      config: { steps: [{ handler: "core:wait", config: { hours: 48 } }] },
    });
    expect(days.steps[0]).toMatchObject({ amount: "2", unit: "days" });
  });

  it("values are JSON when they parse and text otherwise", () => {
    expect(parseValue("500")).toBe(500);
    expect(parseValue("true")).toBe(true);
    expect(parseValue('["a","b"]')).toEqual(["a", "b"]);
    expect(parseValue("won")).toBe("won");
    expect(parseValue("  ")).toBeUndefined();
  });

  it("says what is wrong before sending", () => {
    const draft = emptyRule();
    expect(toRule(draft)).toEqual({ problem: "the rule needs a name" });
    draft.name = "x";
    expect(toRule(draft)).toEqual({ problem: "choose the event that starts the rule" });
    draft.eventName = "entry.created";
    draft.steps[0]!.configText = "{ nope";
    expect(toRule(draft)).toEqual({ problem: "step 1: the config is not valid JSON" });
    draft.steps[0]!.configText = "{}";

    const back = emptyStep("core:branch");
    back.conditions = [{ field: "event.a", op: "eq", value: "1" }];
    back.then = "first";
    draft.steps[0]!.id = "first";
    draft.steps.push(back);
    expect("problem" in toRule(draft) && (toRule(draft) as { problem: string }).problem).toMatch(
      /only jumps forward/
    );

    const wait = emptyStep("core:wait");
    wait.amount = "0";
    draft.steps = [wait];
    expect(toRule(draft)).toEqual({ problem: "step 1: the wait needs an amount above 0" });
  });

  it("a branch may only target later steps with an id", () => {
    const steps = [emptyStep(), emptyStep("core:branch"), emptyStep(), emptyStep()];
    steps[0]!.id = "a";
    steps[2]!.id = "c";
    expect(laterTargets(steps, 1)).toEqual([{ id: "c", position: 2 }]);
  });
});
