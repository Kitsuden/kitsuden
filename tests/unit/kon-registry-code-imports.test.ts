/**
 * The registry client the API reuses from the CLI stays dependency-free
 * ============================================================================
 *
 * apps/api/src/lib/kon-registry/registry-code.ts imports packages/cli/src/registry/* by relative
 * path, and the production image copies only that folder (docker/Dockerfile.prod). If one of its
 * files imported a package, the API would fail at start in the image and nowhere else. So: only
 * `node:` built-ins and sibling files.
 *
 * kitsuden-test: needs-no-kons
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

const DIR = resolve(__dirname, "../../packages/cli/src/registry");

describe("packages/cli/src/registry", () => {
  it("imports only node: built-ins and its own files", () => {
    const bad: string[] = [];
    for (const f of readdirSync(DIR).filter((x) => x.endsWith(".ts"))) {
      const text = readFileSync(join(DIR, f), "utf8");
      for (const m of text.matchAll(/(?:^|\n)\s*(?:import|export)[^;]*?from\s+["']([^"']+)["']/g)) {
        const spec = m[1]!;
        if (spec.startsWith("node:") || /^\.\/[a-z-]+\.js$/.test(spec)) continue;
        bad.push(`${f}: ${spec}`);
      }
      for (const m of text.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)) {
        if (!m[1]!.startsWith("node:")) bad.push(`${f}: import(${m[1]})`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("the API reaches it only through registry-code.ts", () => {
    const root = resolve(__dirname, "../../apps/api/src");
    const offenders: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith(".ts") && !p.endsWith("registry-code.ts")) {
          if (/packages\/cli\/src\/registry/.test(readFileSync(p, "utf8"))) offenders.push(p);
        }
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});
