/**
 * Hot migrations of a kon
 * ============================================================================
 *
 * ── THE FAILURE THIS REPLACES ──────────────────────────────────────────────
 *
 * Activating a kon from the panel NEVER created a table. Not once.
 *
 * `runKonMigrations` looked for exactly one file: `migrations/init.sql`.
 * No kon in the repo is named that — they all use `0000_initial.sql`,
 * `0001_members.sql`, `0003_diagrams.sql`. The function found nothing, exited
 * without a sound, and its caller marked the kon as enabled anyway:
 *
 *     try { await runModuleMigrations(key); }
 *     catch (err) { console.error(...); }        // ← and carried on
 *     await db.update(modules).set({ enabled: true });
 *
 * The result measured in the database: five kons with `enabled = true` and ZERO of their
 * tables. Academy declared eleven and none existed. From the panel this
 * looked like "No fields available" and like a 500 on every screen of the kon — never
 * like "this is not installed", which is what was really happening.
 *
 * ── A SINGLE IMPLEMENTATION ────────────────────────────────────────────────
 *
 * There were two ways to "apply a kon's migrations": this one and the one in the
 * startup runner (`scripts/migrate.ts`). Only one was exercised, and the other
 * rotted without anything noticing.
 *
 * Now both share discovery, chunking (`readSqlFile`) and the
 * history (`kitsuden_migrations`), and with the SAME name per file
 * —`kon-booking/0000_initial.sql`—, so neither re-applies what the
 * other did.
 *
 * ── WHY A SEPARATE CONNECTION IS NEEDED ────────────────────────────────────
 *
 * The API connects as `kitsuden_app`, a role WITHOUT the CREATE privilege on the
 * schema. This is deliberate: it is what makes RLS actually apply (Postgres
 * skips policies for a superuser). A `CREATE TABLE` with that role
 * fails, and it must fail.
 *
 * That is why migrations are applied over their own connection, opened and
 * closed within the same operation: the LIMITED DDL role (`DATABASE_DDL_URL`)
 * if it exists, otherwise the admin one (see lib/ddl-connection.ts: since
 * then the production image no longer leaves the superuser to the API). If neither is defined, the normal connection is tried and the
 * permission error is propagated with an explanation instead of turning into a
 * half-installed kon.
 */

import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import { db } from "../db";

import {
  HINT_WITHOUT_DDL,
  ddlConnectionConfigured,
  type DdlConnectionType,
} from "./ddl-connection";
import { installedKon, isRemoteKonFolder, konRoute } from "./installed-kons";
import { touchedObject } from "./kon-registry/ownership";
import { adoptRenamed, type AppliedRow } from "./migration-history";
import { withMigrationLock } from "./migration-lock";
import { readSqlFile, type SqlFile } from "./sql-file";

/** Core agent SQL functions (see the file): before a kon's. */
const AGENT_FUNCTIONS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../db/agent-functions.sql"
);

const { Pool } = pg;

/** Minimal executor: works for both the app connection and an admin one. */
interface Executor {
  execute(query: ReturnType<typeof sql.raw>): Promise<unknown>;
}

export interface MigrationResult {
  konId: string;
  /** Files applied in this call. */
  applied: string[];
  /** Files that were already in the history. */
  alreadyWere: string[];
  /** Tables the manifest declares that still do not exist after migrating. */
  missingTables: string[];
  /** Which role they were applied with. For the diagnostic message. */
  connection: DdlConnectionType;
}

/**
 * Monorepo root: the folder that contains `packages/kons`.
 *
 * ── WHY LEVELS ARE NOT COUNTED ─────────────────────────────────────────────
 *
 * This used `resolve(dirname(…), "..", "..", "..", "..")`, four levels
 * up from `apps/api/src/lib`. And in development it is exact.
 *
 * In PRODUCTION it is not: the image runs `dist/index.js`, a single bundled
 * file. From `/app/apps/api/dist`, four levels up is `/`, so
 * it looked for migrations in `/packages/kons/<kon>/migrations` — a path
 * that does not exist. The result was this message, with the file right in front of it:
 *
 *     'kon-character-builder' has no migration files, so nothing creates its tables
 *
 * And it was a lie: `0001_builder.sql` was in the repo AND inside the image.
 * It was simply looking where it was not. A failure that ONLY shows up compiled,
 * which is the worst kind: in development everything works and the kon cannot be activated
 * exactly where it matters.
 *
 * ── HOW IT IS RESOLVED NOW ─────────────────────────────────────────────────
 *
 * It walks up from two starting points —the module itself and the working
 * directory— until it finds a folder that contains `packages/kons`. That works
 * the same from source, from a bundle at any depth and from a
 * script launched in a subdirectory, because it assumes nothing about the shape of the
 * tree: it checks.
 *
 * `fileURLToPath(import.meta.url)` and not `import.meta.dir`: the latter is Bun-specific
 * and under Node it is `undefined`.
 */
