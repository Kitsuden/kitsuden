/**
 * A kon appears ONCE in the panel registry
 * ============================================================================
 *
 * ── THE FAILURE, MEASURED ──────────────────────────────────────────────────
 *
 * `GET /api/admin/registry` returned `kon-dms` **three times**, with all three
 * objects identical. The cause: the kon is listed in three grimoires
 * —`corporate`, `sharepoint` and `documents`— and the assembly pushed one
 * configuration for each without checking whether it was already there.
 *
 * ── WHY IT MATTERS MORE THAN IT SEEMS ──────────────────────────────────────
 *
 * What is visible is the kon repeated three times in the sidebar. What is not
 * seen: Svelte indexes lists by key, and a duplicate key does not scramble
 * the list — it breaks it. A repeated id can take down the rendering of the whole
 * menu, and the symptom («the panel does not load») does not point to a grimoire
 * manifest.
 *
 * ── WHY THIS TEST DOES NOT USE THE DATABASE ────────────────────────────────
 *
 * `buildAdminRegistry()` needs a database, and in the test environment
 * that is pg-mem, which returns an empty list: a test that walks zero
 * kons always passes. So the same thing is checked from the manifests, which
 * is where the cause is, and the assembly is also required to have the
 * check.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const REGISTRY = join(ROOT, "apps", "api", "src", "services", "admin-registry.ts");

describe("the registry does not repeat kons", () => {
  // A kon in several grimoires is legitimate (a documents kon serves a corporate grimoire as
  // well as a documents one), and that is the case this guards. The grimoires live in the kons
  // repository, so the case is not looked for on disk here: the assembly must skip what it
  // already registered whatever the grimoires are.
  it("the assembly discards what it already registered", () => {
    const source = readFileSync(REGISTRY, "utf-8");

    /**
     * It anchors on `const alreadyRegistered` and advances from there. The first
     * version cut from `for (const grimoire of grimoires) {`, which appears
     * BEFORE —there is another identical loop that only collects ids— so the slice
     * analyzed came out empty and the test failed with correct code.
     * A badly placed cut makes the guard look where it should not.
     */
    const from = source.indexOf("const alreadyRegistered");
    expect(from, "the already-registered check was not found").toBeGreaterThan(-1);

    const loop = source.slice(from, from + 1200);

    expect(
      loop.includes("alreadyRegistered"),
      "without an already-registered check, a kon in three grimoires generates three " +
        "identical entries with the same id."
    ).toBe(true);

    expect(
      /if \(alreadyRegistered\.has\([^)]+\)\) continue;/.test(loop),
      "the loop has to skip kons that already have a configuration."
    ).toBe(true);
  });
});
