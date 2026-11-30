/**
 * A kon's settings as a form (lib/kon-config.ts): the schema's two forms, the checks on
 * what the panel sends, and the grimoire's values with the panel's over them.
 */

import { describe, expect, it } from "bun:test";

import {
  konConfigFields,
  labelOf,
  layerKonConfig,
  sameConfig,
  savedKonConfig,
  validateKonConfig,
} from "../lib/kon-config";

/** kon-broadcast's schema as it ships today: sentences only. */
const shortForm = {
  gameProfile: "Deployment's default game profile (`1v1`, `2xko`, `lol`…).",
  enableGames: "Store each game separately. Off by default.",
};

describe("kon settings: the schema", () => {
  it("a sentence is a yes/no when the key reads like one, text otherwise", () => {
    const fields = konConfigFields(shortForm);
    expect(fields.map((f) => [f.key, f.type, f.label])).toEqual([
      ["gameProfile", "string", "Game profile"],
      ["enableGames", "boolean", "Enable games"],
    ]);
    expect(fields[1]!.description).toBe("Store each game separately. Off by default.");
    expect(fields[1]!.default).toBe(false);
  });

  it("a typed field keeps its type, label, default and choices", () => {
    const [mode, rate, live] = konConfigFields({
      mode: { enum: ["fast", "safe"], default: "safe" },
      rate: { type: "number", min: 1, max: 60, default: 10 },
      enableLive: { type: "boolean", label: "Live telemetry", default: false },
    });
    expect(mode).toMatchObject({ type: "enum", options: ["fast", "safe"], default: "safe" });
    expect(rate).toMatchObject({ type: "number", min: 1, max: 60, default: 10 });
    expect(live).toMatchObject({ type: "boolean", label: "Live telemetry" });
  });

  it("no schema, no fields", () => {
    expect(konConfigFields(undefined)).toEqual([]);
    expect(konConfigFields(["x"])).toEqual([]);
    expect(labelOf("game_profile")).toBe("Game profile");
  });
});

describe("kon settings: what the panel sends", () => {
  const fields = konConfigFields({
    enableGames: "Store each game separately.",
    gameProfile: "Default profile.",
    mode: { enum: ["fast", "safe"] },
    rate: { type: "number", min: 1, max: 60 },
  });

  it("keeps valid values and drops cleared ones", () => {
    const r = validateKonConfig(fields, {
      enableGames: true,
      gameProfile: "lol",
      mode: null,
      rate: 5,
    });
    expect(r.errors).toEqual({});
    expect(r.values).toEqual({ enableGames: true, gameProfile: "lol", rate: 5 });
  });

  it("refuses unknown keys, wrong types, values outside the list or the range", () => {
    const r = validateKonConfig(fields, {
      enableGamse: true,
      enableGames: "yes",
      mode: "slow",
      rate: 0,
    });
    expect(Object.keys(r.errors).sort()).toEqual(["enableGames", "enableGamse", "mode", "rate"]);
    expect(r.values).toEqual({});
  });

  it("empty text clears the value", () => {
    expect(validateKonConfig(fields, { gameProfile: "" }).values).toEqual({});
  });
});

describe("kon settings: grimoire, then panel", () => {
  it("the panel's values win, the grimoire's others stay", () => {
    const merged = layerKonConfig(
      { "kon-broadcast": { gameProfile: "lol", enableGames: false } },
      { "kon-broadcast": { enableGames: true }, "kon-wiki": { mode: "safe" } }
    );
    expect(merged).toEqual({
      "kon-broadcast": { gameProfile: "lol", enableGames: true },
      "kon-wiki": { mode: "safe" },
    });
  });

  it("reads only `config` from a module's settings", () => {
    expect(savedKonConfig({ config: { a: 1 }, other: true })).toEqual({ a: 1 });
    expect(savedKonConfig(null)).toEqual({});
    expect(savedKonConfig({ config: [1] })).toEqual({});
  });

  it("compares settings regardless of key order", () => {
    expect(sameConfig({ a: 1, b: true }, { b: true, a: 1 })).toBe(true);
    expect(sameConfig({ a: 1 }, { a: 1, b: null })).toBe(true);
    expect(sameConfig({ a: 1 }, { a: 2 })).toBe(false);
  });
});
