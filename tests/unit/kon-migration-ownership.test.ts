/**
 * The plan step warns when a migration changes something of another database account
 * (apps/api/src/lib/kon-registry/ownership.ts). kon-blog and kon-games failed half way through a
 * panel install for it: they replaced functions the core had created as the startup account.
 *
 * kitsuden-test: needs-no-kons
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const pg = new PGlite();
vi.mock("../../apps/api/src/db", () => ({ db: drizzle(pg), isPgMem: false }));
vi.mock("../../apps/api/src/lib/ddl-connection", async (original) => ({
  ...((await original()) as object),
  ddlConnectionConfigured: () => null, // this database's own connection, with SET ROLE
}));

const { touchedObject } = await import("../../apps/api/src/lib/kon-registry/ownership");
const { migrationOwnershipProblem } = await import("../../apps/api/src/lib/kon-migrations");
const { splitStatements } = await import("../../apps/api/src/lib/sql-file");

const file = (raw: string, name = "kon-x/0000_first.sql") => ({
  name,
  path: name,
  raw,
  checksum: createHash("sha256").update(raw).digest("hex").slice(0, 16),
  statements: splitStatements(raw),
});

describe("what a statement needs to own", () => {
  it.each([
    [
      "CREATE OR REPLACE FUNCTION f() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql;",
      "function",
      "f",
      0,
    ],
    [
      "create or replace function public.f(a numeric(4,2), b text DEFAULT 'x,y') returns int",
      "function",
      "public.f",
      2,
    ],
    ["ALTER TYPE mood ADD VALUE 'ok'", "type", "mood", undefined],
    ["DROP FUNCTION IF EXISTS f(text)", "function", "f", 1],
    ["ALTER TABLE IF EXISTS ONLY t ADD COLUMN x int", "table", "t", undefined],
    ["CREATE UNIQUE INDEX IF NOT EXISTS i ON public.t (x)", "table", "public.t", undefined],
    ["CREATE INDEX ON t (x)", "table", "t", undefined],
    ['CREATE POLICY "read own" ON "My Table" USING (true)', "table", '"My Table"', undefined],
    ["DROP TRIGGER IF EXISTS g ON t", "table", "t", undefined],
    [
      "CREATE TRIGGER g BEFORE INSERT OR UPDATE ON t FOR EACH ROW EXECUTE FUNCTION f()",
      "trigger",
      "t",
      undefined,
    ],
    ["/* why */ DROP TABLE IF EXISTS t", "table", "t", undefined],
  ])("%s", (sql, kind, name, args) => {
    expect(touchedObject(sql)).toEqual({ kind, name, ...(args === undefined ? {} : { args }) });
  });

  it.each([
    "CREATE TABLE IF NOT EXISTS t (id int)",
    "CREATE FUNCTION f() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql",
    "DO $$ BEGIN ALTER TABLE t ADD COLUMN x int; END $$",
    "INSERT INTO t VALUES ('ALTER TABLE t')",
  ])("nothing: %s", (sql) => {
    expect(touchedObject(sql)).toBeNull();
  });
});

describe("against the database, as the limited account", () => {
  beforeAll(async () => {
    await pg.exec(`
      CREATE FUNCTION touch() RETURNS trigger AS $$ BEGIN RETURN NEW; END $$ LANGUAGE plpgsql;
      CREATE TABLE core_things (id int);
      CREATE TYPE core_mood AS ENUM ('ok');
      CREATE TABLE kitsuden_migrations (name text PRIMARY KEY, checksum text NOT NULL);
      INSERT INTO kitsuden_migrations VALUES ('kon-x/0000_applied.sql', 'x');
      CREATE ROLE limited NOLOGIN;
      GRANT USAGE, CREATE ON SCHEMA public TO limited;
      GRANT SELECT ON kitsuden_migrations TO limited;
      SET ROLE limited;
      CREATE TABLE own_things (id int);`);
  });
  afterAll(() => pg.close());

  const replace =
    "CREATE OR REPLACE FUNCTION touch() RETURNS trigger AS $$ BEGIN RETURN NEW; END $$ LANGUAGE plpgsql;";

  it("names the file, the statement and the object", async () => {
    const p = await migrationOwnershipProblem([file(`CREATE TABLE a (id int);\n${replace}`)]);
    expect(p?.object).toBe("touch");
    expect(p?.message).toContain("kon-x/0000_first.sql, statement 2");
    // PostgreSQL agrees: it is what the install would have hit.
    await expect(pg.exec(replace)).rejects.toThrow(/must be owner/);
  });

  it("a core table, a trigger on it, and a core type", async () => {
    expect(
      (await migrationOwnershipProblem([file("ALTER TYPE core_mood ADD VALUE 'bad';")]))?.object
    ).toBe("core_mood");
    expect(
      (await migrationOwnershipProblem([file("ALTER TABLE core_things ADD COLUMN x int;")]))?.object
    ).toBe("core_things");
    expect(
      (
        await migrationOwnershipProblem([
          file(
            "CREATE TRIGGER g BEFORE UPDATE ON core_things FOR EACH ROW EXECUTE FUNCTION touch();"
          ),
        ])
      )?.object
    ).toBe("core_things");
  });

  it("says nothing of its own objects, new ones, an overload or an applied file", async () => {
    expect(
      await migrationOwnershipProblem([
        file(
          "ALTER TABLE own_things ADD COLUMN x int;\n" +
            "ALTER TABLE not_there_yet ADD COLUMN x int;\n" +
            "CREATE OR REPLACE FUNCTION touch(a int) RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql;"
        ),
        file(replace, "kon-x/0000_applied.sql"),
      ])
    ).toBeNull();
  });
});

describe("core migration 0107", () => {
  it("drops the leftover functions and types, except what something uses", async () => {
    const fresh = new PGlite();
    const fn = (n: string) =>
      `CREATE FUNCTION ${n}() RETURNS trigger AS $$ BEGIN RETURN NEW; END $$ LANGUAGE plpgsql;`;
    await fresh.exec(`${fn("blog_posts_search_update")} ${fn("games_search_update")}
      CREATE TYPE blog_status AS ENUM ('draft');
      CREATE TYPE games_content_status AS ENUM ('draft');
      CREATE TABLE games (id int, status games_content_status);
      CREATE TRIGGER games_search_trigger BEFORE INSERT ON games
        FOR EACH ROW EXECUTE FUNCTION games_search_update();`);
    const sql = readFileSync(
      join(
        resolve(__dirname, "../.."),
        "apps/api/src/db/migrations/0107_drop_orphan_kon_objects.sql"
      ),
      "utf8"
    );
    await fresh.exec(sql);
    await fresh.exec(sql); // and again, harmlessly
    const r = await fresh.query<{ proname: string }>(
      "SELECT proname FROM pg_proc WHERE proname LIKE '%_search_update'"
    );
    expect(r.rows.map((x) => x.proname)).toEqual(["games_search_update"]);
    const types = await fresh.query<{ typname: string }>(
      "SELECT typname FROM pg_type WHERE typtype = 'e'"
    );
    expect(types.rows.map((x) => x.typname)).toEqual(["games_content_status"]);
    await fresh.close();
  });
});
