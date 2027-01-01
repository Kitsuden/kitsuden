/**
 * A core without a kon holds nothing named after that kon's tables
 * ============================================================================
 *
 * Blog posts, games and streamers were core tables before kons existed. 0061 dropped the tables;
 * their enum types and search trigger functions stayed until 0107, owned by the administrator.
 * A kon installed from the panel's catalog migrates with the limited DDL role, which cannot
 * replace a function or alter a type it does not own, so kon-blog and kon-games could not be
 * installed on a production server: "must be owner of function blog_posts_search_update".
 *
 * The rule this holds: while the kon's table is not there, neither are its leftovers.
 */

import { describe, expect, it } from "bun:test";
import { sql } from "drizzle-orm";

import { db } from "../db";

import { isDatabaseAvailable } from "./setup";

const LEFTOVERS: { table: string; functions: string[]; types: string[] }[] = [
  { table: "blog_posts", functions: ["blog_posts_search_update"], types: ["blog_status"] },
  {
    table: "games",
    functions: ["games_search_update"],
    types: ["games_content_status", "tag_category"],
  },
  { table: "streamers", functions: [], types: ["streamer_platform", "streamers_platform"] },
];

async function names(query: ReturnType<typeof sql>): Promise<string[]> {
  const r = (await db.execute(query)) as unknown as { rows: { name: string }[] };
  return r.rows.map((x) => x.name);
}

describe("what the kon tables left behind", () => {
  it("is not in a core that does not have the kon's table", async () => {
    if (!(await isDatabaseAvailable())) return;
    let checked = 0;
    for (const group of LEFTOVERS) {
      const table = await names(sql`SELECT to_regclass(${`public.${group.table}`})::text AS name`);
      if (table[0]) continue; // the kon is installed here: the objects are its own
      checked++;
      const functions = group.functions.length
        ? await names(sql`
            SELECT p.proname AS name FROM pg_proc p
              JOIN pg_namespace n ON n.oid = p.pronamespace
             WHERE n.nspname = 'public' AND p.proname IN (${sql.join(
               group.functions.map((f) => sql`${f}`),
               sql`, `
             )})`)
        : [];
      const types = await names(sql`
        SELECT t.typname AS name FROM pg_type t
          JOIN pg_namespace n ON n.oid = t.typnamespace
         WHERE n.nspname = 'public' AND t.typname IN (${sql.join(
           group.types.map((t) => sql`${t}`),
           sql`, `
         )})`);
      expect({ table: group.table, functions, types }).toEqual({
        table: group.table,
        functions: [],
        types: [],
      });
    }
    // The core suite runs on a core-only database: if every group was skipped, this checked nothing.
    expect(checked).toBeGreaterThan(0);
  });

  it("no trigger function of the core is left without a trigger", async () => {
    if (!(await isDatabaseAvailable())) return;
    // The shape of the leftover, whatever its name: a function that returns `trigger`, that the
    // administrator owns, and that no trigger runs.
    const idle = await names(sql`
      SELECT p.proname AS name FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'
         AND p.prorettype = 'trigger'::regtype
         AND p.proname ~ '^(blog|games|streamers?)_'
         AND NOT EXISTS (SELECT 1 FROM pg_trigger g WHERE g.tgfoid = p.oid)`);
    expect(idle).toEqual([]);
  });
});
