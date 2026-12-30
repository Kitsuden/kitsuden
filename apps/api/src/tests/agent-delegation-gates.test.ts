/**
 * An operation run on behalf of a person passes the gates twice: as the agent
 * (nothing runs) and as the person (it runs). On the test Postgres, as the
 * application role: as the superuser, row security would filter nothing.
 */

import { defineOperation, type KonContext, type OperationContext } from "@kitsuden/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import { definePolicy } from "../../../../packages/engine/src/authz";
import { isEffectiveAdmin } from "../../../../packages/engine/src/effective-actor";
import {
  operationsRouter,
  registerMountedOperations,
  type AnyOperation,
} from "../../../../packages/engine/src/operations";
import { useUser } from "../../../../packages/engine/src/request-scope";
import { theRequestDb } from "../../../../packages/engine/src/rls-request";
import { db } from "../db";
import { agentAuditLogs, agentIdentities, authUsers, dataEntries, dataSets } from "../db/schema";
import {
  guideResources,
  operationTools,
  runOperationTool,
  type McpResult,
  type SessionAgent,
} from "../lib/operations-mcp";
import { createTestKonContext } from "../lib/test-kon-context";
import { requireAuth, optionalAuth } from "../middleware/auth";
import { ADMIN_ONLY_ROUTES } from "../middleware/auth-guard";
import { flushAgentAudit, logToolCall } from "../services/agent-audit";
import { createAgent } from "../services/agent-auth";
import { delegateOf, type Delegate } from "../services/agent-delegation";

import { ensureAppRole, generateTestId, isDatabaseAvailable } from "./setup";

const KON = "kon-qa-delegation";
const ADMIN_KON = "kon-qa-delegation-admin";
const MOUNT = "/api/qa-delegation";
const ADMIN_MOUNT = "/api/qa-delegation-admin";
const T = "qa-delegation__";

const requestDb = theRequestDb(db);
/** The operations that ran, by id: a refused one must not be here. */
const ran: string[] = [];

/** Leaves the superuser the test connects as: from here on, row security applies. */
const asTheApplication = () => requestDb.execute(sql`SET LOCAL ROLE kitsuden_app`);
async function rows(query: ReturnType<typeof sql>) {
  await asTheApplication();
  return (await requestDb.execute(query)).rows;
}
const listRows = () => rows(sql`SELECT id, owner_id FROM qa_delegation_rows ORDER BY id`);

/** Everything a kon can read about who is calling. */
async function whoIsCalling(h: OperationContext) {
  const get = (k: string) => (h.c.get as (k: string) => unknown)(k);
  const [settings] = await rows(sql`SELECT
    current_setting('app.current_user_id', true) AS user_id,
    current_setting('app.current_user_role', true) AS user_role,
    coalesce(current_setting('app.agent_scopes', true), '') AS agent_scopes,
    current_setting('app.acting_agent_id', true) AS acting_id,
    current_setting('app.acting_agent_scopes', true) AS acting_scopes`);
  return {
    settings,
    user: h.user,
    agent: get("agent") ?? null,
    session: get("session") ?? null,
    actingAgent: get("actingAgent") ?? null,
    roleIds: get("userRoleIds") ?? null,
    env: Object.keys((h.c.env as object | undefined) ?? {}),
    requestUser: useUser(),
  };
}

const DATASET = generateTestId().toLowerCase();
let datasetId = "";

