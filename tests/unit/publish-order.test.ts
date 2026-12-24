/**
 * The npm workflow publishes what scripts/release/pack.mjs packs, in the same order. It had
 * drifted: @kitsuden/kon-sdk and @kitsuden/server were packed and smoke-tested but never in
 * publish.yml, so a `kitsuden` published from CI depended on a @kitsuden/server that was not on
 * the registry.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// @ts-expect-error: a plain .mjs script with no types
import { PACKAGES } from "../../scripts/release/pack.mjs";

const ROOT = join(__dirname, "..", "..");
const publish = readFileSync(join(ROOT, ".github", "workflows", "publish.yml"), "utf8");
const order = (PACKAGES as Array<{ short: string }>).map((p) => p.short);

describe("publish.yml", () => {
  it("publishes every package pack.mjs packs, in its order", () => {
    const all = /all\) echo "names=([^"]+)"/.exec(publish)?.[1]?.split(" ");
    expect(all).toEqual(order);
  });

  it("lets each one be published alone", () => {
    const accepted = /^\s+([a-z|-]+)\) echo "names=\$SELECTED"/m.exec(publish)?.[1]?.split("|");
    expect([...(accepted ?? [])].sort()).toEqual([...order].sort());
    for (const name of order) expect(publish).toMatch(new RegExp(`^\\s+- ${name}$`, "m"));
  });
});
