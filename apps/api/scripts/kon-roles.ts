#!/usr/bin/env bun
/**
 * A Postgres role per kon: report and apply (docs/plans/kon-database-isolation.md, step 0)
 * ============================================================================
 *
 *   bun run scripts/kon-roles.ts report <kons dir> [--json]
 *       No database. For every kon in the directory: the tables its code names that are not its
 *       own and that its kon.json does not declare in `database.reads`. That is what its role
 *       would be refused. A static reading (lib/kon-roles.ts, `tablesNamedIn`).
 *
 *   bun run scripts/kon-roles.ts apply <kons dir> [--dry-run]
 *       Creates `kitsuden_kon_<short id>` for every kon and grants it its tables, their
 *       sequences and its declared reads. Only on a
 *       DISPOSABLE database: the name must contain "test". Nothing in the API uses these roles
 *       yet, so applying them changes what no request can do; the rule is there because this
 *       is step 0 and production is not where it is tried.
 *
 * `apply` connects with DATABASE_ADMIN_URL (or DATABASE_URL): creating roles needs CREATEROLE.
 * The application role that is made a member of each kon role is APP_DB_USER, or the user of
 * DATABASE_URL.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import {
  declaredTables,
  konGrantPlan,
  konReachReport,
  konRoleSql,
  konRolesProblem,
  tablesLeftBy,
  type KonGrantPlan,
  type KonManifestForRoles,
} from "../src/lib/kon-roles";

const API = resolve(import.meta.dir, "..");
// Migrations too: the installer runs them, not the kon's role.
const SKIPPED_DIRECTORIES = new Set([
  "migrations",
  "node_modules",
  "dist",
  "admin",
  "admin-src",
  "tests",
  "__tests__",
  "test",
  "fixtures",
]);

function fail(message: string): never {
  console.error(`kon-roles: ${message}`);
  process.exit(1);
}

function sourceFiles(directory: string, root = directory): { path: string; source: string }[] {
  const files: { path: string; source: string }[] = [];
  // The type comes with the listing: no separate check of a path that is read afterwards.
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const { name } = entry;
    const full = join(directory, name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(name)) files.push(...sourceFiles(full, root));
    } else if (/\.ts$/.test(name) && !/\.(test|spec|d)\.ts$/.test(name)) {
      files.push({
        path: relative(root, full).replaceAll("\\", "/"),
        source: readFileSync(full, "utf8"),
      });
    }
  }
  return files;
}

/** The tables a directory of migrations leaves, applied in file order. */
function tablesCreatedIn(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return tablesLeftBy(
    readdirSync(directory)
      .filter((name) => name.endsWith(".sql"))
      .sort()
      .map((name) => readFileSync(join(directory, name), "utf8"))
  );
}

interface LoadedKon {
  directory: string;
  manifest: KonManifestForRoles;
  plan: KonGrantPlan;
}

function loadKons(konsDirectory: string): { kons: LoadedKon[]; problems: string[] } {
  if (!existsSync(konsDirectory)) fail(`"${konsDirectory}" does not exist`);
  const kons: LoadedKon[] = [];
  const problems: string[] = [];
  for (const name of readdirSync(konsDirectory).sort()) {
    const directory = join(konsDirectory, name);
    const file = join(directory, "kon.json");
    if (!existsSync(file)) continue;
    const manifest = JSON.parse(readFileSync(file, "utf8")) as KonManifestForRoles;
    const problem = konRolesProblem(manifest);
    if (problem) problems.push(`${name}: ${problem}`);
    else kons.push({ directory, manifest, plan: konGrantPlan(manifest) });
  }
  return { kons, problems };
}

/** Every known table and its owner. A table two kons declare stays with the first. */
function tableOwners(kons: LoadedKon[]): Map<string, string> {
  const owners = new Map<string, string>();
  for (const table of [
    ...tablesCreatedIn(join(API, "drizzle")),
    ...tablesCreatedIn(join(API, "src", "db", "migrations")),
  ]) {
    owners.set(table, "core");
  }
  for (const kon of kons) {
    const created = tablesCreatedIn(join(kon.directory, "migrations"));
    for (const table of [...declaredTables(kon.manifest), ...created]) {
      if (owners.get(table) === "core" || !owners.has(table)) owners.set(table, kon.plan.konId);
    }
  }
  return owners;
}

