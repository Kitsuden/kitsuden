/**
 * The engine and the API read scopes with the same rules
 * ============================================================================
 *
 * `hasScope` lives in the API (`services/agent-auth.ts`) and decides whether an agent
 * can use a tool. `scopeConcede` lives in the engine and decides whether a
 * scope grants a policy action. They have to be written twice because the engine
 * cannot import from the app.
 *
 * Two copies of a security rule are a recipe for one to fall behind: the day
 * someone adds a wildcard to one and not the other, an agent
 * will be able to do through one door what the other denies it. This test runs the
 * same table of cases through both.
 */

import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { scopeConcede } from "@kitsuden/engine";
import { SCOPE_ON_BEHALF } from "@kitsuden/shared";
import { describe, expect, it, vi } from "vitest";

// `agent-auth.ts` imports the database and the audit module on load. Only the pure
// function matters here, so they are replaced with empty modules.
vi.mock("../../apps/api/src/db", () => ({ db: {} }));
vi.mock("../../apps/api/src/services/agent-audit", () => ({
  logAuthSuccess: () => undefined,
  logAuthFailure: () => undefined,
  logRateLimited: () => undefined,
  logAgentAction: () => undefined,
}));

import { hasScope } from "../../apps/api/src/services/agent-auth";

const CASES: [scopes: string[], required: string][] = [
  [["esports:manage"], "esports:manage"],
  [["esports:manage"], "esports:view"],
  [["esports:*"], "esports:view"],
  [["esports:*"], "tierlist:view"],
  [["*:view"], "esports:view"],
  [["*:view"], "esports:manage"],
  [["admin:*"], "any:thing"],
  [["admin"], "any:thing"],
  [[], "esports:manage"],
  [["read:*"], "read:users"],
  [["read:*"], "write:users"],
  [["esports"], "esports:manage"],
  [["esports:man"], "esports:manage"],
  [["gate:access-admin"], "gate:access-admin"],
  // Wildcard in the middle and denials (both read the rule from shared)
  [["datasets:*:read"], "datasets:clients:read"],
  [["datasets:*:read"], "datasets:clients:write"],
  [["admin", "!esports:manage"], "esports:manage"],
  [["esports:*", "!esports:manage"], "esports:view"],
  [["*:*"], "any:thing"],
];

describe("same answers in the engine and in the API", () => {
  for (const [scopes, required] of CASES) {
    it(`[${scopes.join(", ") || "no scopes"}] → ${required}`, () => {
      const api = hasScope({ scopes } as never, required);
      expect(scopeConcede(scopes, required), "the engine and the API disagree").toBe(api);
    });
  }
});

/**
 * THE ONE EXCEPTION between TypeScript and SQL. `user:on-behalf` is granted only by its own name,
 * so an `admin` agent does not have it; `kitsuden_agent_grants` does not know that and says yes.
 * It is left so because it is not a question for the database: the API asks it before a run acts
 * for a person, and that run does not set `app.agent_scopes`, the only thing the function reads.
 * The second test holds that reason up: the day some SQL asks for the scope, the function has to
 * learn the exception.
 */
describe("user:on-behalf, which `admin` does not grant", () => {
  const ROOT = resolve(__dirname, "../..");
  const DB = resolve(ROOT, "apps/api/src/db");

  it("TypeScript refuses it to `admin` and the SQL function does not", async () => {
    expect(scopeConcede(["admin"], SCOPE_ON_BEHALF)).toBe(false);
    expect(hasScope({ scopes: ["admin"] } as never, SCOPE_ON_BEHALF)).toBe(false);
    const pg = new PGlite();
    await pg.exec(readFileSync(resolve(DB, "agent-functions.sql"), "utf8"));
    await pg.query("SELECT set_config('app.agent_scopes', 'admin', false)");
    const { rows } = await pg.query("SELECT kitsuden_agent_grants($1) AS granted", [
      SCOPE_ON_BEHALF,
    ]);
    expect(rows).toEqual([{ granted: true }]);
    await pg.close();
  });

  it("no SQL of the core asks for it", () => {
    const files = [DB, resolve(ROOT, "packages/core")].flatMap((folder) =>
      readdirSync(folder, { recursive: true, encoding: "utf8" })
        .filter((f) => f.endsWith(".sql") && !f.includes("node_modules"))
        .map((f) => resolve(folder, f))
    );
    expect(files.length).toBeGreaterThan(50);
    expect(files.filter((f) => readFileSync(f, "utf8").includes(SCOPE_ON_BEHALF))).toEqual([]);
  });
});