let cacheRoot: string | null = null;

function repoRoot(): string {
  if (cacheRoot) return cacheRoot;

  const marker = (dir: string) => existsSync(join(dir, "packages", "kons"));

  const matches = [dirname(fileURLToPath(import.meta.url)), process.cwd()];

  for (const match of matches) {
    let dir = resolve(match);
    // The ceiling is the system root: `dirname("/")` returns `"/"`.
    for (let i = 0; i < 30; i++) {
      if (marker(dir)) {
        cacheRoot = dir;
        return dir;
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }

  /**
   * Without a marker no path is invented: the working directory is returned,
   * which is what the kon loader uses and what was correct in the
   * container. And `migrationsDir` will return `null`, which the caller
   * already knows how to tell apart from "there are migrations and they failed".
   */
  cacheRoot = process.cwd();
  return cacheRoot;
}

/** For tests: forget the cached root. */
export function cleanRootCache(): void {
  cacheRoot = null;
}

/**
 * Migrations folder of a kon.
 *
 * Accepts the id with and without the `kon-` prefix because manifests are not
 * consistent: `kon.json` declares `"id": "kon-games"` but the `modules` table
 * stores `games` for that same kon.
 */
export function migrationsDir(konId: string, installPath?: string): string | null {
  // Without an explicit path, that of the INSTALLED kon (kitsuden.kons.json /
  // KITSUDEN_KONS), which may be in packages/kons, in node_modules or linked
  // from another repo. The two in packages/kons remain as a fallback.
  // Core ones (packages/core) are migrated by the runner under its own name
  // in the history (`core-<package>/…`): they are not touched here.
  if (!installPath && installedKon(konId)?.source === "core") return null;
  const installed = installPath ?? konRoute(konId);
  const candidates = installed
    ? [join(installed, "migrations")]
    : [
        join(repoRoot(), "packages", "kons", konId, "migrations"),
        join(repoRoot(), "packages", "kons", `kon-${konId}`, "migrations"),
      ];

  // A remote kon's SQL is not run either: its data lives in its own service.
  return candidates.find((c) => existsSync(c) && !isRemoteKonFolder(dirname(c))) ?? null;
}

/**
 * A kon's `.sql` files, in order and with the name they go into the history under.
 *
 * The 4-digit numeric prefix is mandatory, same as in the startup
 * runner: without it the order would be whatever `readdir` gives, which is not an order.
 */
export function migrationsOf(konId: string, installPath?: string): SqlFile[] {
  const dir = migrationsDir(konId, installPath);
  if (!dir) return [];

  // The name in the history ALWAYS uses the real folder, not the id, so that it
  // matches what `scripts/migrate.ts` writes.
  const dirName = dir.split(/[\\/]/).at(-2)!;

  return readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => {
      if (!/^\d{4}_/.test(f)) {
        throw new Error(
          `${dirName}/${f} has no 4-digit numeric prefix. Without it, the ` +
            `apply order would be arbitrary and not reproducible.`
        );
      }
      return readSqlFile(join(dir, f), `${dirName}/${f}`);
    });
}

async function createHistoryTable(executor: Executor): Promise<void> {
  await executor.execute(
    sql.raw(`
      CREATE TABLE IF NOT EXISTS kitsuden_migrations (
        name        TEXT PRIMARY KEY,
        checksum    TEXT NOT NULL,
        applied_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        duration_ms INTEGER,
        baselined   BOOLEAN NOT NULL DEFAULT false
      )
    `)
  );
}

async function alreadyApplied(executor: Executor): Promise<Map<string, AppliedRow>> {
  const res = (await executor.execute(
    sql.raw(`SELECT name, checksum FROM kitsuden_migrations`)
  )) as unknown as { rows?: AppliedRow[] } | AppliedRow[];
  const rows = Array.isArray(res) ? res : (res.rows ?? []);
  return new Map(rows.map((f) => [f.name, f]));
}

/**
 * Which tables of this list already exist?
 *
 * It is queried with the NORMAL connection on purpose: what matters is whether the API
 * —with its role— can see the table. A table created by the admin and without
 * permissions for `kitsuden_app` is as broken as one that does not exist, and this is
 * the only place where that difference is noticed before the user sees it.
 */
export async function existingTables(names: string[]): Promise<Set<string>> {
  if (names.length === 0) return new Set();

  const list = names.map((n) => `'${n.replace(/'/g, "''")}'`).join(",");
  const res = (await db.execute(
    sql.raw(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name IN (${list})`
    )
  )) as unknown as { rows?: { table_name: string }[] } | { table_name: string }[];
  const rows = Array.isArray(res) ? res : (res.rows ?? []);
  return new Set(rows.map((f) => f.table_name));
}

/**
 * Opens an admin connection if the environment offers one.
 *
 * Also returns how to close it: leaving a pool open for each kon installation
 * exhausts the server's connections, and the symptom would appear much later
 * and elsewhere.
 */
function connectionToMigrate(): {
  executor: Executor;
  close: () => Promise<void>;
  type: DdlConnectionType;
} {
  // Limited DDL role before superuser: see lib/ddl-connection.ts.
  const configured = ddlConnectionConfigured();

  if (!configured) {
    return { executor: db as unknown as Executor, close: async () => {}, type: "app" };
  }

  const pool = new Pool({ connectionString: configured.url, max: 1 });
  const connection = drizzle(pool);
  return {
    executor: connection as unknown as Executor,
    close: () => pool.end(),
    type: configured.type,
  };
}

/**
 * Explains a "permission denied" instead of leaving it bare.
 *
 * It lives apart because the first version put this hint ONLY inside the statement
 * loop, and the most likely failure happens BEFORE: creating the history
 * table. Without `DATABASE_ADMIN_URL`, activating a kon returned
 *
 *     Failed query: CREATE TABLE IF NOT EXISTS kitsuden_migrations (…)
 *
 * which is technically noisy and says nothing: neither what is missing nor what to do. An
 * error with no way out is almost as costly as a silent failure.
 */
function withDiagnosis(e: unknown, type: DdlConnectionType, context: string): Error {
  /**
   * The REAL reason is in `cause`, not in `message`.
   *
   * Drizzle wraps the Postgres error and its `message` is just
   * `Failed query: CREATE TABLE …` — the `permission denied for schema public`
   * and the `42501` code live in `cause`. Looking for the hint only in
   * `message` found nothing and the diagnostic never showed up, which is
   * how this was discovered.
   */
  const causa = (e as { cause?: { message?: string; code?: string } })?.cause;
  const detail = e instanceof Error ? e.message : String(e);
  const reason = [detail, causa?.message].filter(Boolean).join(" — ");
  const code = causa?.code ?? (e as { code?: string })?.code;

  const withoutPermission = code === "42501" || /permission denied|must be owner/i.test(reason);
  const hint = !withoutPermission
    ? ""
    : type === "app"
      ? HINT_WITHOUT_DDL
      : type === "ddl"
        ? `\n\n  The limited DDL role (DATABASE_DDL_URL) only creates new objects: this` +
          `\n  migration touches something that is not its own (a core table, an extension).` +
          `\n  Apply it with the admin account, outside the API process:` +
          `\n\n      bun run scripts/migrate.ts --kon <id>   (or restart the container)\n`
        : "";

  return new Error(`${context}\n  ${reason}${hint}`);
}

/**
 * Applies a kon's pending migrations.
 *
 * Throws if any fails. The caller must NOT swallow that error: a kon whose
 * migrations failed is not installed, and marking it as enabled produces
 * exactly the state that motivated this file.
 */
export async function applyKonMigrations(
  konId: string,
  options: { installPath?: string; declaredTables?: string[] } = {}
): Promise<MigrationResult> {
  const files = migrationsOf(konId, options.installPath);
  // One migration at a time across replicas and the startup runner (lib/migration-lock.ts): the
  // history is read after the lock, so a file another replica just applied is not run again.
  return withMigrationLock(() => applyLocked(konId, files, options));
}

async function applyLocked(
  konId: string,
  files: ReturnType<typeof migrationsOf>,
  options: { installPath?: string; declaredTables?: string[] }
): Promise<MigrationResult> {
  const { executor, close, type: type } = connectionToMigrate();

  const applied: string[] = [];
  const alreadyWere: string[] = [];

  try {
    let history: Map<string, AppliedRow>;
    try {
      await createHistoryTable(executor);
      history = await alreadyApplied(executor);
      // A file renamed after being applied (its folder's `history.json`) is not run again: its
      // history row takes the new name, the same as the startup runner does.
      await adoptRenamed(files, history, (q) => executor.execute(q as ReturnType<typeof sql.raw>));
    } catch (e) {
      throw withDiagnosis(
        e,
        type,
        `Could not prepare the migration history to install '${konId}'.`
      );
    }

    let readyFunctions = false;
    for (const f of files) {
      if (history.has(f.name)) {
        alreadyWere.push(f.name);
        continue;
      }

      // The core agent functions, before the first migration of the
      // kon being applied: its policies may use them.
      // With the limited DDL role they are not redone: startup creates them (migrate.ts,
      // superuser) and their owner is someone else; a CREATE OR REPLACE would give "must be owner".
      if (!readyFunctions && type !== "ddl") {
        for (const stmt of readSqlFile(AGENT_FUNCTIONS, "agent-functions.sql").statements) {
          try {
            await executor.execute(sql.raw(stmt));
          } catch (e) {
            throw withDiagnosis(e, type, `agent-functions.sql failed before migrating '${konId}'`);
          }
        }
        readyFunctions = true;
      }

      const t0 = Date.now();
      for (const [i, stmt] of f.statements.entries()) {
        try {
          await executor.execute(sql.raw(stmt));
        } catch (e) {
          const first = stmt.split("\n")[0]!.slice(0, 90);
          throw withDiagnosis(
            e,
            type,
            `${f.name} failed at statement ${i + 1}/${f.statements.length}\n  ${first}…`
          );
        }
      }

      await executor.execute(
        sql.raw(
          `INSERT INTO kitsuden_migrations (name, checksum, duration_ms)
             VALUES ('${f.name}', '${f.checksum}', ${Date.now() - t0})
           ON CONFLICT (name) DO UPDATE SET checksum = EXCLUDED.checksum`
        )
      );
      applied.push(f.name);
    }
  } finally {
    await close();
  }

  // Migrating without error does not guarantee the kon has its tables: it may bring no
  // migrations, or incomplete ones. It is checked against what the
  // manifest declares, which is the only explicit promise the kon makes.
  const declaredMany = options.declaredTables ?? [];
  const exist = await existingTables(declaredMany);
  const missingTables = declaredMany.filter((t) => !exist.has(t));

  return { konId, applied, alreadyWere, missingTables, connection: type };
}

/**
 * The first statement of these migrations that needs to own an object belonging to another account,
 * or `null`. Asked on the connection that would apply them (a superuser owns everything), and only
 * of the files the history does not have. See lib/kon-registry/ownership.ts.
 */
export async function migrationOwnershipProblem(
  files: SqlFile[]
): Promise<{ message: string; object: string } | null> {
  const candidates = files.flatMap((f) =>
    f.statements.flatMap((stmt, i) => {
      const object = touchedObject(stmt);
      return object ? [{ file: f.name, statement: i + 1, object }] : [];
    })
  );
  if (candidates.length === 0) return null;

  const { executor, close } = connectionToMigrate();
  const rowsOf = async <T>(query: ReturnType<typeof sql>): Promise<T[]> => {
    const res = (await executor.execute(query as ReturnType<typeof sql.raw>)) as
      { rows?: T[] } | T[];
    return Array.isArray(res) ? res : (res.rows ?? []);
  };
  try {
    const [history] = await rowsOf<{ there: boolean }>(
      sql`SELECT to_regclass('kitsuden_migrations') IS NOT NULL AS there`
    );
    const applied = history?.there ? await alreadyApplied(executor) : new Map<string, AppliedRow>();
    const asked = new Map<string, boolean>();
    for (const { file, statement, object } of candidates) {
      if (applied.has(file)) continue;
      const key = `${object.kind} ${object.name} ${object.args ?? ""}`;
      let foreign = asked.get(key);
      if (foreign === undefined) {
        const [row] = await rowsOf<{ foreign: boolean }>(
          object.kind === "function"
            ? sql`SELECT EXISTS (
                    SELECT 1 FROM pg_proc p
                     WHERE p.proname = (parse_ident(${object.name}))[array_length(parse_ident(${object.name}), 1)]
                       AND p.pronargs = ${object.args ?? 0}
                       AND pg_function_is_visible(p.oid)
                       AND p.pronamespace <> 'pg_catalog'::regnamespace
                       AND NOT pg_has_role(current_user, p.proowner, 'USAGE')) AS foreign`
            : object.kind === "type"
              ? sql`SELECT EXISTS (
                    SELECT 1 FROM pg_type t
                     WHERE t.oid = to_regtype(${object.name})
                       AND NOT pg_has_role(current_user, t.typowner, 'USAGE')) AS foreign`
              : sql`SELECT EXISTS (
                    SELECT 1 FROM pg_class c
                     WHERE c.oid = to_regclass(${object.name})
                       AND NOT pg_has_role(current_user, c.relowner, 'USAGE')
                       AND NOT (${object.kind === "trigger"} AND has_table_privilege(c.oid, 'TRIGGER'))) AS foreign`
        );
        foreign = row?.foreign ?? false;
        asked.set(key, foreign);
      }
      if (foreign) {
        const what = `${object.kind === "trigger" ? "table" : object.kind} ${object.name}`;
        return {
          object: object.name,
          message:
            `${file}, statement ${statement}: changes the ${what}, which already exists and belongs ` +
            `to another database account, so the limited one a panel install uses cannot. Install ` +
            `this kon with \`kitsuden kon add\`: its migrations then run at startup.`,
        };
      }
    }
    return null;
  } finally {
    await close();
  }
}