function report(konsDirectory: string, asJson: boolean) {
  const { kons, problems } = loadKons(konsDirectory);
  const owners = tableOwners(kons);
  const reports = kons.map((kon) => {
    // A table the kon creates and forgot to list in `tables` is still its own.
    const created = tablesCreatedIn(join(kon.directory, "migrations")).filter(
      (table) => owners.get(table) === kon.plan.konId
    );
    const plan = { ...kon.plan, own: [...new Set([...kon.plan.own, ...created])] };
    return {
      ...konReachReport(plan, sourceFiles(kon.directory), owners),
      createdNotDeclared: created.filter((table) => !kon.plan.own.includes(table)),
    };
  });

  if (asJson) {
    console.log(JSON.stringify({ problems, kons: reports }, null, 2));
    return;
  }
  const clean = reports.filter((r) => r.undeclared.length === 0);
  console.log(`${reports.length} kons, ${clean.length} reach only their own tables.\n`);
  for (const r of reports) {
    if (r.undeclared.length === 0 && r.createdNotDeclared.length === 0) continue;
    console.log(`${r.konId}  (${r.role}; ${r.own} own tables; ${r.systemCalls} files as system)`);
    for (const entry of r.undeclared) {
      console.log(`  ${entry.table}  [${entry.owner}]  ${entry.files.slice(0, 3).join(", ")}`);
    }
    if (r.createdNotDeclared.length) {
      console.log(`  creates, not in "tables": ${r.createdNotDeclared.join(", ")}`);
    }
    console.log("");
  }
  for (const problem of problems) console.log(`cannot plan ${problem}`);
}

async function apply(konsDirectory: string, dryRun: boolean) {
  const url = process.env.DATABASE_ADMIN_URL || process.env.DATABASE_URL;
  if (!url) fail("DATABASE_ADMIN_URL or DATABASE_URL is required");
  const parsed = new URL(url);
  // The reason names no value: it ends up on a console.
  if (!/test/i.test(parsed.pathname) || /prod/i.test(parsed.pathname)) {
    fail('step 0 runs on a disposable database: its name must contain "test"');
  }
  if (parsed.port === "5432") fail("port 5432 is not where a disposable database lives");

  const appRole =
    process.env.APP_DB_USER ||
    decodeURIComponent(new URL(process.env.DATABASE_URL || url).username);
  const { kons, problems } = loadKons(konsDirectory);
  for (const problem of problems) console.warn(`kon-roles: skipped ${problem}`);

  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const existing = new Set(
      (
        await client.query<{ tablename: string }>(
          "SELECT tablename FROM pg_tables WHERE schemaname = 'public'"
        )
      ).rows.map((row) => row.tablename)
    );
    let statements = 0;
    for (const kon of kons) {
      const own = kon.plan.own.filter((table) => existing.has(table));
      const sequences = (
        await client.query<{ name: string }>(
          `SELECT s.relname AS name
             FROM pg_class s
             JOIN pg_depend d ON d.objid = s.oid AND d.deptype IN ('a', 'i')
             JOIN pg_class t ON t.oid = d.refobjid
             JOIN pg_namespace n ON n.oid = t.relnamespace
            WHERE s.relkind = 'S' AND n.nspname = 'public' AND t.relname = ANY($1)`,
          [own]
        )
      ).rows.map((row) => row.name);
      const referenced = (
        await client.query<{ name: string }>(
          `SELECT DISTINCT target.relname AS name
             FROM pg_constraint c
             JOIN pg_class source ON source.oid = c.conrelid
             JOIN pg_class target ON target.oid = c.confrelid
             JOIN pg_namespace n ON n.oid = source.relnamespace
            WHERE c.contype = 'f' AND n.nspname = 'public'
              AND source.relname = ANY($1) AND NOT (target.relname = ANY($1))`,
          [own]
        )
      ).rows.map((row) => row.name);

      const readable = new Set(kon.plan.reads.map((read) => read.table));
      const pointedAt = referenced.filter((table) => !readable.has(table));
      const sql = konRoleSql(kon.plan, { appRole, existingTables: existing, sequences });
      statements += sql.length;
      if (dryRun) {
        console.log(`-- ${kon.plan.konId}\n${sql.join(";\n")};\n`);
        continue;
      }
      await client.query("BEGIN");
      try {
        for (const statement of sql) await client.query(statement);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`${kon.plan.konId}: ${error instanceof Error ? error.message : error}`);
      }
      console.log(
        `${kon.plan.role}: ${own.length} tables, ${sequences.length} sequences, ` +
          `${kon.plan.reads.length} declared reads` +
          // A reference works without a read; a join on it would not.
          (pointedAt.length ? `; points at, cannot read: ${pointedAt.join(", ")}` : "")
      );
    }
    console.log(
      `kon-roles: ${kons.length} roles, ${statements} statements${dryRun ? " (dry run)" : ""}.`
    );
  } finally {
    await client.end();
  }
}

const [command, directory, ...flags] = process.argv.slice(2);
if (!directory || !["report", "apply"].includes(command ?? "")) {
  fail("usage: kon-roles.ts report <kons dir> [--json] | apply <kons dir> [--dry-run]");
}
if (command === "report") report(resolve(directory), flags.includes("--json"));
else await apply(resolve(directory), flags.includes("--dry-run"));
