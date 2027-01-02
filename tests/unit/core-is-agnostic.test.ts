/**
 * The core names no kon from outside the core
 * ============================================================================
 *
 * ── THE INVARIANT ──────────────────────────────────────────────────────────
 *
 * The core is datasets, media, blocks and the layer that lets an agent act safely. A blog, a
 * shop, a tournament or a Discord bot is a kon: it is installed, it describes itself in its
 * kon.json, and the core learns about it from there. The core's CODE must not carry the name
 * of a kon it does not ship, nor a client of a service only one vertical uses.
 *
 * ── WHAT WAS HAPPENING ─────────────────────────────────────────────────────
 *
 *   · `services/module-registry.ts` had ten hand-written cards (academy, crm, games,
 *     esports…) although the registry already filled itself in from the manifests.
 *   · `kitsuden.config.ts` listed 24 kons to decide which ones come enabled, although every
 *     kon declares its own `tier`.
 *   · `services/igdb.ts` and `services/youtube.ts` and three `/api/sync/*` routes were a game
 *     database client inside a backend that says it is for any app. Nothing called them.
 *   · `services/twitch.ts` and `GET /api/settings/social-live` asked Twitch whether the site's
 *     channel was live. That is kon-streamers' `GET /api/streamers/site-live` now.
 *   · `packages/grimoires` held eight grimoires (commerce, gaming, tournaments, worlds…): lists
 *     of kons the core does not ship, each with a theme. They live with the kons they name
 *     since 2027-01-01, in the `grimoires/` folder of the kons repository; the core reads them
 *     from `KITSUDEN_GRIMOIRES_DIR` or from the copies an image installed.
 *   · `packages/cli/templates` held a shop, a game site, a tournament site and a world wiki:
 *     sample rows for those kons' tables and pages over their routes. They live next to the
 *     grimoires since 2027-01-02, and `kitsuden init --template` reads them from there.
 *
 * Each of those meant a core release when a kon changed, and a stranger reading the core
 * could not tell whether it was a backend, a gaming CMS or an ERP.
 *
 * ── WHAT THIS TEST DOES ────────────────────────────────────────────────────
 *
 *   1. The two files above stay clean: zero kons from outside the core.
 *   2. No vertical's service client comes back.
 *   3. No other file of the core names an outside kon either. Until 2026-12-21 thirteen
 *      files did (event and queue names, renamed ids, contracts, the panel's Blog entry, the
 *      commentable subjects…); each kon declares that in its kon.json now, and the list is gone.
 *   4. No grimoire comes back: `packages/grimoires` is where an installation keeps the ones it
 *      installed, and the repository tracks only that folder's package.json and README.
 *   5. No template of a grimoire comes back to the CLI.
 *
 * Comments are not read: history and examples may name a kon. Only code is.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");

/** The kons the core ships, read from their manifests. */
function coreKonIds(): Set<string> {
  const dir = join(ROOT, "packages", "core");
  const ids = new Set<string>();
  for (const name of readdirSync(dir)) {
    const manifest = join(dir, name, "kon.json");
    if (!existsSync(manifest)) continue;
    const id = JSON.parse(readFileSync(manifest, "utf8")).id;
    if (typeof id === "string") ids.add(id);
  }
  return ids;
}

/**
 * Kons that live in the catalog, outside the core. It is a list of what the core must NOT
 * name, so a kon that is missing here is simply not watched yet: add it when it is born.
 */
const OUTSIDE_KONS = [
  "academy-lms",
  "agile",
  "assistant",
  "autobattler",
  "blog",
  "booking",
  "broadcast",
  "cardsim",
  "character-builder",
  "collection",
  "comments",
  "conta",
  "crm",
  "dc",
  "directory",
  "dms",
  "ecommerce",
  "esports",
  "formulas",
  "games",
  "ingest",
  "koe",
  "koe-baileys",
  "listings",
  "lore",
  "maps",
  "members",
  "newsletter",
  "odoo",
  "office",
  "payments",
  "site",
  "streamers",
  "tierlist",
  "vlkr",
  "wiki",
  "wordpress",
];

const OUTSIDE_KON_LITERAL = new RegExp(`["'\`]kon-(${OUTSIDE_KONS.join("|")})["'\`]`);

/** Hosts and environment variables of services that belong to one vertical. */
const VERTICAL_SERVICE =
  /api\.igdb\.com|\bIGDB_|\bYOUTUBE_API|api\.twitch\.tv|id\.twitch\.tv|\bTWITCH_/;

const SOURCE_DIRS = [
  "apps/api/src",
  "packages/admin/src",
  "packages/shared/src",
  "packages/engine/src",
  "packages/server",
  "packages/core",
  "packages/mcp-server/src",
  "packages/sdk/src",
  "packages/kon-sdk",
];
const SOURCE_FILES = ["apps/api/kitsuden.config.ts"];
const EXTENSIONS = [".ts", ".svelte", ".mjs", ".js"];
const SKIPPED_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  ".svelte-kit",
  "fixtures",
  "generated",
]);

