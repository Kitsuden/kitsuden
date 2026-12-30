/**
 * Running an operation on behalf of a person: which operations can be delegated,
 * which agents may do it, and with which of their scopes (docs/agents/permissions.md).
 */

import {
  BROAD_CORE_SCOPES,
  carriesOnBehalf,
  concedeScope,
  defineOperation,
  isDelegable,
  normalizeScopes,
  SCOPE_ON_BEHALF,
  type KonOperation,
} from "@kitsuden/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

const accounts = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }));
vi.mock("../../apps/api/src/db", () => ({
  db: {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => accounts.rows }) }),
    }),
  },
}));

import { effectiveScopes } from "../../apps/api/src/lib/oauth/tokens";
import { delegatedScopes, delegateOf } from "../../apps/api/src/services/agent-delegation";
import { narrowScopes } from "../../apps/api/src/services/agent-short-tokens";
import { runInRequestScope } from "../../packages/engine/src/request-scope";
import { rlsTransaction } from "../../packages/engine/src/rls-request";

const declared = (over: Partial<KonOperation>): KonOperation =>
  ({
    id: "list-rows",
    method: "GET",
    route: "/rows",
    summary: "List rows",
    description: "The rows there are.",
    access: "session",
    permission: { scopes: ["qa:read"] },
    delegable: true,
    output: { status: 204 },
    handle: () => undefined,
    ...over,
  }) as KonOperation;

describe("an operation that can be delegated", () => {
  it("is a GET with a permission", () => {
    expect(isDelegable(defineOperation(declared({})))).toBe(true);
  });

  it("is only the one its author marked", () => {
    expect(isDelegable(defineOperation(declared({ delegable: undefined })))).toBe(false);
    expect(isDelegable(defineOperation(declared({ delegable: false })))).toBe(false);
  });

  const refused: [string, Partial<KonOperation>][] = [
    ["a POST", { method: "POST" }],
    ["a POST that changes nothing", { method: "POST", readOnly: true }],
    ["one without permission", { permission: undefined }],
    ["one with a resource scope", { permission: { resourceScope: () => "datasets:x:read" } }],
  ];
  for (const [what, over] of refused) {
    it(`is not ${what}: declaring it throws, and it does not count if declared by hand`, () => {
      expect(() => defineOperation(declared(over))).toThrow(/'list-rows': delegable/);
      expect(isDelegable(declared(over))).toBe(false);
    });
  }
});

describe("user:on-behalf", () => {
  it("is held only by its exact name", () => {
    expect(SCOPE_ON_BEHALF).toBe("user:on-behalf");
    expect(carriesOnBehalf(["user:on-behalf"])).toBe(true);
    expect(carriesOnBehalf(["admin", "user:on-behalf"])).toBe(true);
    for (const scopes of [
      undefined,
      [],
      ["admin"],
      ["admin:*"],
      ["user:*"],
      ["*:on-behalf"],
      ["user:act"],
      ["user:on-behalf", "!user:*"],
      ["user:on-behalf", "!user:on-behalf"],
      ["user:on-behalf", "!*:on-behalf"],
    ]) {
      expect(carriesOnBehalf(scopes), JSON.stringify(scopes)).toBe(false);
    }
  });

  it("is not given by `admin` or a wildcard to a credential derived from the agent either", () => {
    // The agent lost the scope after its run's credential was minted, and keeps `admin`.
    expect(effectiveScopes(["admin"], ["admin", SCOPE_ON_BEHALF])).toEqual(["admin"]);
    expect(effectiveScopes(["admin", SCOPE_ON_BEHALF], [SCOPE_ON_BEHALF])).toEqual([
      SCOPE_ON_BEHALF,
    ]);
    expect(narrowScopes(["admin"], [SCOPE_ON_BEHALF])).toEqual({
      ok: false,
      outside: [SCOPE_ON_BEHALF],
    });
    expect(concedeScope(["user:*"], SCOPE_ON_BEHALF)).toBe(false);
    // What `admin` gave before, it still gives.
    expect(concedeScope(["admin"], "user:act")).toBe(true);
    expect(concedeScope(["user:*"], "user:act")).toBe(true);
  });

  it("can be stored", () => {
    expect(normalizeScopes([SCOPE_ON_BEHALF])).toEqual([SCOPE_ON_BEHALF]);
    expect(() => normalizeScopes([...BROAD_CORE_SCOPES])).not.toThrow();
  });

  it("is offered by the panel, since nothing else grants it", () => {
    expect(BROAD_CORE_SCOPES).toContain(SCOPE_ON_BEHALF);
  });
});

