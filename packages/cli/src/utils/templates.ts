/**
 * Grimoire templates: `kitsuden init --template <id>` and `kitsuden new --grimoire <id>`
 * ============================================================================
 *
 * One template per grimoire, in `templates/<id>/` of the CLI package:
 *
 *   template.json   which grimoire, the site page that shows it, the sample text on that page
 *   seed.sql        a little sample content, applied after the kons' migrations
 *   site/           files laid over the starter (kitsuden-starter-basic): the grimoire's pages
 *
 * The kons themselves come from the grimoire's own grimoire.json, so a template never
 * drifts from it. A grimoire is not part of the core: it lives with the kons it names, in
 * `grimoires/<grimoire>/` of the kons repository.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { cp } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { cliRoot } from "./copy-starter.js";

export interface GrimoireTemplate {
  /** Short name given to --template / --grimoire: `commerce`. */
  id: string;
  /** The grimoire's id, its folder in the kons repository: `grimoire-commerce`. */
  grimoire: string;
  name: string;
  description: string;
  /** The site page that shows the grimoire's content: `/store`. */
  page: string;
  /** Text the sample content puts on that page (the end-to-end test looks for it). */
  sample: string[];
  /** Other pages of the site and the sample text on each, also checked end to end. */
  checks: { path: string; text: string[] }[];
  /** Shared site parts laid over the starter first: `wiki` is templates/_wiki/site. */
  include: string[];
  /** templates/<id> */
  dir: string;
}

const ID = /^[a-z][a-z0-9-]*$/;

export function templatesDir(): string {
  return join(cliRoot(), "templates");
}

/** Every grimoire template the CLI ships, by id. */
export function listGrimoireTemplates(root = templatesDir()): GrimoireTemplate[] {
  if (!existsSync(root)) return [];
  const out: GrimoireTemplate[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !ID.test(entry.name)) continue;
    const manifest = join(root, entry.name, "template.json");
    if (!existsSync(manifest)) continue;
    const t = JSON.parse(readFileSync(manifest, "utf8")) as Omit<GrimoireTemplate, "dir">;
    if (t.id !== entry.name || !ID.test(t.grimoire ?? "")) {
      throw new Error(`${manifest}: "id" must be the folder name and "grimoire" a grimoire id`);
    }
    // An include names a folder next to the templates (`wiki` → `_wiki`), never a path.
    if ((t.include ?? []).some((name) => !ID.test(name) || !existsSync(join(root, `_${name}`)))) {
      throw new Error(`${manifest}: each "include" must name a templates/_<name> folder`);
    }
    out.push({
      ...t,
      sample: t.sample ?? [],
      checks: t.checks ?? [],
      include: t.include ?? [],
      dir: join(root, entry.name),
    });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** `commerce` or `grimoire-commerce`; `null` when there is no such template. */
export function findGrimoireTemplate(name: string, root?: string): GrimoireTemplate | null {
  const id = name.replace(/^grimoire-/, "");
  return listGrimoireTemplates(root).find((t) => t.id === id) ?? null;
}

/** Lays the shared parts it includes, then the template's own site/, over the starter. */
export async function overlaySite(template: GrimoireTemplate, siteDir: string): Promise<void> {
  const parts = [
    ...template.include.map((name) => join(dirname(template.dir), `_${name}`, "site")),
    join(template.dir, "site"),
  ];
  for (const from of parts) {
    if (existsSync(from)) await cp(from, siteDir, { recursive: true, force: true });
  }
}

/** A Kitsuden checkout: the folder with apps/api and packages/core. */
export function isCheckout(dir: string): boolean {
  return (
    existsSync(join(dir, "apps", "api", "src", "index.ts")) &&
    existsSync(join(dir, "packages", "core"))
  );
}

/**
 * The checkout a template project runs against: --kitsuden, KITSUDEN_ROOT, a parent of
 * the current folder, or the checkout this CLI is part of. `null` when there is none.
 */
export function findCheckout(explicit?: string): string | null {
  if (explicit) return isCheckout(resolve(explicit)) ? resolve(explicit) : null;
  if (process.env.KITSUDEN_ROOT && isCheckout(resolve(process.env.KITSUDEN_ROOT))) {
    return resolve(process.env.KITSUDEN_ROOT);
  }
  for (const start of [process.cwd(), cliRoot()]) {
    let dir = resolve(start);
    for (let i = 0; i < 30; i++) {
      if (isCheckout(dir)) return dir;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return null;
}

export const KONS_REPOSITORY = "https://github.com/Kitsuden/kitsuden-kons.git";

/**
 * Where the grimoire's kons come from: --kons-from, KITSUDEN_KONS_SOURCE, a
 * kitsuden-kons folder next to the checkout, or the official repository (cloned
 * into the project by its setup). The same order as `kitsuden kon add`.
 */
export function konsSource(checkout: string, explicit?: string): string {
  const given = explicit || process.env.KITSUDEN_KONS_SOURCE;
  if (given) return existsSync(given) ? resolve(given) : given;
  const sibling = resolve(checkout, "..", "kitsuden-kons");
  if (existsSync(join(sibling, "kons"))) return sibling;
  return KONS_REPOSITORY;
}

const GIT_URL = /^(https:\/\/|git@)[A-Za-z0-9._\/:@-]+$/;

/**
 * The kons repository as a folder: `source` itself when it is one, otherwise a shallow
 * clone of it in `<project>/.kitsuden/kons`, where the project's own `setup` looks for it.
 * The grimoire is read from there, so a project is never made for a grimoire that is not
 * in the repository its kons will come from.
 */
export function konsFolder(source: string, projectPath: string): string {
  if (existsSync(join(source, "kons"))) return resolve(source);
  if (!GIT_URL.test(source)) {
    throw new Error(`${source} is neither a folder with kons/ nor a git URL`);
  }
  const dest = join(projectPath, ".kitsuden", "kons");
  mkdirSync(dirname(dest), { recursive: true });
  console.log(`→ git clone ${source}`);
  const r = spawnSync("git", ["clone", "--depth", "1", source, dest], {
    stdio: ["ignore", "inherit", "inherit"],
    shell: false,
  });
  if (r.status !== 0) throw new Error(`git clone ${source} failed`);
  return dest;
}

/** The grimoire's manifest in a folder of the kons repository. */
export function grimoireFile(konsDir: string, grimoire: string): string {
  return join(konsDir, "grimoires", grimoire, "grimoire.json");
}

/** The kons the grimoire turns on, from its grimoire.json in the kons repository. */
export function grimoireKons(konsDir: string, grimoire: string): string[] {
  const file = grimoireFile(konsDir, grimoire);
  if (!existsSync(file)) {
    throw new Error(
      `${grimoire} is not in ${join(konsDir, "grimoires")}. Grimoires live in the kons ` +
        "repository (they left the core): update that checkout, or pass --kons-from."
    );
  }
  const manifest = JSON.parse(readFileSync(file, "utf8")) as { kons?: unknown };
  const kons = Array.isArray(manifest.kons)
    ? manifest.kons.filter((k) => typeof k === "string")
    : [];
  if (kons.length === 0) throw new Error(`${grimoire}/grimoire.json lists no kons`);
  return kons as string[];
}
