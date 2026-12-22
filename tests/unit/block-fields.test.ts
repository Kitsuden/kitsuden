/**
 * The shared declaration of each block's fields (`@kitsuden/shared` `block-fields.ts`)
 * ============================================================================
 *
 * The admin, `/block-types` and every other editor paint their forms from this list, so a wrong
 * entry here is a wrong form everywhere. What these tests hold:
 *
 *   - every block the shared renderer draws has a declaration (an editor offered a block with no
 *     form, or had to invent its keys: KTG Web CMS wrote `titulo` on `deck`);
 *   - the keys are the 0.9 English contract, so a form never writes a key kon-blog refuses;
 *   - every text has English and Spanish;
 *   - a `select` default is one of its options, a `remote-select` says where its options come
 *     from, and a reference to another kon's row is chosen, never typed;
 *   - a new block of each static type renders.
 */
import {
  BLOCK_KEYS_BY_TYPE,
  BLOCK_SPECS,
  COMMON_BLOCK_KEYS,
  INTERACTIVE_TYPES,
  STATIC_TYPES,
  blockSpec,
  findSpanishBlockKeys,
  renderBlocks,
  type BlockLabel,
} from "@kitsuden/shared";
import { describe, expect, it } from "vitest";

const texts = (label: BlockLabel | string | undefined): string[] =>
  label === undefined ? [] : typeof label === "string" ? [label] : [label.en, label.es];

describe("block field declarations", () => {
  it("one per type, no repeats", () => {
    const types = BLOCK_SPECS.map((s) => s.type);
    expect(types.length).toBeGreaterThan(25);
    expect(new Set(types).size).toBe(types.length);
    expect(blockSpec("tier-list")?.type).toBe("tier-list");
    expect(blockSpec("nope")).toBeUndefined();
  });

  it("every block the shared renderer draws is declared", () => {
    const drawn = [...STATIC_TYPES, ...INTERACTIVE_TYPES];
    const missing = drawn.filter((t) => !blockSpec(t));
    expect(missing, `no declaration for ${missing.join(", ")}`).toEqual([]);
  });

  it("keys are the 0.9 English contract", () => {
    const oldNames = new Set(Object.keys(COMMON_BLOCK_KEYS));
    for (const spec of BLOCK_SPECS) {
      const byType = new Set(Object.keys(BLOCK_KEYS_BY_TYPE[spec.type] ?? {}));
      const spanish = spec.fields.map((f) => f.key).filter((k) => oldNames.has(k) || byType.has(k));
      expect(spanish, `${spec.type} declares 0.8 keys`).toEqual([]);
      expect(findSpanishBlockKeys(spec.type, spec.defaultData), `${spec.type} defaults`).toEqual(
        []
      );
    }
  });

  it("every text has English and Spanish", () => {
    const empty: string[] = [];
    for (const spec of BLOCK_SPECS) {
      for (const t of [...texts(spec.label), ...texts(spec.description)]) {
        if (!t?.trim()) empty.push(spec.type);
      }
      for (const f of spec.fields) {
        const all = [
          ...texts(f.label),
          ...texts(f.help),
          ...texts(f.placeholder),
          ...(f.options ?? []).flatMap((o) => texts(o.label)),
        ];
        if (all.some((t) => typeof t !== "string" || !t.trim()))
          empty.push(`${spec.type}.${f.key}`);
      }
    }
    expect(empty).toEqual([]);
  });

  it("a select starts on one of its options", () => {
    const wrong: string[] = [];
    for (const spec of BLOCK_SPECS) {
      for (const f of spec.fields) {
        if (f.input !== "select") continue;
        expect(f.options?.length, `${spec.type}.${f.key} has no options`).toBeGreaterThan(0);
        const value = spec.defaultData[f.key];
        if (value !== undefined && !f.options!.some((o) => o.value === value)) {
          wrong.push(`${spec.type}.${f.key} = ${JSON.stringify(value)}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it("a remote-select says where its options come from", () => {
    const without = BLOCK_SPECS.flatMap((s) =>
      s.fields
        .filter((f) => f.input === "remote-select" && !f.source?.endpoint)
        .map((f) => `${s.type}.${f.key}`)
    );
    expect(without).toEqual([]);
  });

  /**
   * The tier list block once asked for the slug in a text field: mistyping it gives no error, the
   * page saves and comes out without the tier list. Same for the comments' subject type, where
   * `post` and `blog_post` open two threads on one article.
   */
  it.each([
    ["tier-list", "templateSlug"],
    ["character-builder", "definitionSlug"],
    ["comments", "subjectType"],
  ])("%s: «%s» is chosen, not typed", (type, key) => {
    const field = blockSpec(type)?.fields.find((f) => f.key === key);
    expect(field, `${type} does not declare ${key}`).toBeDefined();
    expect(["select", "remote-select"]).toContain(field!.input);
  });

  it("a new block of each static type renders", () => {
    for (const type of STATIC_TYPES) {
      const spec = blockSpec(type)!;
      const { unknownAll } = renderBlocks([{ id: "b", type, data: { ...spec.defaultData } }]);
      expect(unknownAll, type).toEqual([]);
    }
  });
});