const byScope = { scopes: ["qa-delegation:read"], roles: ["admin", "editor"] };
const reads = (id: string, over: Partial<AnyOperation>): AnyOperation => {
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

definePolicy("qa-delegation-row", {
  // Only people: an agent needs the scope `qa-delegation-row:view`.
  view: (u) => u?.role === "admin" || u?.role === "editor",
  // Reads the row, so the handler decides.
  open: (u, row: { owner_id?: string }) => row.owner_id === u?.id,
});

const operations: AnyOperation[] = [
  reads("list-rows", { guide: { whenToUse: "To see the rows." } }),
  reads("admin-rows", { permission: { scopes: ["qa-delegation:read"], roles: ["admin"] } }),
  reads("not-marked", { delegable: false }),
  reads("create-row", { method: "POST", delegable: false, unpaginated: undefined }),
  reads("who", { handle: (_i, h) => whoIsCalling(h) }),
  reads("dataset", {
    handle: () => rows(sql`SELECT id FROM data_entries WHERE data_set_id = ${datasetId}::uuid`),
  }),
  reads("in-handler", {
    permission: { policy: { resource: "qa-delegation-row", action: "open", inHandler: true } },
    handle: async (_i, h) => {
      const all = await listRows();
      await h.authorize(all[0]);
      return all;
    },
  }),
  reads("broken", {
    handle: (_i, h) => h.c.json({ error: "SELECT secret_column FROM hidden_table" }, 500),
  }),
  reads("stream", {
    output: { flow: true, schema: z.any() },
    unpaginated: undefined,
    handle: async function* () {
      yield await rows(sql`SELECT id,
        coalesce(current_setting('app.agent_scopes', true), '') AS agent_scopes,
        current_setting('app.acting_agent_id', true) AS acting_id FROM qa_delegation_rows`);
    } as never,
  }),
];
const adminOperations: AnyOperation[] = [
  reads("list-rows", {
    permission: {
      scopes: ["qa-delegation-admin:read"],
      roles: ["admin", "editor"],
      policy: { resource: "qa-delegation-row", action: "view" },
    },
  }),
];

const ctx = createTestKonContext({
  auth: { requireAuth, optionalAuth } as unknown as KonContext["auth"],
  db: { instance: db } as unknown as KonContext["db"],
});
const router = operationsRouter(KON, operations, ctx);
const adminRouter = operationsRouter(ADMIN_KON, adminOperations, ctx);

let dbAvailable = false;
const people = {} as Record<"editor" | "other" | "admin", Delegate>;
let agentId = "";

function agent(scopes: string[], onBehalfOf?: Delegate, over: Partial<SessionAgent> = {}) {
  const a: SessionAgent = {
    agentId,
    agentName: "QA delegation",
    apiKeyId: "key",
    scopes,
    allowedTools: [],
    onBehalfOf,
    ...over,
  };
  return a;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each operation answers its own shape
type Answer = { status?: number; code?: string; data?: any };
const answer = (r: McpResult | null) => r!.structuredContent as Answer;

/** Refused with a 403, and the handler did not run. */
async function refused(tool: string, a: SessionAgent) {
  ran.length = 0;
  const r = await runOperationTool(tool, {}, a);
  expect(r?.isError, JSON.stringify(r)).toBe(true);
  expect(answer(r)).toMatchObject({ status: 403, code: "KITSUDEN_E_FORBIDDEN" });
  expect(ran).toEqual([]);
  return r!.content[0]!.text;
}

/** Ran once, and what it answered. */
async function allowed(tool: string, a: SessionAgent) {
  ran.length = 0;
  const r = await runOperationTool(tool, {}, a);
  expect(r?.isError, JSON.stringify(r)).toBeUndefined();
  expect(ran).toHaveLength(1);
  return answer(r).data;
}

const ids = (data: { id: string }[]) => data.map((r) => r.id);

beforeAll(async () => {
  dbAvailable = await isDatabaseAvailable();
  if (!dbAvailable) return;
  for (const [key, role] of [
    ["editor", "editor"],
    ["other", "editor"],
    ["admin", "admin"],
  ] as const) {
    const id = generateTestId();
    await db
      .insert(authUsers)
      .values({ id, name: `QA ${key}`, email: `${id}@example.com`, role } as never);
    const found = await delegateOf(id, []);
    if (!found.ok) throw new Error(found.reason);
    people[key] = found.person;
  }
  const created = await createAgent({ name: `qa-delegation-${generateTestId()}`, scopes: [] });
  agentId = created.agent.id;

  await db.execute(sql`DROP TABLE IF EXISTS qa_delegation_rows`);
  await db.execute(
    sql`CREATE TABLE qa_delegation_rows (id text PRIMARY KEY, owner_id text NOT NULL)`
  );
  await db.execute(sql`ALTER TABLE qa_delegation_rows ENABLE ROW LEVEL SECURITY`);
  // The usual policy of an owned table: its owner, or whoever administers the kon.
  await db.execute(sql`CREATE POLICY qa_delegation_owner ON qa_delegation_rows USING (
    owner_id = current_setting('app.current_user_id', true)
    OR kitsuden_effective_admin('qa-delegation'))`);
  await db.execute(sql`INSERT INTO qa_delegation_rows VALUES
    ('of-the-editor', ${people.editor.userId}), ('of-the-other', ${people.other.userId})`);

  // A private dataset: only an administrator, or an agent with its scope, reads it.
  const [ds] = await db
    .insert(dataSets)
    .values({
      name: DATASET,
      slug: DATASET,
      schema: { fields: [] },
      policyJson: { readAccess: "admin", writeAccess: "admin" },
    } as never)
    .returning();
  datasetId = ds!.id;
  await db
    .insert(dataEntries)
    .values({ dataSetId: datasetId, title: "private", data: { title: "private" } } as never);

  // Otherwise the suite would pass proving nothing.
  expect(await ensureAppRole()).toBe(true);
  registerMountedOperations(KON, MOUNT, operations, router);
  registerMountedOperations(ADMIN_KON, ADMIN_MOUNT, adminOperations, adminRouter);
  ADMIN_ONLY_ROUTES.push({ prefix: ADMIN_MOUNT });
}, 60_000);

beforeEach(() => {
  ran.length = 0;
});

afterAll(async () => {
  registerMountedOperations(KON, MOUNT, [], router);
  registerMountedOperations(ADMIN_KON, ADMIN_MOUNT, [], adminRouter);
  const rule = ADMIN_ONLY_ROUTES.findIndex((r) => r.prefix === ADMIN_MOUNT);
  if (rule >= 0) ADMIN_ONLY_ROUTES.splice(rule, 1);
  if (!dbAvailable) return;
  await db.execute(sql`DROP TABLE IF EXISTS qa_delegation_rows`);
  await db.delete(dataSets).where(eq(dataSets.id, datasetId));
  await db.delete(agentIdentities).where(eq(agentIdentities.id, agentId));
  await db.delete(authUsers).where(
    inArray(
      authUsers.id,
      Object.values(people).map((p) => p.userId)
    )
  );
});

const READ = ["qa-delegation:read"];
/** Opens the whole kon: the agent itself reads every row. */
const WHOLE = ["qa-delegation:*"];

describe("on behalf of a person: whose rows", () => {
  it("an editor's: theirs. Another person's row exists and stays hidden", async () => {
    if (!dbAvailable) return;
    // Both rows are there, and the agent as itself reads both.
    expect(ids(await allowed(`${T}list-rows`, agent(WHOLE)))).toEqual([
      "of-the-editor",
      "of-the-other",
    ]);
    expect(ids(await allowed(`${T}list-rows`, agent(WHOLE, people.editor)))).toEqual([
      "of-the-editor",
    ]);
    expect(ids(await allowed(`${T}list-rows`, agent(READ, people.editor)))).toEqual([
      "of-the-editor",
    ]);
    expect(ids(await allowed(`${T}list-rows`, agent(READ, people.other)))).toEqual([
      "of-the-other",
    ]);
  });

  it("an administrator's: what the administrator sees", async () => {
    if (!dbAvailable) return;
    // The agent as itself reads none with this scope.
    expect(await allowed(`${T}list-rows`, agent(READ))).toEqual([]);
    expect(ids(await allowed(`${T}list-rows`, agent(READ, people.admin)))).toEqual([
      "of-the-editor",
      "of-the-other",
    ]);
  });

  it("a dataset open only to the agent is not open to the person", async () => {
    if (!dbAvailable) return;
    const scopes = [...READ, `datasets:${DATASET}:read`];
    expect(await allowed(`${T}dataset`, agent(scopes))).toHaveLength(1);
    expect(await allowed(`${T}dataset`, agent(scopes, people.editor))).toEqual([]);
    expect(await allowed(`${T}dataset`, agent(["admin"], people.admin))).toHaveLength(1);
  });

  it("each step of a stream too", async () => {
    if (!dbAvailable) return;
    const events = await allowed(`${T}stream`, agent(WHOLE, people.editor));
    expect(events[0]).toEqual([{ id: "of-the-editor", agent_scopes: "", acting_id: agentId }]);
  });
});

describe("on behalf of a person: both must be allowed", () => {
  it("the agent lacks the permission: refused, though the editor has it", async () => {
    if (!dbAvailable) return;
    await refused(`${T}list-rows`, agent(["mcp:read"], people.editor));
    await refused(`${T}list-rows`, agent([], people.admin));
  });

  it("the person lacks it: refused, though the agent has it", async () => {
    if (!dbAvailable) return;
    await allowed(`${T}admin-rows`, agent(READ));
    await refused(`${T}admin-rows`, agent(READ, people.editor));
    await allowed(`${T}admin-rows`, agent(READ, people.admin));
  });

  it("a denial of the agent wins", async () => {
    if (!dbAvailable) return;
    for (const denial of ["!qa-delegation:*", "!kon:qa-delegation:*", "!kon:*:list-rows"]) {
      await refused(`${T}list-rows`, agent([...READ, denial], people.editor));
      await refused(`${T}list-rows`, agent(["admin", denial], people.admin));
    }
  });

  it("a grant the person could not give the agent does not count, even if the caller did not remove it", async () => {
    if (!dbAvailable) return;
    await allowed(`${T}list-rows`, agent(["admin"]));
    await refused(`${T}list-rows`, agent(["admin"], people.editor));
    await allowed(`${T}list-rows`, agent(["admin"], people.admin));
  });

  it("a permission the handler decides is asked of the agent before", async () => {
    if (!dbAvailable) return;
    await refused(`${T}in-handler`, agent(["mcp:read"], people.editor));
    const opens = ["qa-delegation-row:open"];
    expect(ids(await allowed(`${T}in-handler`, agent(opens, people.editor)))).toEqual([
      "of-the-editor",
    ]);
  });

  it("outside the agent's allowed tools: refused", async () => {
    if (!dbAvailable) return;
    const only = { allowedTools: [`${T}who`] };
    await refused(`${T}list-rows`, agent(READ, people.editor, only));
  });
});

describe("on behalf of a person: a prefix only administrators enter", () => {
  const LIST = "qa-delegation-admin__list-rows";

  it("an editor does not, though the agent does", async () => {
    if (!dbAvailable) return;
    for (const scopes of [["admin"], ["qa-delegation-admin:*"], ["qa-delegation-admin:read"]]) {
      await allowed(LIST, agent(scopes));
      await refused(LIST, agent(scopes, people.editor));
    }
  });

  it("nor does the agent, though the administrator does", async () => {
    if (!dbAvailable) return;
    // The kon's policy grants it the operation; nothing opens the prefix to it.
    const scopes = ["qa-delegation-row:view"];
    await refused(LIST, agent(scopes));
    await refused(LIST, agent(scopes, people.admin));
    await allowed(LIST, agent(["qa-delegation-admin:read"], people.admin));
  });
});

describe("on behalf of a person: only what is marked", () => {
  it("another GET and a POST are refused, and run for the agent as itself", async () => {
    if (!dbAvailable) return;
    for (const tool of [`${T}not-marked`, `${T}create-row`]) {
      await allowed(tool, agent(READ));
      expect(await refused(tool, agent(READ, people.editor))).toContain("on behalf of a person");
      await refused(tool, agent(["admin"], people.admin));
    }
  });

  it("it is offered only what both can use", async () => {
    if (!dbAvailable) return;
    const offered = async (a: SessionAgent) =>
      (await operationTools(a)).map((t) => t.name).filter((n) => n.startsWith(T));
    expect(await offered(agent(READ, people.editor))).toEqual([
      `${T}list-rows`,
      `${T}who`,
      `${T}dataset`,
      `${T}broken`,
      `${T}stream`,
    ]);
    expect(await offered(agent(READ, people.admin))).toContain(`${T}admin-rows`);
    expect(await offered(agent(["qa-delegation-row:open"], people.editor))).toEqual([
      `${T}in-handler`,
    ]);
    expect(await offered(agent(["mcp:read"], people.admin))).toEqual([]);
    expect(await offered(agent(["admin"], people.editor))).toEqual([]);
    // As itself: everything it can use, marked or not.
    expect(await offered(agent(READ))).toHaveLength(operations.length);

    const guides = async (a: SessionAgent) =>
      (await guideResources(a)).filter((g) => g.name.includes(T));
    expect(await guides(agent(READ, people.editor))).toHaveLength(1);
    expect(await guides(agent(["mcp:read"], people.editor))).toEqual([]);
  });
});

describe("on behalf of a person: what the kon sees", () => {
  const SCOPES = ["qa-delegation:*", "mcp:admin", "!crm:delete"];
  const KEPT = ["qa-delegation:*", "!crm:delete"];

  it("the person, with the agent only under its own names", async () => {
    if (!dbAvailable) return;
    const { editor } = people;
    const seen = await allowed(`${T}who`, agent(SCOPES, editor));
    expect(seen).toEqual({
      settings: {
        user_id: editor.userId,
        user_role: "editor",
        agent_scopes: "",
        acting_id: agentId,
        acting_scopes: KEPT.join(","),
      },
      user: {
        id: editor.userId,
        role: "editor",
        name: editor.name,
        email: editor.email,
        image: null,
        actingAgent: { id: agentId, scopes: KEPT },
      },
      agent: null,
      session: null,
      actingAgent: { agentId, agentName: "QA delegation", scopes: KEPT },
      roleIds: ["editor"],
      env: [],
      requestUser: { id: editor.userId, role: "editor" },
    });
  });

  it("without a person: the agent, as before", async () => {
    if (!dbAvailable) return;
    const seen = await allowed(`${T}who`, agent(SCOPES));
    expect(seen).toMatchObject({
      settings: { user_id: agentId, user_role: "agent", agent_scopes: SCOPES.join(",") },
      user: { id: agentId, role: "agent", scopes: SCOPES },
      agent: { agentId, scopes: SCOPES, keyId: "key" },
      actingAgent: null,
      roleIds: null,
      requestUser: { id: agentId, role: "agent", scopes: SCOPES, keyId: "key" },
    });
    expect(seen.settings.acting_id || null).toBeNull();
  });
});

describe("on behalf of a person: what is recorded", () => {
  it("a refusal at the agent's pass runs nothing and writes no audit row", async () => {
    if (!dbAvailable) return;
    const audited = async () => {
      await flushAgentAudit();
      return db.select().from(agentAuditLogs).where(eq(agentAuditLogs.agentId, agentId));
    };
    const before = (await audited()).length;
    await refused(
      "qa-delegation-admin__list-rows",
      agent(["qa-delegation-row:view"], people.admin)
    );
    await allowed(`${T}list-rows`, agent(READ, people.editor));
    expect(await audited()).toHaveLength(before);
  });

  it("a tool call is the agent's, and says for whom", async () => {
    if (!dbAvailable) return;
    const tool = `${T}list-rows`;
    logToolCall(agentId, "key", tool, ["q"], 1, true, undefined, people.editor.userId);
    logToolCall(agentId, "key", tool, ["q"], 1, true);
    await flushAgentAudit();
    const logged = await db
      .select()
      .from(agentAuditLogs)
      .where(and(eq(agentAuditLogs.agentId, agentId), eq(agentAuditLogs.resource, tool)))
      .orderBy(agentAuditLogs.seq);
    expect(logged.map((r) => [r.agentId, r.details])).toEqual([
      [agentId, { args: ["q"], onBehalfOf: people.editor.userId }],
      [agentId, { args: ["q"] }],
    ]);
  });

  it("in production, a server error keeps its detail from the agent, even for an administrator", async () => {
    if (!dbAvailable) return;
    const KEY = "NODE_ENV";
    const env = process.env[KEY];
    process.env[KEY] = "production";
    try {
      const forAdmin = await runOperationTool(`${T}broken`, {}, agent(["admin"], people.admin));
      expect(answer(forAdmin)).toMatchObject({ status: 500 });
      expect(JSON.stringify(forAdmin)).not.toContain("secret_column");
      // An `admin` agent acting as itself does get it.
      const itself = await runOperationTool(`${T}broken`, {}, agent(["admin"]));
      expect(JSON.stringify(itself)).toContain("secret_column");
    } finally {
      process.env[KEY] = env;
    }
  });
});
