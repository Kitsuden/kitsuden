/**
 * The catalog asks which npm packages this image has for kons that are not unpacked yet. It must ask
 * from a folder that exists: under Bun, asking from a missing one left the kon installed next
 * switched off (apps/api/src/lib/kon-registry/checks.ts, `resolvedNpm`).
 *
 * kitsuden-test: needs-no-kons
 */
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";

const askedFrom: string[] = [];
vi.mock("node:module", async (original) => {
  const real = (await original()) as typeof import("node:module");
  const createRequire = (from: string) => {
    askedFrom.push(dirname(from));
    return real.createRequire(from);
  };
  return { ...real, createRequire, default: { ...real, createRequire } };
});

const { existingFolder, resolvedNpm } = await import("../../apps/api/src/lib/kon-registry/checks");
const API = resolve(__dirname, "../../apps/api");

describe("npm packages of a kon that is not unpacked", () => {
  it("asks from the closest folder that exists, and finds what the image has", () => {
    const missing = join(API, ".kitsuden", "never-made", "kons", "kon-x");
    const [hono, none] = resolvedNpm({ hono: "*", "not-a-package-xyz": "^1.0.0" }, missing);
    expect(hono).toMatchObject({ ok: true, found: expect.any(String) });
    expect(none).toMatchObject({ ok: false, found: null });
    expect(askedFrom.length).toBeGreaterThan(0);
    expect(askedFrom.filter((d) => !existsSync(d))).toEqual([]);
  });

  it("keeps a folder that exists", () => {
    expect(existingFolder(API)).toBe(API);
  });
});
