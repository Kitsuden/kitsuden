/** A kon's settings form ($lib/kon-settings.ts): starting values, sources, what is saved. */
import { describe, expect, it } from "vitest";

import {
  initialValues,
  isDirty,
  sourceOf,
  valuesToSave,
  type KonConfigReport,
} from "./kon-settings";

const field = (key: string, type: KonConfigReport["fields"][number]["type"], def: unknown) => ({
  key,
  type,
  label: key,
  description: null,
  default: def,
  options: type === "enum" ? ["fast", "safe"] : null,
  min: null,
  max: null,
});

/** kon-broadcast: the grimoire says `lol`, the panel turned games on, the rest is default. */
const report: KonConfigReport = {
  kon: "kon-broadcast",
  name: "Broadcast",
  fields: [
    field("gameProfile", "string", "1v1"),
    field("enableGames", "boolean", false),
    field("enableStandings", "boolean", true),
    field("rate", "number", null),
    field("mode", "enum", "safe"),
  ],
  grimoire: { gameProfile: "lol" },
  saved: { enableGames: true },
  effective: { gameProfile: "lol", enableGames: true },
  running: { gameProfile: "lol" },
  pendingRestart: true,
};

describe("kon settings form", () => {
  it("starts from what the kon will run with: panel, grimoire, default", () => {
    expect(initialValues(report)).toEqual({
      gameProfile: "lol",
      enableGames: true,
      enableStandings: true,
      rate: null,
      mode: "safe",
    });
    expect(sourceOf(report, "enableGames")).toBe("panel");
    expect(sourceOf(report, "gameProfile")).toBe("grimoire");
    expect(sourceOf(report, "enableStandings")).toBe("default");
  });

  it("saves only what differs from the grimoire or the default", () => {
    const values = { ...initialValues(report), enableStandings: false, mode: "fast" };
    expect(valuesToSave(report, values)).toEqual({
      enableGames: true,
      enableStandings: false,
      mode: "fast",
    });
  });

  it("a value brought back to the grimoire's is no longer set here", () => {
    const values = { ...initialValues(report), enableGames: false, gameProfile: "lol" };
    expect(valuesToSave(report, values)).toEqual({});
  });

  it("knows when the form differs from what was loaded", () => {
    const values = initialValues(report);
    expect(isDirty(report, values)).toBe(false);
    expect(isDirty(report, { ...values, rate: 5 })).toBe(true);
  });
});