/**
 * Applies the migrations of several kons in ONE transaction: all of them, or none
 * (docs/kons/one-click-install.md, "Rollback when migrations fail").
 *
 * The panel's install uses it. Unlike `applyKonMigrations`, a failure half way leaves no table,
 * no history row and no function behind: PostgreSQL DDL is transactional, and the plan step has
 * already refused the statements that cannot run inside a transaction. Each kon's declared tables
 * are checked inside the same transaction, so a kon whose migrations do not create what it
 * declares rolls everything back too.
 *
 * It runs on the same connection as `applyKonMigrations` (the limited DDL role when it is
 * configured), which can write `kitsuden_migrations` and create tables but not touch core tables:
 * the install record is written apart, before and after this (lib/kon-registry/install.ts).
 */
export async function applyMigrationsAtomically(
  kons: { konId: string; files: SqlFile[]; declaredTables: string[] }[]
): Promise<{ applied: string[]; connection: DdlConnectionType }> {
  const configured = ddlConnectionConfigured();
  const pool = configured ? new Pool({ connectionString: configured.url, max: 1 }) : null;
  const connection = (pool ? drizzle(pool) : db) as unknown as {
    transaction<T>(fn: (tx: Executor) => Promise<T>): Promise<T>;
  };
  const type: DdlConnectionType = configured?.type ?? "app";
  const applied: string[] = [];
  try {
    await connection.transaction(async (tx) => {
      try {
        await createHistoryTable(tx);
      } catch (e) {
        throw withDiagnosis(e, type, "Could not prepare the migration history.");
      }
      const history = await alreadyApplied(tx);
      let readyFunctions = false;
      for (const kon of kons) {
        for (const f of kon.files) {
          if (history.has(f.name)) continue;
          if (!readyFunctions && type !== "ddl") {
            for (const stmt of readSqlFile(AGENT_FUNCTIONS, "agent-functions.sql").statements) {
              await tx.execute(sql.raw(stmt));
            }
            readyFunctions = true;
          }
          const t0 = Date.now();
          for (const [i, stmt] of f.statements.entries()) {
            try {
              await tx.execute(sql.raw(stmt));
            } catch (e) {
              const first = stmt.split("\n")[0]!.slice(0, 90);
              throw withDiagnosis(
                e,
                type,
                `${f.name} failed at statement ${i + 1}/${f.statements.length}\n  ${first}…`
              );
            }
          }
          await tx.execute(
            sql`INSERT INTO kitsuden_migrations (name, checksum, duration_ms)
                VALUES (${f.name}, ${f.checksum}, ${Date.now() - t0})
                ON CONFLICT (name) DO UPDATE SET checksum = EXCLUDED.checksum` as unknown as ReturnType<
              typeof sql.raw
            >
          );
          applied.push(f.name);
        }
        if (kon.declaredTables.length) {
          const res = (await tx.execute(
            sql`SELECT table_name FROM information_schema.tables
                 WHERE table_schema = current_schema()
                   AND table_name IN (${sql.join(
                     kon.declaredTables.map((t) => sql`${t}`),
                     sql`, `
                   )})` as unknown as ReturnType<typeof sql.raw>
          )) as { rows?: { table_name: string }[] } | { table_name: string }[];
          const rows = Array.isArray(res) ? res : (res.rows ?? []);
          const exist = new Set(rows.map((r) => r.table_name));
          const missing = kon.declaredTables.filter((t) => !exist.has(t));
          if (missing.length) {
            throw new Error(
              `${kon.konId}: its migrations ran but did not create the tables its kon.json declares: ${missing.join(", ")}`
            );
          }
        }
      }
    });
  } finally {
    await pool?.end();
  }
  return { applied, connection: type };
}
