/**
 * A Postgres role per kon, on a real Postgres (step 0 of docs/plans/kon-database-isolation.md)
 * ============================================================================
 *
 * `tests/unit/kon-roles.test.ts` checks the statements. This checks what Postgres does with them:
 * the role reaches its tables and nothing else, a declared read is a read of those columns, a
 * foreign key works without a read, and how far an expression injected into a query gets (one
 * statement: nowhere; the statements after it: back to the connection's role, a limit the plan
 * has to be honest about).
 *
 * Skipped where the test connection cannot create roles.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import pg from "pg";

import { konGrantPlan, konRoleSql } from "../lib/kon-roles";

import { generateTestId } from "./setup";

const tag = generateTestId()
  .toLowerCase()
  .replace(/[^a-z0-9]/g, "")
  .slice(-10);
const konId = `kon-t${tag}`;
const own = `t${tag}_notes`;
const people = `t${tag}_people`;
const other = `t${tag}_other`;

const manifest = { id: konId, tables: [own], database: { reads: [`${people}(id, name)`] } };
const plan = konGrantPlan(manifest);

let client: pg.Client | null = null;
let ready = false;

async function denied(sql: string): Promise<boolean> {
  await client!.query("SAVEPOINT attempt");
  try {
    await client!.query(sql);
    await client!.query("RELEASE SAVEPOINT attempt");
    return false;
  } catch (error) {
    await client!.query("ROLLBACK TO SAVEPOINT attempt");
    if ((error as { code?: string }).code === "42501") return true;
    throw error;
  }
}

/** Runs `fn` in a transaction as the kon's role, the way a request would. */
async function asKon<T>(fn: () => Promise<T>): Promise<T> {
  await client!.query("BEGIN");
  try {
    await client!.query(`SET LOCAL ROLE "${plan.role}"`);
    return await fn();
  } finally {
    await client!.query("ROLLBACK");
  }
}

async function applyRoles(tables: string[]) {
  const me = (await client!.query<{ u: string }>("SELECT current_user AS u")).rows[0]!.u;
  const sequences = (
    await client!.query<{ name: string }>(
      `SELECT s.relname AS name FROM pg_class s
         JOIN pg_depend d ON d.objid = s.oid AND d.deptype IN ('a', 'i')
         JOIN pg_class t ON t.oid = d.refobjid
        WHERE s.relkind = 'S' AND t.relname = ANY($1)`,
      [tables]
    )
  ).rows.map((row) => row.name);
  const statements = konRoleSql(konGrantPlan({ ...manifest, tables }), {
    appRole: me,
    existingTables: new Set([own, people, other]),
    sequences,
  });
  for (const statement of statements) await client!.query(statement);
}

