/**
 * One migration at a time, across every replica
 * ============================================================================
 *
 * The startup runner (scripts/migrate.ts) and turning a kon on from the panel
 * (lib/kon-migrations.ts) both write the schema. With several replicas, two of them could run
 * the same kon's files at once (two administrators, or a panel activation while another replica
 * boots), and a file is not one transaction: the loser failed halfway.
 *
 * Both now take the same session advisory lock, on a connection of their own. It used to be
 * taken through the pool, where the unlock could go to another connection and fail, and the lock
 * stayed until the process exited.
 *
 * The connection: `DATABASE_LOCK_URL`, else `DATABASE_LISTEN_URL`, else `DATABASE_URL`. A session
 * lock needs a session, so behind PgBouncer in transaction mode point one of the first two at
 * Postgres directly (the kon workers' locks read the same, lib/kon-workers.ts).
 */

import pg from "pg";

type Env = Record<string, string | undefined>;

/** The key scripts/migrate.ts has always used. */
export const MIGRATION_LOCK_KEY = "8913442071004501";

/** Where a session advisory lock is taken. `null` = no Postgres (PGlite, pg-mem, no URL). */
export function lockConnectionUrl(env: Env = process.env): string | null {
  const url = (env.DATABASE_LOCK_URL || env.DATABASE_LISTEN_URL || env.DATABASE_URL || "").trim();
  return /^postgres(ql)?:\/\//i.test(url) ? url : null;
}

export interface LockClient {
  query(text: string, values?: unknown[]): Promise<unknown>;
  end(): Promise<void>;
}

export interface MigrationLockOptions {
  url?: string | null;
  /** Injected in tests. */
  connect?: (url: string) => Promise<LockClient>;
  warn?: (message: string) => void;
}

async function connectPg(url: string): Promise<LockClient> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return client;
}

/**
 * Runs `fn` holding the migration lock. Without a Postgres to lock on it just runs; if the lock
 * connection cannot be opened it runs too, and says so: refusing would stop a single-replica
 * install whose lock URL is wrong, which never needed the lock.
 */
export async function withMigrationLock<T>(
  fn: () => Promise<T>,
  options: MigrationLockOptions = {}
): Promise<T> {
  const url = options.url === undefined ? lockConnectionUrl() : options.url;
  if (!url) return fn();
  const warn = options.warn ?? ((m: string) => console.warn(m));

  let client: LockClient | null = null;
  try {
    client = await (options.connect ?? connectPg)(url);
    await client.query("SELECT pg_advisory_lock($1::bigint)", [MIGRATION_LOCK_KEY]);
  } catch (err) {
    warn(`[migrate] could not take the migration lock, running without it: ${String(err)}`);
    if (client) await client.end().catch(() => {});
    return fn();
  }

  try {
    return await fn();
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock($1::bigint)", [MIGRATION_LOCK_KEY]);
    } catch {
      // closing the session releases it anyway
    }
    await client.end().catch(() => {});
  }
}
