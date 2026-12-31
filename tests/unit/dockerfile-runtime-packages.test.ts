/**
 * The API image carries the workspace packages its code imports at runtime
 * ============================================================================
 *
 * The final stage copies the packages one by one. `@kitsuden/kon-sdk` was not on
 * the list: the build passed, the container was healthy, and every kon that
 * imports it failed to load ("Cannot find package '@kitsuden/kon-sdk'") because
 * its link pointed at a folder that was not in the image (2026-12-30).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

/** Name → folder of every package one or two levels below `packages/`. */
const folders = new Map<string, string>();
for (const entry of readdirSync(join(ROOT, "packages"), { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const first = entry.name;
  const inside = existsSync(join(ROOT, "packages", first, "package.json"))
    ? [`packages/${first}`]
    : readdirSync(join(ROOT, "packages", first)).map((second) => `packages/${first}/${second}`);
  for (const folder of inside) {
    if (!existsSync(join(ROOT, folder, "package.json"))) continue;
    folders.set(JSON.parse(read(`${folder}/package.json`)).name, folder);
  }
}

/** What the API depends on inside the workspace, plus what the installed kons import. */
function neededAtRuntime(): string[] {
  const pending = ["apps/api"];
  const needed = new Set<string>(["packages/kon-sdk"]);
  while (pending.length > 0) {
    const { dependencies = {} } = JSON.parse(read(`${pending.pop()}/package.json`));
    for (const [name, version] of Object.entries<string>(dependencies)) {
      const folder = folders.get(name);
      if (!folder || !version.startsWith("workspace:") || needed.has(folder)) continue;
      needed.add(folder);
      pending.push(folder);
    }
  }
  return [...needed].sort();
}

const finalStage = read("docker/Dockerfile.prod")
  .split(/^FROM /m)
  .find((stage) => /^\S+ AS api\s/.test(stage));
const copied = [...(finalStage ?? "").matchAll(/^COPY --from=builder \/app\/(\S+)/gm)].map(
  (match) => match[1]
);

describe("the API image has the packages it imports at runtime", () => {
  it("there is a final stage with COPYs to inspect", () => {
    expect(copied).toContain("packages/engine");
  });

  it.each(neededAtRuntime())("%s is copied", (folder) => {
    expect(copied.some((path) => folder === path || folder.startsWith(`${path}/`))).toBe(true);
  });
});