function walk(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (!SKIPPED_DIRS.has(name)) walk(full, out);
      continue;
    }
    if (!EXTENSIONS.some((e) => name.endsWith(e))) continue;
    if (/\.test\.[a-z]+$/.test(name) || name.includes(".generated.")) continue;
    out.push(full);
  }
}

function sourceFiles(): string[] {
  const out: string[] = [];
  for (const dir of SOURCE_DIRS) walk(join(ROOT, dir), out);
  for (const file of SOURCE_FILES) out.push(join(ROOT, file));
  return out;
}

/** The file without its comments: block comments, and lines that are only a comment. */
function code(file: string): string {
  return readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");
}

const rel = (file: string) => relative(ROOT, file).replace(/\\/g, "/");

function filesMatching(pattern: RegExp): string[] {
  return sourceFiles()
    .filter((file) => pattern.test(code(file)))
    .map(rel)
    .sort();
}

describe("the core names no kon from outside the core", () => {
  it("the scan reads the core", () => {
    expect(
      sourceFiles().length,
      "no source file was found: the scan guards nothing"
    ).toBeGreaterThan(300);
    expect([...coreKonIds()].sort()).toEqual(["kon-blocks", "kon-datasets", "kon-media"]);
  });

  it("the kon registry only writes the kons the core ships", () => {
    const source = code(join(ROOT, "apps", "api", "src", "services", "module-registry.ts"));
    const core = coreKonIds();
    const keys = [...source.matchAll(/key:\s*"([^"]+)"/g)].map((m) => m[1]);
    expect(keys.length, "no card was read from the registry").toBeGreaterThan(0);
    expect(
      keys.filter((k) => !core.has(k)),
      "a kon from outside the core does not get a hand-written card: its kon.json describes it"
    ).toEqual([]);
    expect(source).not.toMatch(OUTSIDE_KON_LITERAL);
  });

  it("the seed configuration names no kon from outside the core", () => {
    const source = code(join(ROOT, "apps", "api", "kitsuden.config.ts"));
    const core = coreKonIds();
    const named = [...source.matchAll(/["'`](kon-[a-z0-9-]+)["'`]/g)].map((m) => m[1]);
    expect(
      named.filter((k) => !core.has(k)),
      "which kons come enabled is decided by the `tier` of each kon.json, not by a list here"
    ).toEqual([]);
  });

  it("no file names a kon from outside the core", () => {
    // Until 2026-12-21 a debt list held thirteen files here; it emptied, and there is no list
    // to add a file to. What a kon needs from the core it declares in its kon.json
    // (`http`, `events`, `queues`, `contracts`, `formerIds`, `schema.merge`, `admin.team`),
    // and the core reads the declaration (lib/kon-declarations.ts).
    expect(
      filesMatching(OUTSIDE_KON_LITERAL),
      "this file names a kon the core does not ship. Declare it in the kon's kon.json, or let " +
        "the kon register it when it loads"
    ).toEqual([]);
  });

  it("the core ships no grimoire", () => {
    // What git tracks, not what is on disk: a checkout may have installed grimoires in this
    // folder (they are git-ignored), and that is what the folder is for.
    let tracked: string[];
    try {
      tracked = execFileSync("git", ["ls-files", "--", "packages/grimoires"], {
        cwd: ROOT,
        encoding: "utf8",
      })
        .split("\n")
        .filter(Boolean);
    } catch {
      // Not a git checkout (a tarball of the sources): read the folder itself.
      tracked = readdirSync(join(ROOT, "packages", "grimoires"))
        .filter((name) => name !== "node_modules")
        .map((name) => `packages/grimoires/${name}`);
    }
    expect(
      tracked.sort(),
      "a grimoire is a list of kons the core does not ship: it belongs in the grimoires/ folder " +
        "of the kons repository, next to the kons it names"
    ).toEqual(["packages/grimoires/README.md", "packages/grimoires/package.json"]);

    const ignore = readFileSync(join(ROOT, ".gitignore"), "utf8");
    expect(ignore, "installed grimoires must stay out of the repository").toMatch(
      /^packages\/grimoires\/\*$/m
    );
  });

  it("the CLI ships no template of a grimoire", () => {
    // `_project` is the runner every project gets and `kons-repo` the skeleton of
    // `make kon --standalone`; `starter-basic` is the copy of the starter a packed CLI carries
    // (git-ignored, made by prepack). None of them knows a kon.
    const neutral = new Set(["_project", "kons-repo", "starter-basic"]);
    const folders = readdirSync(join(ROOT, "packages", "cli", "templates"));
    expect(
      folders.filter((name) => !neutral.has(name)),
      "a template is sample rows and pages for kons the core does not ship: it belongs in the " +
        "templates/ folder of the kons repository, next to its grimoire"
    ).toEqual([]);
  });

  it("no client of a vertical's service lives in the core", () => {
    expect(
      filesMatching(VERTICAL_SERVICE),
      "a game database, a streaming platform or any other vertical's service is called from " +
        "the kon that needs it, never from the core. The core hands a kon what the panel " +
        "stores (`ctx.site.social()`); the kon asks the network"
    ).toEqual([]);
  });
});
