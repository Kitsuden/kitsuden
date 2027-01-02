import { AsyncLocalStorage } from "node:async_hooks";

import type { ExtractTablesWithRelations } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
// @ts-ignore - NodePgTransaction is the correct export name but TS complains
import type {
  NodePgDatabase,
  NodePgTransaction,
  NodePgQueryResultHKT,
} from "drizzle-orm/node-postgres";
import pg from "pg";

// Deep import of the pure submodule (not the engine facade, which imports this db).
import { withLazyTransactions } from "../../../../packages/engine/src/rls-request";
import { inTesting } from "../lib/environment";
import { poolConfiguration, watchPool } from "../lib/pool-exhausted";

import * as coreSchema from "./schema-core";

const { Pool } = pg;

/**
 * LITE MODE (`KITSUDEN_LITE=true` or `DATABASE_URL=lite`)
 * ─────────────────────────────────────────────────────────────────────────────
 * Starts with EMBEDDED PostgreSQL (PGlite/WASM) — zero install, zero Docker.
 * It is what makes `kitsuden init my-app --lite && kitsuden dev` work in 30 seconds.
 *
 * Why PGlite and NOT SQLite: Kitsuden's isolation relies on Row-Level
 * Security, which SQLite does not have. PGlite IS Postgres, so the SAME schema,
 * the SAME migrations and the SAME RLS policies work without rewriting
 * anything — going from lite to production is just changing DATABASE_URL.
 *
 * Data persists in `.kitsuden/data` (configurable with KITSUDEN_LITE_DIR).
 */
export const isLiteMode =
  process.env.KITSUDEN_LITE === "true" || process.env.DATABASE_URL === "lite";

const connectionString = process.env.DATABASE_URL;
if (!connectionString && !isLiteMode) {
  throw new Error(
    "DATABASE_URL is not set. Copy .env.example to .env and configure your PostgreSQL connection, " +
      "or run in lite mode (KITSUDEN_LITE=true) to use the embedded database — no Docker required. " +
      "To run tests, use pnpm test:api: it reads .env.test."
  );
}

let _mergedSchema: any;
let _dbInstance: NodePgDatabase<any> | null = null;
export let isPgMem = false;
/** The pg pool of the normal path (dev/prod); `null` in tests, lite and pg-mem. */
let _pool: pg.Pool | null = null;

/**
 * How the pool is RIGHT NOW (for `/metrics` and the benchmarks): open
 * connections, idle ones and requests waiting for one. `null` without a pg pool.
 */
export function poolStatus(): { total: number; idle: number; waiting: number; max: number } | null {
  if (!_pool) return null;
  return {
    total: _pool.totalCount,
    idle: _pool.idleCount,
    waiting: _pool.waitingCount,
    max: _pool.options.max ?? 10,
  };
}

/**
 * Determine which database backend to use for tests.
 *
 * - KITSUDEN_TEST_DB=memory (default) → pg-mem in-memory
 * - KITSUDEN_TEST_DB=postgres         → Real PostgreSQL, or an error
 *
 * Trimmed, because `. .env.test` from a CRLF file leaves the CR in the value. And
 * anything else is an error: treating a typo as "memory" means a suite that looks
 * green while it never touched Postgres.
 */
function getTestDbMode(): "postgres" | "memory" {
  const mode = process.env.KITSUDEN_TEST_DB?.trim().toLowerCase();
  if (mode === "postgres") return "postgres";
  if (!mode || mode === "memory") return "memory";
  throw new Error(`KITSUDEN_TEST_DB must be "postgres" or "memory", not "${mode}".`);
}

/** A connection string for a log or an error, without its password. */
function maskPassword(url: string | undefined): string {
  return (url ?? "").replace(/\/\/([^:/@]*):[^@]*@/, "//$1:***@");
}

/**
 * Is this connection string, evidently, a TEST database?
 * ─────────────────────────────────────────────────────────────────────────────
 * The suite does not limit itself to reading: `clearTestData()` runs `DELETE FROM data_entries`
 * and `DELETE FROM data_sets` **without a WHERE**. And the database it points at is not chosen
 * by the suite, but by whatever `DATABASE_URL` is in the environment — which on a
 * development machine is, quite naturally, the project's real database.
 *
 * That is: `pnpm test:api` with the usual `.env` loaded emptied the
 * site's content. It was a narrow escape: that database was not up.
 *
 * So the name has to declare itself as a test one. It is a cheap convention
 * (`kitsuden_test`, `myapp_test`) and the cost of getting it wrong cannot be undone. With
 * `KITSUDEN_ALLOW_UNSAFE_TEST_DB=1` it can be skipped, for
 * anyone who really has a test database with another name.
 */
