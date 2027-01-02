/**
 * A core kon cannot belong to a grimoire
 * ============================================================================
 *
 * ── THE INVARIANT ──────────────────────────────────────────────────────────
 *
 * A `core` (or `core-den`) kon comes with EVERY installation and is switched on
 * by default. A grimoire is a BRAND —Viggo, Corporate— and its kons are
 * switched on when that brand is active.
 *
 * Both at once mean nothing: "always comes" and "comes with this brand"
 * contradict each other.
 *
 * ── WHAT WAS HAPPENING ─────────────────────────────────────────────────────
 *
 * `kon-blog` was declared as `core-den` in the registry AND listed among
 * a grimoire's kons. That produced two effects, both odd:
 *
 *   1. The panel showed TWO cards of the same kon —"kon-blog" (core) and
 *      "blog" (grimoire)—, each with its own off button.
 *   2. A core kon's card appeared with a brand's `grimoireId`,
 *      that is, a kon that comes with everybody marked as the property of
 *      a specific brand.
 *
 * Deduplication by canonical key covered up the first. This test prevents the
 * second, which is the cause: as long as the contradiction is in the data, every
 * layer that reads it has to decide which of the two truths to believe.
 *
 * ── WHAT IS ALLOWED ────────────────────────────────────────────────────────
 *
 * A grimoire can claim `optional` or `grimoire` kons — that is exactly what it is
 * for: `grimoire-corporate` switches on `kon-crm`, which is off by default. What
 * it cannot claim is something that already comes switched on always.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const REGISTRY = join(ROOT, "apps", "api", "src", "services", "module-registry.ts");

/** Declared category of each kon in the static registry. */
function registryCategories(): Map<string, string> {
  const source = readFileSync(REGISTRY, "utf-8");
  const cats = new Map<string, string>();

  for (const m of source.matchAll(/key:\s*"([^"]+)"([\s\S]*?)category:\s*"([^"]+)"/g)) {
    // The first occurrence wins: the `[\s\S]*?` does not cross into the next entry
    // because it is lazy, but if an entry declared no
    // category, the neighbor's would slip in. Keeping the first avoids
    // changing a category already read.
    if (!cats.has(m[1])) cats.set(m[1], m[3]);
  }

  return cats;
}

describe("core and grimoire are mutually exclusive", () => {
  const categories = registryCategories();

  it("the registry could be read", () => {
    expect(
      categories.size,
      "no category was extracted from `module-registry.ts`. If the " +
        "format changed, this test would pass empty and guard nothing."
    ).toBeGreaterThanOrEqual(3);

    // The registry writes only the kons the core ships (see core-is-agnostic.test.ts); every
    // other kon gets its category from the `tier` of its own kon.json.
    expect([...categories.keys()].sort()).toEqual(["kon-blocks", "kon-datasets", "kon-media"]);
  });

  // The other side of the invariant, that no grimoire lists a kon every installation already
  // has, is checked where the grimoires are: tests/guards/grimoires.test.ts in the kons
  // repository. The core ships no grimoire to look at (core-is-agnostic.test.ts).
});