describe("a Postgres role per kon", () => {
  beforeAll(async () => {
    if (!process.env.DATABASE_URL) return;
    client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    try {
      await client.connect();
      const { rows } = await client.query<{ can: boolean }>(
        "SELECT rolcreaterole OR rolsuper AS can FROM pg_roles WHERE rolname = current_user"
      );
      if (!rows[0]?.can) return;
      await client.query(
        `CREATE TABLE "${people}" (id int PRIMARY KEY, name text, password_hash text)`
      );
      await client.query(`INSERT INTO "${people}" VALUES (1, 'Ada', 'never-to-be-read')`);
      await client.query(`CREATE TABLE "${other}" (id int PRIMARY KEY, secret text)`);
      await client.query(
        `CREATE TABLE "${own}" (id serial PRIMARY KEY, body text, author int REFERENCES "${people}"(id), elsewhere int REFERENCES "${other}"(id))`
      );
      await client.query(`INSERT INTO "${other}" VALUES (7, 'x')`);
      await applyRoles([own]);
      ready = true;
    } catch {
      ready = false;
    }
  });

  afterAll(async () => {
    if (!client) return;
    try {
      await client.query(`DROP TABLE IF EXISTS "${own}", "${people}", "${other}"`);
      await client.query(`DROP ROLE IF EXISTS "${plan.role}"`);
    } catch {
      // A database that refused the setup has nothing to clean.
    }
    await client.end();
  });

  it("reads and writes its own tables, sequence included", async () => {
    if (!ready) return;
    await asKon(async () => {
      await client!.query(`INSERT INTO "${own}" (body) VALUES ('hello')`);
      const { rows } = await client!.query(`SELECT body FROM "${own}"`);
      expect(rows).toEqual([{ body: "hello" }]);
    });
  });

  it("is refused on a table that is not its own", async () => {
    if (!ready) return;
    await asKon(async () => {
      expect(await denied(`SELECT * FROM "${other}"`)).toBe(true);
      expect(await denied(`DELETE FROM "${other}"`)).toBe(true);
      expect(await denied(`SELECT * FROM api_keys`)).toBe(true);
      expect(await denied(`SELECT * FROM auth_users`)).toBe(true);
    });
  });

  it("reads the columns it declared and no others, and cannot write them", async () => {
    if (!ready) return;
    await asKon(async () => {
      const { rows } = await client!.query(`SELECT id, name FROM "${people}"`);
      expect(rows).toEqual([{ id: 1, name: "Ada" }]);
      expect(await denied(`SELECT password_hash FROM "${people}"`)).toBe(true);
      expect(await denied(`SELECT * FROM "${people}"`)).toBe(true);
      expect(await denied(`UPDATE "${people}" SET name = 'x'`)).toBe(true);
    });
  });

  it("points at a table it cannot read: the reference is checked all the same", async () => {
    if (!ready) return;
    await asKon(async () => {
      await client!.query(`INSERT INTO "${own}" (body, elsewhere) VALUES ('ref', 7)`);
      await client!.query("SAVEPOINT missing");
      let code = "";
      try {
        await client!.query(`INSERT INTO "${own}" (body, elsewhere) VALUES ('bad', 999)`);
      } catch (error) {
        code = (error as { code?: string }).code ?? "";
      }
      await client!.query("ROLLBACK TO SAVEPOINT missing");
      // 23503: a foreign key violation, not a permission error.
      expect(code).toBe("23503");
    });
  });

  it("cannot lift the role and read another table in the same statement", async () => {
    if (!ready) return;
    await asKon(async () => {
      // Permissions are checked when the statement starts, as the role it started with.
      expect(
        await denied(`SELECT set_config('role', 'none', true), (SELECT count(*) FROM "${other}")`)
      ).toBe(true);
      const { rows } = await client!.query<{ u: string }>("SELECT current_user AS u");
      expect(rows[0]!.u).toBe(plan.role);
    });
  });

  it("KNOWN LIMIT: an expression can lift the role for the statements that follow", async () => {
    if (!ready) return;
    await asKon(async () => {
      // `role` is a setting, and `set_config` is a function any SELECT may call. This is why
      // `SET LOCAL ROLE` contains a wrong query but not an injection that gets two statements:
      // docs/plans/kon-database-isolation.md, "What SET ROLE does not hold". If this test ever
      // fails, Postgres closed the gap and the plan can say so.
      await client!.query("SELECT set_config('role', 'none', true)");
      const { rows } = await client!.query<{ u: string }>("SELECT current_user AS u");
      expect(rows[0]!.u).not.toBe(plan.role);
    });
  });

  it("loses a table that leaves the manifest when the roles are applied again", async () => {
    if (!ready) return;
    await applyRoles([]);
    await asKon(async () => {
      expect(await denied(`SELECT * FROM "${own}"`)).toBe(true);
    });
    await applyRoles([own]);
  });

  it("is back to the connection's role after the transaction", async () => {
    if (!ready) return;
    await asKon(async () => {});
    const { rows } = await client!.query<{ u: string }>("SELECT current_user AS u");
    expect(rows[0]!.u).not.toBe(plan.role);
  });
});
