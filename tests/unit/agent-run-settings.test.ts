/**
 * Per-agent run settings (lib/run-settings.ts): shape, server caps and what a
 * run may change.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { konToolsetProblem } from "../../apps/api/src/lib/engine-toolsets";
import {
  effectiveLimits,
  readRunSettings,
  RunSettingsSchema,
  runSettingsProblem,
  serverCaps,
} from "../../apps/api/src/lib/run-settings";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("effective limits", () => {
  it("without settings the limits are today's", () => {
    expect(effectiveLimits({})).toEqual({ maxSteps: 5, maxOutputTokens: 2048, temperature: 0.7 });
  });

  it("takes the agent's own values", () => {
    expect(effectiveLimits({ maxSteps: 9, maxOutputTokens: 4000, temperature: 0 })).toEqual({
      maxSteps: 9,
      maxOutputTokens: 4000,
      temperature: 0,
    });
  });

  it("the server cap wins over the agent", () => {
    expect(effectiveLimits({ maxSteps: 50, maxOutputTokens: 32000 })).toMatchObject({
      maxSteps: 25,
      maxOutputTokens: 16000,
    });
  });

  it("a run lowers, never raises", () => {
    expect(effectiveLimits({ maxSteps: 10 }, { maxSteps: 3 }).maxSteps).toBe(3);
    expect(effectiveLimits({ maxSteps: 10 }, { maxSteps: 40 }).maxSteps).toBe(10);
    expect(effectiveLimits({ maxSteps: 10 }, { maxSteps: 0 }).maxSteps).toBe(1);
    expect(effectiveLimits({}, { maxOutputTokens: 500 }).maxOutputTokens).toBe(500);
    expect(effectiveLimits({}, { maxOutputTokens: 9000 }).maxOutputTokens).toBe(2048);
  });
});

describe("server caps", () => {
  it("reads the environment on each call", () => {
    vi.stubEnv("AGENT_MAX_STEPS", "3");
    vi.stubEnv("AGENT_MAX_OUTPUT_TOKENS", "1000");
    expect(serverCaps()).toEqual({ maxSteps: 3, maxOutputTokens: 1000 });
    expect(effectiveLimits({})).toMatchObject({ maxSteps: 3, maxOutputTokens: 1000 });
  });

  it.each(["", "many", "0", "-4"])("uses the default for %j", (value) => {
    vi.stubEnv("AGENT_MAX_STEPS", value);
    vi.stubEnv("AGENT_MAX_OUTPUT_TOKENS", value);
    expect(serverCaps()).toEqual({ maxSteps: 25, maxOutputTokens: 16000 });
  });
});

describe("schema", () => {
  it.each([
    { maxSteps: 0 },
    { maxSteps: 51 },
    { maxSteps: 2.5 },
    { maxOutputTokens: 255 },
    { maxOutputTokens: 32001 },
    { temperature: 2.1 },
    { provider: "other" },
    { model: "x".repeat(101) },
    { extra: 1 },
  ])("refuses %j", (s) => {
    expect(RunSettingsSchema.safeParse(s).success).toBe(false);
  });

  it("takes null to remove a field", () => {
    const all = {
      maxSteps: null,
      maxOutputTokens: null,
      temperature: null,
      provider: null,
      model: null,
      toolset: null,
    };
    expect(RunSettingsSchema.safeParse(all).success).toBe(true);
  });
});

describe("problems", () => {
  it.each(["all", "read", "kons", "core,kon:crm", "kon:crm,all", ""])(
    "refuses the fixed toolset %j",
    (toolset) => {
      expect(runSettingsProblem({ toolset })).toContain("kon:<id>");
      expect(konToolsetProblem(toolset)).toContain("kon:<id>");
    }
  );

  it("takes kon toolsets", () => {
    expect(runSettingsProblem({ toolset: "kon:crm/assistant,kon:conta" })).toBeNull();
  });

  it("refuses a provider without its key", () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "");
    expect(runSettingsProblem({ provider: "deepseek" })).toContain("deepseek");
  });

  it("takes a configured provider", () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    expect(runSettingsProblem({ provider: "deepseek" })).toBeNull();
  });
});

describe("reading the stored value", () => {
  it("reads a broken value as nothing", () => {
    expect(readRunSettings({ maxSteps: "9", model: 3 })).toEqual({});
    for (const raw of [null, undefined, "x", [1]]) expect(readRunSettings(raw)).toEqual({});
  });

  it("keeps the valid fields next to a broken one", () => {
    expect(readRunSettings({ maxSteps: 9, model: 3, extra: true, temperature: null })).toEqual({
      maxSteps: 9,
    });
  });

  it("keeps a provider whose key was removed", () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "");
    expect(readRunSettings({ provider: "deepseek" })).toEqual({ provider: "deepseek" });
  });
});
