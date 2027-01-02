/**
 * A kon's own code queries as the kon's Postgres role (packages/engine/src/db-role.ts)
 * ============================================================================
 *
 * On a real Postgres, through the request's real transaction: inside `runAsKonDb` a query reaches
 * the kon's tables and no other; the core's queries in the SAME transaction, before, after and in
 * between, run as the application; a savepoint rolled back does not leave the kon's code without
 * its role; `asSystem` keeps the role; work sent to `background` keeps it too, and the pooled
 * connection it used goes back without it.
 *
 * Skipped where the test connection cannot create roles.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { sql } from "drizzle-orm";
import pg from "pg";

import {
  asCoreServices,
  runAsKonDb,
  setKonDbRole,
  withoutDbRole,
} from "../../../../packages/engine/src/db-role";
import {
  asSystem,
  background,
  inRlsTransaction,
  theRequestDb,
  withSavepoint,
} from "../../../../packages/engine/src/rls-request";
import { db } from "../db";
import { konGrantPlan, konRoleSql, konRunsAsRole } from "../lib/kon-roles";

import { generateTestId } from "./setup";

const tag = generateTestId()
  .toLowerCase()
  .replace(/[^a-z0-9]/g, "")
  .slice(-10);
const konId = `kon-e${tag}`;
const own = `e${tag}_notes`;
const other = `e${tag}_other`;
const plan = konGrantPlan({ id: konId, tables: [own] });
const request = theRequestDb(db);

let admin: pg.Client | null = null;
let ready = false;

const currentUser = async () =>
  String(
    ((await request.execute(sql`SELECT current_user AS u`)) as { rows: { u: string }[] }).rows[0]!.u
  );
const readOther = () => request.execute(sql.raw(`SELECT count(*) FROM "${other}"`));
const readOwn = () => request.execute(sql.raw(`SELECT count(*) FROM "${own}"`));

async function refused(fn: () => Promise<unknown>): Promise<boolean> {
  try {
    await withSavepoint(fn);
    return false;
  } catch (error) {
    let e: unknown = error;
    for (let i = 0; e && i < 5; i++) {
      if ((e as { code?: string }).code === "42501") return true;
      e = (e as { cause?: unknown }).cause;
    }
    throw error;
  }
}

const inRequest = <T>(fn: () => Promise<T>) =>
  inRlsTransaction(db as never, { id: "u1", role: "admin" }, fn);

describe("a kon's code runs as its Postgres role", () => {
  beforeAll(async () => {
    if (!process.env.DATABASE_URL) return;
    admin = new pg.Client({
      connectionString: process.env.DATABASE_ADMIN_URL || process.env.DATABASE_URL,
    });
    try {
      await admin.connect();
      const { rows } = await admin.query<{ can: boolean; me: string }>(
        "SELECT (rolcreaterole OR rolsuper) AS can, rolname AS me FROM pg_roles WHERE rolname = current_user"
      );
      if (!rows[0]?.can) return;
      await admin.query(`CREATE TABLE "${own}" (id serial PRIMARY KEY, body text)`);
      await admin.query(`CREATE TABLE "${other}" (id int PRIMARY KEY)`);
      const app = (await db.execute(sql`SELECT current_user AS u`)) as { rows: { u: string }[] };
      const sequences = [`${own}_id_seq`];
      for (const statement of konRoleSql(plan, {
        appRole: app.rows[0]!.u,
        existingTables: new Set([own, other]),
        sequences,
      })) {
        await admin.query(statement);
      }
      setKonDbRole(konId, plan.role);
      ready = true;
    } catch {
      ready = false;
    }
  });

  afterAll(async () => {
    setKonDbRole(konId, null);
    if (!admin) return;
    try {
      await admin.query(`DROP TABLE IF EXISTS "${own}", "${other}"`);
      await admin.query(`DROP ROLE IF EXISTS "${plan.role}"`);
    } catch {
      // Nothing was created.
    }
    await admin.end();
  });

  it("reaches its own tables and is refused on another's, inside the request's transaction", async () => {
    if (!ready) return;
    await inRequest(async () => {
      await runAsKonDb(konId, async () => {
        expect(await currentUser()).toBe(plan.role);
        await request.execute(sql.raw(`INSERT INTO "${own}" (body) VALUES ('a')`));
        await readOwn();
        expect(await refused(readOther)).toBe(true);
        expect(await refused(() => request.execute(sql`SELECT count(*) FROM api_keys`))).toBe(true);
      });
    });
  });

  it("leaves the core's queries in the same transaction as the application", async () => {
    if (!ready) return;
    await inRequest(async () => {
      const before = await currentUser();
      expect(before).not.toBe(plan.role);
      await runAsKonDb(konId, async () => {
        expect(await currentUser()).toBe(plan.role);
      });
      // After the kon's code: the audit, the idempotency record, the commit.
      expect(await currentUser()).toBe(before);
      await readOther();
    });
  });

  it("gives each query the role of who asked, also when they are launched together", async () => {
    if (!ready) return;
    await inRequest(async () => {
      const app = await currentUser();
      const [asKon, asCore, asKonAgain, asService] = await Promise.all([
        runAsKonDb(konId, currentUser),
        currentUser(),
        runAsKonDb(konId, currentUser),
        // A service the core hands the kon, called from the kon's code.
        runAsKonDb(konId, () => withoutDbRole(currentUser)),
      ]);
      expect([asKon, asCore, asKonAgain, asService]).toEqual([plan.role, app, plan.role, app]);
    });
  });

  it("runs the services of a kon's context as the core", async () => {
    if (!ready) return;
    const services = asCoreServices({ storage: { who: currentUser }, label: "x" });
    await inRequest(async () => {
      const app = await currentUser();
      await runAsKonDb(konId, async () => {
        expect(await services.storage.who()).toBe(app);
        expect(services.label).toBe("x");
        expect(await currentUser()).toBe(plan.role);
      });
    });
  });

  it("still has its role after a savepoint of its own is rolled back", async () => {
    if (!ready) return;
    await inRequest(async () => {
      await runAsKonDb(konId, async () => {
        // The first query of the kon's code happens INSIDE the savepoint: rolling it back undoes
        // the SET LOCAL ROLE made there.
        expect(await refused(readOther)).toBe(true);
        expect(await currentUser()).toBe(plan.role);
        expect(await refused(readOther)).toBe(true);
      });
      expect(await currentUser()).not.toBe(plan.role);
    });
  });

  it("keeps the role inside asSystem: the kon acts for everyone, on its own tables", async () => {
    if (!ready) return;
    await inRequest(async () => {
      await runAsKonDb(konId, async () => {
        await asSystem(async () => {
          expect(await currentUser()).toBe(plan.role);
          expect(await refused(readOther)).toBe(true);
        });
      });
    });
  });

  it("keeps the role in background work, and returns the connection without it", async () => {
    if (!ready) return;
    const seen = await runAsKonDb(konId, () =>
      background(async () => {
        const who = (await db.execute(sql`SELECT current_user AS u`)) as { rows: { u: string }[] };
        let denied = false;
        try {
          await db.execute(sql.raw(`SELECT count(*) FROM "${other}"`));
        } catch {
          denied = true;
        }
        return { who: who.rows[0]!.u, denied };
      })
    );
    expect(seen).toEqual({ who: plan.role, denied: true });

    // Every connection of the pool, borrowed again with no role asked: none kept the kon's.
    const after = await Promise.all(
      Array.from({ length: 12 }, () => db.execute(sql`SELECT current_user AS u`))
    );
    for (const result of after) {
      expect((result as unknown as { rows: { u: string }[] }).rows[0]!.u).not.toBe(plan.role);
    }
  });

  it("does nothing for a kon that did not opt in", async () => {
    if (!ready) return;
    await inRequest(async () => {
      const app = await currentUser();
      expect(await runAsKonDb("kon-some-other", currentUser)).toBe(app);
    });
  });

  it("needs both switches: the installation's and the kon's", () => {
    const opted = { id: konId, tables: [own], database: { isolation: "role" } };
    expect(konRunsAsRole(opted, { KITSUDEN_KON_ROLES: "enforce" })).toBe(true);
    expect(konRunsAsRole(opted, {})).toBe(false);
    expect(konRunsAsRole({ id: konId, tables: [own] }, { KITSUDEN_KON_ROLES: "enforce" })).toBe(
      false
    );
    expect(konRunsAsRole({ ...opted, id: "not-a-kon" }, { KITSUDEN_KON_ROLES: "enforce" })).toBe(
      false
    );
  });
});
