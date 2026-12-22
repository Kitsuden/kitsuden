/**
 * Every field type that a block declares is one the editor knows how to paint
 * ============================================================================
 *
 * ── THE FAILURE THIS CHASES ────────────────────────────────────────────────
 *
 * `BlockEditor.svelte` paints fields with a chain of `{#if field.type ===
 * "..."}`. If the registry declares a type that this chain does not cover, the
 * field **is not painted**: no error, no gap, no warning. The block simply
 * does not have that option, and whoever configures it cannot know it existed.
 *
 * It is the most expensive family in this panel —what is declared but does not arrive— and it has already
 * claimed `defaultFilter`, `singularName` and a view's `readonly`. Here
 * it happens between two files that nobody looks at together: one describes the fields and
 * the other decides how they are drawn.
 *
 * ── WHY LOOKING AT THE TYPE UNION IS NOT ENOUGH ────────────────────────────
 *
 * Because the union can declare types that no block uses yet, and requiring
 * them to be painted would be noise. What matters is what some block really USES:
 * that is what someone is going to open and not find.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { BLOCK_SPECS } from "@kitsuden/shared";
import { describe, expect, it } from "vitest";

/**
 * The fields are declared in `@kitsuden/shared` (`block-fields.ts`); the admin builds its
 * `BLOCK_REGISTRY` from them and `BlockEditor.svelte` paints them. Reading the declaration itself,
 * not the registry's source text, means a change of shape cannot leave this test walking an empty
 * list. The rules about choosing references and `remote-select` sources are in
 * `block-fields.test.ts`.
 */
const ROOT = join(__dirname, "..", "..");
const EDITOR = join(
  ROOT,
  "packages",
  "admin",
  "src",
  "lib",
  "components",
  "builder",
  "BlockEditor.svelte"
);

const editor = readFileSync(EDITOR, "utf-8");

/** The inputs some block really uses. */
function usedTypes(): string[] {
  return [...new Set(BLOCK_SPECS.flatMap((spec) => spec.fields.map((f) => f.input)))];
}

describe("the declared fields get painted", () => {
  const used = usedTypes();

  it("field types to review were found", () => {
    expect(used.length, `only these were read: ${used.join(", ")}`).toBeGreaterThan(5);
  });

  it("the editor handles all of them", () => {
    const withoutPainting = used.filter((t) => !editor.includes(`field.type === "${t}"`));

    expect(
      withoutPainting,
      `The block declarations use ${withoutPainting.map((t) => `«${t}»`).join(", ")} and ` +
        `\`BlockEditor.svelte\` has no branch for that type. The field is not painted: ` +
        `no error, no gap and no warning. Whoever configures the block will not be able to ` +
        `fill it in and will not know it existed.`
    ).toEqual([]);
  });
});