describe("delegateOf", () => {
  const SCOPES = ["admin", "crm:read", "!crm:delete"];
  const account = (role: string) => ({ id: "u1", role, name: "Ana", email: "ana@example.com" });
  beforeEach(() => {
    accounts.rows = [];
  });

  it("an editor: every denial, and only the grants an editor can delegate", async () => {
    accounts.rows = [account("editor")];
    expect(await delegateOf("u1", SCOPES)).toEqual({
      ok: true,
      person: { userId: "u1", role: "editor", name: "Ana", email: "ana@example.com" },
      scopes: ["crm:read", "!crm:delete"],
    });
  });

  it("an administrator: all of them", async () => {
    accounts.rows = [account("admin")];
    expect(await delegateOf("u1", SCOPES)).toMatchObject({ ok: true, scopes: SCOPES });
  });

  it("any other account, or none: refused, with the reason", async () => {
    accounts.rows = [account("user")];
    expect(await delegateOf("u1", SCOPES)).toEqual({
      ok: false,
      reason: expect.stringContaining("administrator or an editor"),
    });
    accounts.rows = [];
    expect(await delegateOf("gone", SCOPES)).toEqual({
      ok: false,
      reason: expect.stringContaining("no longer exists"),
    });
    expect(await delegateOf("", SCOPES)).toMatchObject({ ok: false });
  });

  it("a pattern that covers what only an administrator can delegate goes too", () => {
    expect(delegatedScopes("editor", ["admin:*", "mcp:*", "*:admin", "mcp:read", "!x:*"])).toEqual([
      "mcp:read",
      "!x:*",
    ]);
  });
});

describe("what Postgres is told", () => {
  /** The `set_config` values a request's transaction sends for this user. */
  async function settings(user: Record<string, unknown>) {
    const sent: Record<string, string> = {};
    const tx = {
      execute: async (query: { queryChunks: unknown[] }) => {
        const chunks = query.queryChunks.map((c) =>
          typeof c === "string" ? { value: c } : { text: (c as { value: string[] }).value[0] }
        );
        chunks.forEach((c, i) => {
          const name = "text" in c && c.text?.match(/set_config\('([a-z_.]+)', $/)?.[1];
          if (name) sent[name] = (chunks[i + 1] as { value: string }).value;
        });
        return { rows: [] };
      },
      transaction: async (fn: (t: unknown) => Promise<unknown>) => fn(tx),
    };
    const c = { get: (k: string) => (k === "user" ? user : undefined), req: { method: "GET" } };
    await runInRequestScope({}, () => rlsTransaction(tx as never)(c as never, async () => {}));
    return sent;
  }

  it("a person with an agent acting for them: the agent under its own names, never app.agent_scopes", async () => {
    const actingAgent = { id: "a1", scopes: ["crm:read", "!crm:delete"] };
    const person = {
      "app.current_user_id": "u1",
      "app.current_user_role": "editor",
      "app.acting_agent_id": "a1",
      "app.acting_agent_scopes": "crm:read,!crm:delete",
    };
    expect(await settings({ id: "u1", role: "editor", actingAgent })).toEqual(person);
    // Not even if something left scopes on the user.
    expect(await settings({ id: "u1", role: "editor", actingAgent, scopes: ["admin"] })).toEqual(
      person
    );
  });

  it("an agent as itself: as before", async () => {
    expect(await settings({ id: "a1", role: "agent", scopes: ["crm:read"] })).toEqual({
      "app.current_user_id": "a1",
      "app.current_user_role": "agent",
      "app.agent_scopes": "crm:read",
    });
  });
});
