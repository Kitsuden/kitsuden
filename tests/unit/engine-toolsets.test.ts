/**
 * The kon tools of an engine run (lib/engine-toolsets.ts) and the list its
 * execution gate checks (services/agent-narrowing.ts).
 */
import { describe, expect, it } from "vitest";

import {
  engineToolsets,
  NO_KON_TOOLS,
  offersKonTool,
} from "../../apps/api/src/lib/engine-toolsets";
import { narrowTools, NO_TOOLS } from "../../apps/api/src/services/agent-narrowing";

const tool = (name: string) => ({ function: { name } });

describe("which kon tools a run offers", () => {
  it("none without a toolset", () => {
    expect(offersKonTool(engineToolsets(), "crm__list-deals")).toBe(false);
  });

  it("the run's, when only the run has one", () => {
    const t = engineToolsets("kon:crm");
    expect(offersKonTool(t, "crm__list-deals")).toBe(true);
    expect(offersKonTool(t, "conta__list-x")).toBe(false);
  });

  it("only those in both the run's and the agent's", () => {
    const t = engineToolsets("kon:crm,kon:conta", "kon:crm");
    expect(offersKonTool(t, "crm__list-deals")).toBe(true);
    expect(offersKonTool(t, "conta__list-x")).toBe(false);
  });

  it("none when the agent's toolset holds nothing, whatever the run asks", () => {
    const t = { ...engineToolsets("kon:crm"), agent: NO_KON_TOOLS };
    expect(offersKonTool(t, "crm__list-deals")).toBe(false);
  });

  it("a tool with a name of its own goes by its kon", () => {
    const t = engineToolsets("kon:brain");
    expect(offersKonTool(t, "brain_search", "brain")).toBe(true);
    expect(offersKonTool(t, "brain_search", "crm")).toBe(false);
  });

  it.each(["read", "all", "kons", "kon:crm,core"])(
    "refuses %j, from the run or the agent",
    (text) => {
      expect(() => engineToolsets(text)).toThrow(/only kon:<id>/);
      expect(() => engineToolsets(undefined, text)).toThrow(/only kon:<id>/);
    }
  );
});

describe("the exact list for the execution gate", () => {
  const tools = ["kitsuden_query_dataset", "crm__list-deals"].map(tool);

  it("names every tool offered when `exact` is asked for", () => {
    expect(narrowTools(tools, [], { exact: true })).toEqual({
      tools,
      allowedTools: ["kitsuden_query_dataset", "crm__list-deals"],
    });
  });

  it("stays empty (all) without it, as before", () => {
    expect(narrowTools(tools, [], {})).toEqual({ tools, allowedTools: [] });
    expect(narrowTools(tools, [], { exact: false })).toEqual({ tools, allowedTools: [] });
  });
});

describe("the run's and the agent's toolsets over every tool", () => {
  // Tool actions a kon registers by hand: they carry its prefix and are no operations.
  const tools = ["kitsuden_query_dataset", "crm__legacy", "conta__legacy"].map(tool);
  const left = (toolsets: ReturnType<typeof engineToolsets>) =>
    narrowTools(tools, [], { toolsets, exact: true }).allowedTools;

  it("an action outside the agent's toolset is dropped from the run's", () => {
    expect(left(engineToolsets("kon:crm,kon:conta"))).toEqual(["crm__legacy", "conta__legacy"]);
    expect(left(engineToolsets("kon:crm,kon:conta", "kon:crm"))).toEqual(["crm__legacy"]);
  });

  it("an agent's toolset that no longer resolves drops them all", () => {
    expect(left({ ...engineToolsets("kon:crm"), agent: NO_KON_TOOLS })).toEqual([NO_TOOLS]);
  });

  it("the agent's alone adds operations and takes no tool away", () => {
    expect(left(engineToolsets(undefined, "kon:crm"))).toEqual(tools.map((t) => t.function.name));
  });
});
