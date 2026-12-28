/**
 * docker/install-kons.mjs reads a kon's dependencies like `kitsuden kon add`
 * ============================================================================
 *
 * The image installs its kons with a script of its own (it runs before `pnpm
 * install`, with no dependencies), so its rules are a copy of the CLI's
 * (`dependenciesOf`, packages/cli/src/kons/installation.ts). When the kons moved to
 * `@kitsuden/kon-sdk`, only the CLI learned that it is the server's surface and not a
 * kon: every image with kons stopped at «missing dependencies: kon-blog → kon-sdk».
 *
 * kitsuden-test: needs-no-kons (it writes its own in a temporary folder)
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const SCRIPT = join(ROOT, "docker", "install-kons.mjs");

let base: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "install-kons-"));
  mkdirSync(join(base, "app", "packages", "kons"), { recursive: true });
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

function kon(id: string, pkg: Record<string, unknown>): void {
  const dir = join(base, "src", "kons", id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "kon.json"), JSON.stringify({ id, version: "1.0.0", sdk: 1 }));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: `@kitsuden/${id}`, version: "1.0.0", ...pkg })
  );
}

/** Runs the installer as the image does; returns the kons it declared, or its error. */
function install(list: string): { kons: string[]; error: string } {
  try {
    execFileSync(process.execPath, [SCRIPT, join(base, "src")], {
      cwd: join(base, "app"),
      env: { ...process.env, KITSUDEN_KONS: list },
      stdio: "pipe",
    });
  } catch (e) {
    return { kons: [], error: String((e as { stderr?: Buffer }).stderr) };
  }
  const file = readFileSync(join(base, "app", "kitsuden.kons.json"), "utf8");
  return { kons: Object.keys(JSON.parse(file).kons), error: "" };
}

describe("docker/install-kons.mjs: what counts as a missing kon", () => {
  it("@kitsuden/kon-sdk is not a kon", () => {
    kon("kon-blog", { dependencies: { "@kitsuden/kon-sdk": "^0.9.5-beta" } });
    expect(install("blog")).toEqual({ kons: ["kon-blog"], error: "" });
  });

  it("an optional peer is a kon it works better with, not one it needs", () => {
    kon("kon-broadcast", {
      peerDependencies: { "@kitsuden/kon-esports": "^1.1.1" },
      peerDependenciesMeta: { "@kitsuden/kon-esports": { optional: true } },
    });
    expect(install("broadcast")).toEqual({ kons: ["kon-broadcast"], error: "" });
  });

  it("an optional kon that is not in the image is taken out of the copy, so pnpm does not look for it", () => {
    const optional = {
      peerDependencies: { "@kitsuden/kon-esports": "^1.1.1" },
      peerDependenciesMeta: { "@kitsuden/kon-esports": { optional: true } },
      devDependencies: { "@kitsuden/kon-esports": "workspace:*", vitest: "^4.0.0" },
    };
    const copied = () =>
      JSON.parse(
        readFileSync(join(base, "app", "packages", "kons", "kon-broadcast", "package.json"), "utf8")
      );
    kon("kon-broadcast", optional);
    kon("kon-esports", {});
    install("broadcast");
    expect(copied()).toMatchObject({ peerDependencies: {}, devDependencies: { vitest: "^4.0.0" } });
    expect(JSON.stringify(copied())).not.toContain("kon-esports");
    install("broadcast,esports");
    expect(copied()).toMatchObject(optional);
  });

  it("a kon that comes with the core is present without asking for it", () => {
    const own = {
      peerDependencies: { "@kitsuden/kon-datasets": "workspace:*" },
      devDependencies: { "@kitsuden/kon-blocks": "workspace:*" },
    };
    kon("kon-games", own);
    expect(install("games").error).toBe("");
    const copy = join(base, "app", "packages", "kons", "kon-games", "package.json");
    expect(JSON.parse(readFileSync(copy, "utf8"))).toMatchObject(own);
  });

  it("a kon it really needs still stops the build", () => {
    kon("kon-koe-baileys", { dependencies: { "@kitsuden/kon-koe": "workspace:^" } });
    expect(install("koe-baileys").error).toContain("kon-koe-baileys → kon-koe");
  });
});

describe("the server's own packages come from this repository, not from npm", () => {
  // The kons ask for them by version (`^0.9.5-beta`, what npm needs). pnpm 9 links a
  // range to the workspace only when told to, and kon-sdk may not be on npm at all.
  it.each(["@kitsuden/kon-sdk", "@kitsuden/shared"])("%s is linked for every kon", (name) => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    expect(pkg.pnpm.overrides[name]).toBe("workspace:*");
  });
});