function looksLikeTestDatabase(url: string | undefined): boolean {
  if (!url) return false;
  if (process.env.KITSUDEN_ALLOW_UNSAFE_TEST_DB === "1") return true;
  try {
    const name = new URL(url).pathname.replace(/^\//, "");
    return /test/i.test(name);
  } catch {
    return false;
  }
}

async function initDb(): Promise<NodePgDatabase<any>> {
  const isTest = inTesting();

  if (isTest) {
    const mode = getTestDbMode();

    if (mode === "memory") {
      console.log("📋 Test mode: KITSUDEN_TEST_DB=memory — using pg-mem");
      const { getPgMemDb } = await import("../tests/pg-mem-db");
      isPgMem = true;
      return await getPgMemDb();
    }

    // --- PostgreSQL real (default for tests) ---
    if (!looksLikeTestDatabase(connectionString)) {
      throw new Error(
        "DATABASE_URL does not look like a TEST database, so it was not used: the suite deletes " +
          "whole tables without a WHERE. Use a database whose name contains 'test' (pnpm test:db:up " +
          "starts one), or force it with KITSUDEN_ALLOW_UNSAFE_TEST_DB=1."
      );
    }

    // Lazy as in production: the suite tests the same path.
    const testPool = withLazyTransactions(
      new Pool({
        connectionString,
        max: 5,
        idleTimeoutMillis: 5000,
        connectionTimeoutMillis: 3000,
      })
    );

    try {
      await testPool.query("SELECT 1");
      console.log("📋 Test mode: KITSUDEN_TEST_DB=postgres — using real PostgreSQL");

      const { buildMergedSchema } = await import("../lib/schema-merger");
      _mergedSchema = await buildMergedSchema();
      return drizzle(testPool, { schema: _mergedSchema as Record<string, unknown> });
    } catch (err) {
      // No fallback to pg-mem: Postgres was asked for by name, and a suite that skips
      // everything or a migration that dies on pg-mem's parser both hide this error.
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(
        `KITSUDEN_TEST_DB=postgres, but ${maskPassword(connectionString)} failed: ${message}. ` +
          "Run 'pnpm test:db:up', or set KITSUDEN_TEST_DB=memory to use pg-mem on purpose."
      );
    }
  }

  // --- LITE mode: embedded PostgreSQL (PGlite), no Docker ---
  if (isLiteMode) {
    const dataDir = process.env.KITSUDEN_LITE_DIR ?? ".kitsuden/data";
    console.log(`⚡ Lite mode: embedded PostgreSQL (PGlite) at ${dataDir}`);

    // PGlite does not create intermediate directories: if `.kitsuden/data` does not exist with
    // all its parents, it fails with ENOENT in a freshly created project.
    // Private to its owner: the folder holds sessions, password hashes and sealed secrets, and on a
    // shared machine the default 0755 would let every local user read them.
    const { chmodSync, mkdirSync } = await import("node:fs");
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    chmodSync(dataDir, 0o700);
    // One process at a time: a second PGlite on the same folder neither sees the first one's
    // writes nor keeps from overwriting them (lite-lock.ts).
    const { lockLiteDatabase } = await import("./lite-lock");
    lockLiteDatabase(dataDir);

    const { PGlite } = await import("@electric-sql/pglite");
    const { drizzle: drizzlePglite } = await import("drizzle-orm/pglite");

    // PGlite ships no extensions by default: each module has to be loaded at
    // construction, or the migration chain's `CREATE EXTENSION` fails. The chain
    // needs the three the Docker image's Postgres has (docker/init-extensions.sql):
    //
    //   · vector   — pgvector compiled to WASM. It left PGlite's own package in 0.4
    //                and came back as `@electric-sql/pglite-pgvector`, which is
    //                released in step with PGlite: keep both pinned to versions
    //                published together (pglite-pgvector's peerDependency).
    //   · unaccent — accent-insensitive search (the knowledge search configs).
    //   · pg_trgm  — similarity search.
    const [{ pg_trgm }, { unaccent }, { vector }] = await Promise.all([
      import("@electric-sql/pglite/contrib/pg_trgm"),
      import("@electric-sql/pglite/contrib/unaccent"),
      import("@electric-sql/pglite-pgvector"),
    ]);
    const client = await PGlite.create({ dataDir, extensions: { pg_trgm, unaccent, vector } });
    watchLiteConnection(client as unknown as LiteClient);

    const { buildMergedSchema } = await import("../lib/schema-merger");
    _mergedSchema = await buildMergedSchema();

    // The PGlite driver exposes the same Drizzle API as node-postgres;
    // the cast keeps a single `db` type throughout the code.
    return drizzlePglite(client, {
      schema: _mergedSchema as Record<string, unknown>,
    }) as unknown as NodePgDatabase<any>;
  }

  // --- Normal path (dev / prod) ---
  // Size and timeouts per environment (DB_POOL_*); an exhausted pool answers 503 +
  // Retry-After instead of 500 (see lib/pool-exhausted.ts).
  //
  // Each request's RLS transaction is LAZY (`withLazyTransactions`):
  // it does not ask for a connection until the first query, so a route that calls
  // an external service before touching the database, or that does not touch it, holds none.
  const pool = withLazyTransactions(
    watchPool(
      new Pool({
        connectionString,
        ...poolConfiguration(),
      })
    )
  );
  _pool = pool;

  const { buildMergedSchema } = await import("../lib/schema-merger");
  console.log("📋 Building merged schema...");
  _mergedSchema = await buildMergedSchema();
  return drizzle(pool, { schema: _mergedSchema as Record<string, unknown> });
}

/**
 * Lazily initialize the database singleton.
 * This avoids re-initialization when multiple test files import `../db`.
 */
async function getDbInstance(): Promise<NodePgDatabase<any>> {
  if (!_dbInstance) {
    _dbInstance = await initDb();
  }
  return _dbInstance;
}

export const db = await getDbInstance();
export const mergedSchema = _mergedSchema ?? coreSchema;

export type Database = typeof db;

// Type for database transactions
// @ts-ignore - NodePgTransaction type arguments vary by drizzle-orm version
export type DatabaseTransaction = NodePgTransaction<
  NodePgQueryResultHKT,
  Record<string, unknown>,
  ExtractTablesWithRelations<Record<string, unknown>>
>;

// ── Lite mode: a query stuck behind the single connection says where it came from ──

type LiteClient = Record<
  "query" | "exec" | "transaction",
  (...args: unknown[]) => Promise<unknown>
>;

/** How long a statement may wait for PGlite's one connection before it is reported. */
export const LITE_STUCK_MS = 10_000;

/**
 * PGlite has ONE connection and a transaction holds it. Code that, inside a transaction (a request's RLS
 * transaction, a queue job), queries through the global `db` waits for itself for ever: the whole API stops
 * answering and nothing is logged. On Postgres it is just another pool connection, so it never shows up there.
 *
 * Every statement and transaction on the global client is timed; one still waiting after LITE_STUCK_MS is
 * logged once with the stack that started it and with the stack of the transaction that holds the connection,
 * which between them name the culprit. It changes nothing else.
 */
export function watchLiteConnection(client: LiteClient): void {
  // The transaction that has the connection now, and where it was started: the other half of
  // a stuck query's story. The waiter's stack alone often ends at a timer or a queue.
  let holder: { origin: Error; since: number } | null = null;
  // Set for everything that runs inside a transaction's body, across awaits and promise chains, where a
  // stack no longer reaches. A statement on the GLOBAL client that carries it was issued from inside the
  // transaction: if the transaction awaits it, that is the deadlock.
  const inside = new AsyncLocalStorage<true>();
  for (const method of ["query", "exec", "transaction"] as const) {
    const original = client[method].bind(client);
    client[method] = (...args: unknown[]) => {
      const origin = new Error(
        `lite-mode ${method} waited ${LITE_STUCK_MS / 1000}s for the single connection`
      );
      const fromInside = inside.getStore() === true;
      const timer = setTimeout(() => {
        const what =
          typeof args[0] === "string" ? args[0].replace(/\s+/g, " ").slice(0, 160) : method;
        const held = holder
          ? `\nThe connection has been held for ${Math.round((Date.now() - holder.since) / 1000)}s by a transaction started here:\n${holder.origin.stack}`
          : "";
        const self = fromInside
          ? "\nTHIS statement was issued from inside a transaction, on the global db: if that transaction awaits it, it waits for itself. Use the request's db, or leave the transaction with background()."
          : "";
        console.error(
          `⚠️  [lite] a ${method} has waited ${LITE_STUCK_MS / 1000}s for PGlite's only connection: something inside a transaction is probably using the global db (${what}).\n${origin.stack}${self}${held}`
        );
      }, LITE_STUCK_MS);
      (timer as { unref?: () => void }).unref?.();
      if (method === "transaction" && typeof args[0] === "function") {
        const body = args[0] as (...a: unknown[]) => Promise<unknown>;
        args[0] = async (...a: unknown[]) => {
          // It has the connection from here: it is no longer waiting for it.
          clearTimeout(timer);
          const mine = {
            origin: new Error("the transaction that holds the connection"),
            since: Date.now(),
          };
          mine.origin.stack = origin.stack?.replace(origin.message, mine.origin.message);
          holder = mine;
          try {
            return await inside.run(true, () => body(...a));
          } finally {
            if (holder === mine) holder = null;
          }
        };
      }
      return original(...args).finally(() => clearTimeout(timer));
    };
  }
}
