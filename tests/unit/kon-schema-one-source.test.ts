/**
 * One kon-schema.json: packages/schemas/kon-schema.json.
 *
 * There were three copies (the core's, the kons repository's and the CLI's kons-repo template)
 * and they drifted: the template lacked http, queues, events, contracts, formerIds and admin.team,
 * so a kons repository made with `kitsuden make kon --repo` validated against a schema two
 * releases old. The template is now a byte copy, and a kons repository copies the core's with
 * `pnpm kon:sync` (its scripts/kon-sync.mjs, which the template ships).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const SOURCE = join(ROOT, "packages", "schemas", "kon-schema.json");
const TEMPLATE = join(ROOT, "packages", "cli", "templates", "kons-repo");
const text = (route: string) => readFileSync(route, "utf8").replace(/\r\n/g, "\n");

describe("kon-schema.json has one source", () => {
  it("the kons-repo template carries a copy of the core's, not a version of its own", () => {
    expect(
      text(join(TEMPLATE, "schemas", "kon-schema.json")),
      "copy packages/schemas/kon-schema.json"
    ).toBe(text(SOURCE));
  });

  it("the template's kon-sync copies the core's schema into the repository", () => {
    const sync = text(join(TEMPLATE, "scripts", "kon-sync.mjs"));
    expect(sync).toContain('join(root, ".kitsuden", "packages", "schemas", "kon-schema.json")');
    expect(sync).toContain('join(root, "schemas", "kon-schema.json")');
  });

  it("names no categories: a kons repository restricts them in its own guards", () => {
    const schema = JSON.parse(text(SOURCE));
    expect(schema.properties.category.enum).toBeUndefined();
    expect(schema.required).not.toContain("category");
  });
});
