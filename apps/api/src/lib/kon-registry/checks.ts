/**
 * What a kon must meet to be installed from the panel, checked on its verified, staged copy
 * ============================================================================
 *
 * Each check returns the reason it refuses, in words an administrator can act on, or nothing.
 * None of them runs the kon's code: the plan step only reads files (docs/kons/one-click-install.md,
 * "Refusals at the plan step").
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

import { isRemoteKonFolder, konMountPathProblem } from "../installed-kons";
import { readSqlFile } from "../sql-file";

import { satisfies, sharedNames, thirdPartyNpm, validRange } from "./registry-code";

export interface NpmDependency {
  name: string;
  range: string;
  /** The version the image has, if it has one. */
  found: string | null;
  ok: boolean;
}

/** Read a JSON file, or `null`. */
function json(path: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * The version of `name` that resolves from `fromDir`, walking up through `node_modules` as the
 * runtime will. A package whose `exports` hide `package.json` is found through its entry point.
 */
export function resolvedVersion(name: string, fromDir: string): string | null {
  const req = createRequire(join(fromDir, "package.json"));
  try {
    const v = json(req.resolve(`${name}/package.json`))?.version;
    if (typeof v === "string") return v;
  } catch {
    // exports without ./package.json: try the entry point
  }
  let entry: string;
  try {
    entry = req.resolve(name);
  } catch {
    return null;
  }
  let dir = dirname(entry);
  for (let i = 0; i < 12; i++) {
    const pkg = json(join(dir, "package.json"));
    if (pkg?.name === name && typeof pkg.version === "string") return pkg.version;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/**
 * The kon's npm dependencies, each checked against what the API already has. The API never
 * runs npm or pnpm: a package the image lacks, or has at a version outside the kon's range,
 * means an image build (`@kitsuden/*` are the host's own and always count as present).
 */
export function npmDependencies(konDir: string): NpmDependency[] {
  return resolvedNpm(thirdPartyNpm(json(join(konDir, "package.json"))), konDir);
}

/** `dir`, or the closest folder above it that exists. */
export function existingFolder(dir: string): string {
  let at = resolve(dir);
  while (!existsSync(at) && dirname(at) !== at) at = dirname(at);
  return at;
}

/**
 * Packages `{name: range}` against what resolves from `fromDir`, which need not exist yet: the
 * catalog asks for kons that are not unpacked. Then the closest folder above it is asked, with the
 * same answer, since resolution walks up from there.
 *
 * It must not ask from a folder that is not there. Under Bun 1.4, after the catalog did, the kon
 * installed next could not be imported in that process («Cannot find package '@kitsuden/kon-sdk'»)
 * and stayed switched off until a restart.
 */
export function resolvedNpm(deps: Record<string, string>, fromDir: string): NpmDependency[] {
  const from = existingFolder(fromDir);
  const out: NpmDependency[] = [];
  for (const [name, range] of Object.entries(deps)) {
    const found = resolvedVersion(name, from);
    const ok = Boolean(found) && validRange(range) && satisfies(found!, range);
    out.push({ name, range, found, ok });
  }
  return out;
}

/**
 * Statements PostgreSQL will not run inside a transaction block, or that end the transaction
 * the install wraps around every migration: the install could not roll them back.
 */
const NOT_IN_A_TRANSACTION: { pattern: RegExp; what: string }[] = [
  { pattern: /\bCONCURRENTLY\b/i, what: "CONCURRENTLY" },
  { pattern: /^\s*VACUUM\b/i, what: "VACUUM" },
  { pattern: /^\s*ALTER\s+SYSTEM\b/i, what: "ALTER SYSTEM" },
  { pattern: /^\s*(CREATE|DROP)\s+DATABASE\b/i, what: "CREATE/DROP DATABASE" },
  { pattern: /^\s*(CREATE|DROP)\s+TABLESPACE\b/i, what: "CREATE/DROP TABLESPACE" },
  {
    pattern: /^\s*(BEGIN|COMMIT|ROLLBACK|START\s+TRANSACTION|END|SAVEPOINT|RELEASE)\b/i,
    what: "a transaction command",
  },
];

/** Strip `--` and block comments so a word in a comment does not count. */
export function withoutComments(statement: string): string {
  return statement.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
}

/** The kon's migration files, in order, under the names the history records them. */
export function konMigrationFiles(konId: string, konDir: string) {
  const dir = join(konDir, "migrations");
  if (!existsSync(dir) || isRemoteKonFolder(konDir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => {
      if (!/^\d{4}_/.test(f)) {
        throw new Error(`${konId}/migrations/${f} has no 4-digit numeric prefix`);
      }
      return readSqlFile(join(dir, f), `${konId}/${f}`);
    });
}

/** The first statement of the kon's migrations that cannot run inside the install transaction. */
export function migrationProblem(konId: string, konDir: string): string | null {
  for (const file of konMigrationFiles(konId, konDir)) {
    for (const [i, statement] of file.statements.entries()) {
      // A `DO $$ … $$` body may say BEGIN/END: it is one statement and runs inside the transaction.
      const text = withoutComments(statement);
      if (/^\s*DO\b/i.test(text)) continue;
      for (const { pattern, what } of NOT_IN_A_TRANSACTION) {
        if (pattern.test(text)) {
          return (
            `${file.name}, statement ${i + 1}: ${what} cannot run inside the transaction that ` +
            `lets the install roll back. Install this kon with \`kitsuden kon add\`.`
          );
        }
      }
    }
  }
  return null;
}

/**
 * Why a kon is mounted at the next restart and not at once, or `null` when it mounts at once: it
 * claims names that lib/kon-declarations.ts settles across every installed kon at startup.
 */
export function restartReason(manifest: Record<string, unknown> | null): string | null {
  return restartReasonFor(sharedNames(manifest));
}

export function restartReasonFor(claimed: string[]): string | null {
  return claimed.length
    ? `its kon.json claims names shared with other kons (${claimed.join(", ")}), which are settled at startup`
    : null;
}

/** The kons a manifest depends on (`dependencies.kons`, as an array or an `{id: range}` object). */
export function konDependenciesOf(manifest: Record<string, unknown> | null): string[] {
  const kons = (manifest?.dependencies as { kons?: unknown } | undefined)?.kons;
  if (Array.isArray(kons)) return kons.filter((x): x is string => typeof x === "string");
  return kons && typeof kons === "object" ? Object.keys(kons) : [];
}

/** Where the kon will answer: `mount.path` of its kon.json, else `/api/custom/<id>` (as at startup). */
export function plannedMount(id: string, manifest: Record<string, unknown> | null): string {
  const mount = (manifest?.mount as { path?: unknown } | undefined)?.path;
  return typeof mount === "string" && mount ? mount.replace(/\/+$/, "") : `/api/custom/${id}`;
}

/** Does a mount collide with a route already taken? `taken` are mounts and route paths. */
export function mountProblem(id: string, mount: string, taken: Iterable<string>): string | null {
  const shape = konMountPathProblem(id, mount);
  if (shape) return shape;
  for (const raw of taken) {
    const route = raw.replace(/\/\*$/, "").replace(/\/+$/, "");
    if (!route || route === "/api" || route === "*" || route === "/*") continue;
    if (route === mount || route.startsWith(`${mount}/`) || mount.startsWith(`${route}/`)) {
      return `its mount ${mount} overlaps ${raw}, which is already served.`;
    }
  }
  return null;
}

/**
 * Kons ship TypeScript source. Bun loads it as is; under Node (the `build:node` image) only a
 * kon that ships `index.js` can load.
 */
export function runtimeProblem(
  konDir: string,
  bun = Boolean((globalThis as { Bun?: unknown }).Bun)
): string | null {
  if (bun) return null;
  if (existsSync(join(konDir, "index.js"))) return null;
  return "this API runs under Node, and the kon ships TypeScript source only Bun loads without a build. Install it with `kitsuden kon add` and rebuild.";
}
