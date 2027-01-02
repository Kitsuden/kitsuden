/**
 * A Postgres role per kon: the grants worked out from kon.json (step 0 of
 * docs/plans/kon-database-isolation.md). The database side is in
 * apps/api/src/tests/kon-roles-postgres.test.ts.
 */
import { describe, expect, it } from "vitest";

import {
  konGrantPlan,
  konReachReport,
  konRoleName,
  konRoleSql,
  konRolesProblem,
  parseRead,
  tablesLeftBy,
  tablesNamedIn,
} from "../../apps/api/src/lib/kon-roles";

const crm = {
  id: "kon-crm",
  tables: ["crm_deals", { name: "crm_contacts", label: "Contacts" }],
  database: { reads: ["auth_users(id, name)", "media"] },
};

describe("the role of a kon", () => {
  it("is named after the short id", () => {
    expect(konRoleName("kon-crm")).toBe("kitsuden_kon_crm");
    expect(konRoleName("kon-academy-lms")).toBe("kitsuden_kon_academy_lms");
  });

  it("is refused for anything that is not a kon id", () => {
    expect(() => konRoleName('kon-x"; DROP ROLE postgres; --')).toThrow();
    expect(() => konRoleName("crm")).toThrow();
    expect(() => konRoleName(`kon-${"a".repeat(80)}`)).toThrow();
  });
});

describe("database.reads", () => {
  it("reads a table, or a table with columns", () => {
    expect(parseRead("media")).toEqual({ table: "media" });
    expect(parseRead("auth_users(id, name)")).toEqual({
      table: "auth_users",
      columns: ["id", "name"],
    });
  });

  it("refuses what is not a plain identifier", () => {
    for (const entry of ["", "auth_users()", "auth_users(id; drop)", 'x" TO PUBLIC', "A.b", 7]) {
      expect(parseRead(entry)).toBeNull();
    }
  });

  it("says why a manifest cannot be planned", () => {
    expect(konRolesProblem(crm)).toBeNull();
    expect(konRolesProblem({ id: "crm" })).toMatch(/kon id/);
    expect(konRolesProblem({ id: "kon-x", tables: ["Bad-Name"] })).toMatch(/identifier/);
    expect(konRolesProblem({ id: "kon-x", database: { reads: "media" } })).toMatch(/list/);
    expect(konRolesProblem({ id: "kon-x", database: { reads: ["a b"] } })).toMatch(/table\(col/);
    expect(
      konRolesProblem({ id: "kon-x", tables: ["x_rows"], database: { reads: ["x_rows"] } })
    ).toMatch(/own table/);
  });
});

describe("the statements", () => {
  const plan = konGrantPlan(crm);
  const options = {
    appRole: "kitsuden_app",
    existingTables: new Set(["crm_deals", "crm_contacts", "auth_users", "media", "crm_stages"]),
    sequences: ["crm_deals_number_seq"],
  };
  const sql = konRoleSql(plan, options);

  it("create a role that cannot log in and that the application may switch to", () => {
    expect(sql[0]).toContain('CREATE ROLE "kitsuden_kon_crm" NOLOGIN');
    expect(sql).toContain('GRANT "kitsuden_kon_crm" TO "kitsuden_app"');
  });

  it("revoke before granting, so a table dropped from the manifest is lost", () => {
    const revoke = sql.findIndex((s) => s.startsWith("REVOKE ALL ON ALL TABLES"));
    const grant = sql.findIndex((s) => s.startsWith("GRANT SELECT, INSERT"));
    expect(revoke).toBeGreaterThan(-1);
    expect(revoke).toBeLessThan(grant);
  });

  it("give full access to its own tables and read access to what it declares", () => {
    expect(sql).toContain(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "public"."crm_deals" TO "kitsuden_kon_crm"'
    );
    expect(sql).toContain(
      'GRANT SELECT ("id", "name") ON TABLE "public"."auth_users" TO "kitsuden_kon_crm"'
    );
    expect(sql).toContain('GRANT SELECT ON TABLE "public"."media" TO "kitsuden_kon_crm"');
    expect(sql).toContain(
      'GRANT USAGE, SELECT ON SEQUENCE "public"."crm_deals_number_seq" TO "kitsuden_kon_crm"'
    );
  });

  it("grant nothing for a foreign key: only what the manifest declares", () => {
    expect(sql.filter((s) => s.includes('"auth_users"'))).toEqual([
      'GRANT SELECT ("id", "name") ON TABLE "public"."auth_users" TO "kitsuden_kon_crm"',
    ]);
    expect(sql.some((s) => s.includes('"crm_stages"'))).toBe(false);
  });

  it("never write to a table that is not its own", () => {
    const writes = sql.filter((s) => /INSERT|UPDATE|DELETE/.test(s) && !s.startsWith("REVOKE"));
    expect(writes.every((s) => /"crm_(deals|contacts)"/.test(s))).toBe(true);
  });

  it("skip a table the database does not have yet", () => {
    const partial = konRoleSql(plan, { ...options, existingTables: new Set(["crm_deals"]) });
    expect(partial.some((s) => s.includes('"crm_contacts"'))).toBe(false);
  });
});

describe("what a kon's code names", () => {
  const known = new Set(["crm_deals", "auth_users", "media", "shop_orders", "public", "if"]);

  it("finds tables where SQL and Drizzle put them", () => {
    const source = `
      await sql\`SELECT d.* FROM crm_deals d JOIN "auth_users" u ON u.id = d.owner\`;
      await sql\`INSERT INTO public.shop_orders (id) VALUES (1)\`;
      export const media = pgTable("media", {});
      const note = "the deals table"; // crm_deals mentioned, not queried here
    `;
    expect([...tablesNamedIn(source, known)].sort()).toEqual([
      "auth_users",
      "crm_deals",
      "media",
      "shop_orders",
    ]);
  });

  it("does not take SQL's own words for tables", () => {
    const source = "REVOKE ALL ON x FROM PUBLIC; DROP TABLE IF EXISTS old_thing;";
    expect(tablesNamedIn(source, known).size).toBe(0);
  });

  it("follows a migration chain to the tables it leaves", () => {
    const left = tablesLeftBy([
      'CREATE TABLE IF NOT EXISTS "cursos" (id int); CREATE TABLE temp_import (id int);',
      "ALTER TABLE cursos RENAME TO courses; DROP TABLE IF EXISTS temp_import;",
    ]);
    expect(left).toEqual(["courses"]);
  });

  it("reports what is outside the grants, whose it is, and the grants nobody uses", () => {
    const owners = new Map([
      ["crm_deals", "kon-crm"],
      ["crm_contacts", "kon-crm"],
      ["auth_users", "core"],
      ["media", "core"],
      ["shop_orders", "kon-ecommerce"],
    ]);
    const report = konReachReport(
      konGrantPlan(crm),
      [
        { path: "crm.deals.ts", source: "FROM crm_deals JOIN auth_users; asSystem(() => 1)" },
        { path: "crm.bridge.ts", source: "SELECT 1 FROM shop_orders" },
      ],
      owners
    );
    expect(report.undeclared).toEqual([
      { table: "shop_orders", owner: "kon-ecommerce", files: ["crm.bridge.ts"] },
    ]);
    expect(report.unusedReads).toEqual(["media"]);
    expect(report.systemCalls).toBe(1);
  });
});
