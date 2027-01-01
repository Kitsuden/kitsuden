/**
 * Kons installed from the panel import each other by package name
 * (apps/api/src/lib/kon-registry/materialize.ts, `linkKons`).
 *
 * kitsuden-test: needs-no-kons
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("../../apps/api/src/db", () => ({ db: {}, isPgMem: false }));

// The real path: on macOS the temporary folder is behind a link, and resolving a module follows it.
const work = realpathSync(mkdtempSync(join(tmpdir(), "kitsuden-links-")));
process.env.KITSUDEN_KON_REGISTRY_DIR = work;
const { linkKons } = await import("../../apps/api/src/lib/kon-registry/materialize");
afterAll(() => rmSync(work, { recursive: true, force: true }));

function kon(id: string, name: string = `@test/${id}`) {
  const path = join(work, "kons", id);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, "package.json"), JSON.stringify({ name, main: "./index.js" }));
  writeFileSync(join(path, "index.js"), `module.exports = ${JSON.stringify(id)};`);
  return { id, path };
}
const links = () => {
  const root = join(work, "kons", "node_modules");
  return readdirSync(root).flatMap((s) => readdirSync(join(root, s)).map((n) => `${s}/${n}`));
};

describe("linkKons", () => {
  const a = kon("kon-a");
  const b = kon("kon-b");

  it("lets a kon import another by its package name, from that kon's own folder", () => {
    expect(linkKons([a, b])).toEqual([]);
    const found = createRequire(join(a.path, "index.js")).resolve("@test/kon-b");
    expect(found).toBe(join(b.path, "index.js"));
    expect(linkKons([a, b])).toEqual([]); // again: nothing to do
  });

  it("removing a kon removes its link and never the files of another", () => {
    linkKons([b]);
    expect(links()).toEqual(["@test/kon-b"]);
    expect(existsSync(join(a.path, "index.js"))).toBe(true);
    // Its folder already deleted, as when it is uninstalled.
    rmSync(b.path, { recursive: true });
    linkKons([a]);
    expect(links()).toEqual(["@test/kon-a"]);
  });

  it("a package cannot take the name of a library, of another kon or of the SDK", () => {
    linkKons([
      kon("kon-c", "hono"),
      kon("kon-d", "@test/kon-a"),
      kon("kon-e", "@test/../../kon-e"),
      kon("kon-sdk", "@kitsuden/kon-sdk"),
    ]);
    expect(links()).toEqual([]);
  });
});
