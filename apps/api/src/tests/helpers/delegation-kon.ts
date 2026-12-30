/**
 * A kon to act on behalf of people with: a table whose rows belong to somebody,
 * under row security, and the operations that read it. As the superuser the tests
 * connect as, row security would filter nothing: each read leaves that role first.
 */

import { defineOperation, type KonContext } from "@kitsuden/shared";
import { inArray, sql } from "drizzle-orm";
import { z } from "zod";

import type { AnyOperation } from "../../../../../packages/engine/src/operations";
import { theRequestDb } from "../../../../../packages/engine/src/rls-request";
import { db } from "../../db";
import { authUsers } from "../../db/schema";
import { logger } from "../../lib/logger";
import { createTestKonContext } from "../../lib/test-kon-context";
import { optionalAuth, requireAuth } from "../../middleware/auth";
import { delegateOf, type Delegate } from "../../services/agent-delegation";
import { ensureAppRole, generateTestId } from "../setup";

export const KON = "kon-qa-delegation";
export const MOUNT = "/api/qa-delegation";
/** What its tools' names start with. */
export const T = "qa-delegation__";

const requestDb = theRequestDb(db);
/** The operations that ran, by id: a refused one must not be here. */
export const ran: string[] = [];

/** Reads as the application: from here on, row security applies to the request. */
export async function rows(query: ReturnType<typeof sql>) {
  await requestDb.execute(sql`SET LOCAL ROLE kitsuden_app`);
  return (await requestDb.execute(query)).rows;
}
export const listRows = () => rows(sql`SELECT id, owner_id FROM qa_delegation_rows ORDER BY id`);

export const byScope = { scopes: ["qa-delegation:read"], roles: ["admin", "editor"] };

/** A delegable GET that lists the rows, except for what `over` changes. */
export const reads = (id: string, over: Partial<AnyOperation>): AnyOperation => {
  const handle = over.handle ?? listRows;
  return defineOperation({
    method: "GET",
    route: `/${id}`,
    summary: id,
    description: `The operation ${id}.`,
    unpaginated: "A handful of test rows.",
    access: "session",
    permission: byScope,
    delegable: true,
    output: { schema: z.any() },
    ...over,
    id,
    handle: ((input: never, h: never) => {
      ran.push(id);
      return handle(input, h);
    }) as AnyOperation["handle"],
  });
};

export const ctx = createTestKonContext({
  auth: { requireAuth, optionalAuth } as unknown as KonContext["auth"],
  db: { instance: db } as unknown as KonContext["db"],
  // The process log, as a mounted kon has it (lib/module-loader.ts).
  logger: {
    info: (message, meta) => logger.info(meta ?? {}, message),
    warn: (message, meta) => logger.warn(meta ?? {}, message),
    error: (message, meta) => logger.error(meta ?? {}, message),
    debug: (message, meta) => logger.debug(meta ?? {}, message),
  },
});

export type People = Record<"editor" | "other" | "admin", Delegate>;

/** An account with that role, as the engine reads it. */
export async function createPerson(role: "admin" | "editor", name = role as string) {
  const id = generateTestId();
  await db.insert(authUsers).values({ id, name, email: `${id}@example.com`, role } as never);
  const found = await delegateOf(id, []);
  if (!found.ok) throw new Error(found.reason);
  return found.person;
}

export const createPeople = async (): Promise<People> => ({
  editor: await createPerson("editor", "QA editor"),
  other: await createPerson("editor", "QA other"),
  admin: await createPerson("admin", "QA admin"),
});

/** The table, with a row of the editor's (`of-the-editor`) and one of the other's (`of-the-other`). */
export async function createRows(people: People): Promise<void> {
  // Without the role, the suite would pass proving nothing.
  if (!(await ensureAppRole())) throw new Error("the tests do not connect as a superuser");
  await db.execute(sql`DROP TABLE IF EXISTS qa_delegation_rows`);
  await db.execute(
    sql`CREATE TABLE qa_delegation_rows (id text PRIMARY KEY, owner_id text NOT NULL)`
  );
  await db.execute(sql`GRANT SELECT ON qa_delegation_rows TO kitsuden_app`);
  await db.execute(sql`ALTER TABLE qa_delegation_rows ENABLE ROW LEVEL SECURITY`);
  // The usual policy of an owned table: its owner, or whoever administers the kon.
  await db.execute(sql`CREATE POLICY qa_delegation_owner ON qa_delegation_rows USING (
    owner_id = current_setting('app.current_user_id', true)
    OR kitsuden_effective_admin('qa-delegation'))`);
  await db.execute(sql`INSERT INTO qa_delegation_rows VALUES
    ('of-the-editor', ${people.editor.userId}), ('of-the-other', ${people.other.userId})`);
}

export async function removePeopleAndRows(people: People): Promise<void> {
  await db.execute(sql`DROP TABLE IF EXISTS qa_delegation_rows`);
  await db.delete(authUsers).where(
    inArray(
      authUsers.id,
      Object.values(people).map((p) => p.userId)
    )
  );
}
