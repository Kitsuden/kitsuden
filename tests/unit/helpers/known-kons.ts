/**
 * Which kons exist for the core guards
 * ============================================================================
 *
 * Kons live in the kitsuden-kons repo and are installed in packages/kons/<kon>/
 * (`kitsuden kon add`). The core kon guards check what is INSTALLED; in
 * a clean clone nothing is installed and those that only assert «there are kons
 * to review» are skipped (the same guards run over all the kons in
 * kitsuden-kons, tests/guards).
 *
 * To check that a kon NAME exists (grimoires, panel links) without
 * having it installed, a checkout of kitsuden-kons is consulted: the one `KITSUDEN_KONS_DIR` names,
 * or else the sibling ../kitsuden-kons when it is a git checkout with commits. A folder that merely
 * carries the name (an old copy, a `git init` with nothing in it) said kon-lore and kon-vlkr did not
 * exist on 2026-12-21, so it is not trusted: without a checkout the answer is `unknown`.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..", "..");

function idsIn(dir: string): Set<string> {
  const ids = new Set<string>();
  if (!existsSync(dir)) return ids;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    for (const f of ["kon.json", "package.json"]) {
      const p = join(dir, e.name, f);
      if (!existsSync(p)) continue;
      try {
        const j = JSON.parse(readFileSync(p, "utf8"));
        const id = f === "kon.json" ? j.id : j.kitsuden?.id;
        if (typeof id === "string") ids.add(id);
        if (f === "kon.json" && typeof id === "string") break;
      } catch {
        // unreadable manifest: the manifest guards report it
      }
    }
  }
  return ids;
}

/** Installed kons (copies in packages/kons) and core modules (packages/core). */
export const INSTALLED_KONS = new Set([
  ...idsIn(join(ROOT, "packages", "kons")),
  ...idsIn(join(ROOT, "packages", "core")),
]);

/** Is any kon installed besides the core ones? */
export const HAS_INSTALLED_KONS = idsIn(join(ROOT, "packages", "kons")).size > 0;

/**
 * How many kons `kitsuden.kons.json` declares AND have their folder in packages/kons.
 *
 * The guards that ask «are there kons to review?» used to expect more than 20: true when
 * all of kitsuden-kons was installed, false with any partial install (15 kons failed five
 * guards that had nothing wrong). Comparing with what is declared still catches a broken
 * discovery, which is what those checks are for, whatever the number installed.
 */
export const DECLARED_INSTALLED_KONS: number = (() => {
  const file = join(ROOT, "kitsuden.kons.json");
  if (!existsSync(file)) return 0;
  try {
    const kons = JSON.parse(readFileSync(file, "utf8"))?.kons ?? {};
    return Object.keys(kons).filter((id) => existsSync(join(ROOT, "packages", "kons", id))).length;
  } catch {
    return 0;
  }
})();

/** The floor for «there are kons to review»: every declared kon, and at least one. */
export const MIN_KONS_TO_REVIEW = Math.max(1, DECLARED_INSTALLED_KONS);

/** Is `dir` a git checkout with at least one commit? */
function isCheckout(dir: string): boolean {
  try {
    execFileSync("git", ["-C", dir, "rev-parse", "--verify", "--quiet", "HEAD"], {
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * The kons folder to consult, or `null` if there is none to trust. `KITSUDEN_KONS_DIR` may name the
 * repository (as docker-compose reads it) or its `kons` folder (as scripts/security/aig.mjs does).
 */
function konsFolder(): string | null {
  const named = process.env.KITSUDEN_KONS_DIR;
  if (named) {
    if (existsSync(join(named, "kons"))) return join(named, "kons");
    return idsIn(named).size > 0 ? named : null;
  }
  const sibling = join(ROOT, "..", "kitsuden-kons");
  return existsSync(join(sibling, "kons")) && isCheckout(sibling) ? join(sibling, "kons") : null;
}

const KONS_FOLDER = konsFolder();

/** The kons of the kitsuden-kons checkout, or `null` if there is none to trust. */
export const SIBLING_REPO_KONS: Set<string> | null = KONS_FOLDER ? idsIn(KONS_FOLDER) : null;

/**
 * Is this id a kon that exists? Installed or core: yes. Otherwise the
 * sibling repo says so; without it there is no way to know and it is taken as good (`unknown`).
 */
export function konStatus(id: string): "exists" | "does-not-exist" | "unknown" {
  if (INSTALLED_KONS.has(id)) return "exists";
  if (SIBLING_REPO_KONS) return SIBLING_REPO_KONS.has(id) ? "exists" : "does-not-exist";
  return "unknown";
}
