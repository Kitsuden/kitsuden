/**
 * `agents:activity`: who may listen, and what never leaves (lib/agent-activity.ts).
 *
 *   · subscribe: admins and editors with a session; every other role, a role on a
 *     socket without a user, and anonymous sockets are refused; look-alike names
 *     are not channels;
 *   · delivery: admins get every type, editors never `write.blocked`; a socket whose
 *     role changed is closed by the sweep and gets nothing;
 *   · content: an event is REBUILT from its fixed fields, so a notification that
 *     carries a body, diff, reason, prompt, tokens, error, user id… arrives without
 *     them; a field out of shape drops the whole event;
 *   · the trigger (migration 0102) only reads id/status/time columns of the rows;
 *   · blocked writes: only `not_yours`, no table names, only for agents.
 *
 * No database or Valkey: both are replaced by doubles.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../apps/api/src/lib/valkey", () => ({
  subscribe: vi.fn(async () => undefined),
  publish: vi.fn(async () => undefined),
  getValkeyClient: () => Promise.reject(new Error("no Valkey in this test")),
}));

vi.mock("../../apps/api/src/db", () => {
  const select = () => {
    const builder = {
      from: () => builder,
      innerJoin: () => builder,
      where: () => builder,
      limit: async () => [],
    };
    return builder;
  };
  return {
    db: { select, execute: vi.fn(async () => undefined) },
    isPgMem: true,
    isLiteMode: false,
  };
});

const realtime = await import("../../apps/api/src/lib/realtime");
const wiring = await import("../../apps/api/src/lib/realtime-wiring");
const activity = await import("../../apps/api/src/lib/agent-activity");

const { realtimeManager } = realtime;
const {
  AGENT_ACTIVITY_CHANNEL,
  AGENT_ACTIVITY_TYPES,
  agentActivityFor,
  blockedWriteEvent,
  maySubscribeToAgentActivity,
  relayAgentActivity,
  toAgentActivity,
} = activity;

// ── Doubles ──────────────────────────────────────────────────────────────────

interface FakeSocket {
  send: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  data: Record<string, unknown>;
}

/** Session id → the session as the database has it NOW. */
const sessions = new Map<string, { userId: string; role: string | null; expiresAt: number }>();
const openClients: string[] = [];
let nextId = 0;

function connect(userId: string | null, role: string | null): { id: string; socket: FakeSocket } {
  const id = `ws_activity_${++nextId}`;
  const socket: FakeSocket = { send: vi.fn(), close: vi.fn(), data: {} };
  const sessionId = userId ? `s-${id}` : null;
  if (userId && sessionId)
    sessions.set(sessionId, { userId, role, expiresAt: Date.now() + 3_600_000 });
  realtimeManager.addClient(id, socket as never, userId, role, {
    id: sessionId,
    expiresAt: userId ? Date.now() + 3_600_000 : null,
  });
  openClients.push(id);
  return { id, socket };
}

const received = (s: FakeSocket) =>
  s.send.mock.calls.map((c) => JSON.parse(c[0] as string) as Record<string, unknown>);
const messages = (s: FakeSocket) =>
  received(s)
    .filter((m) => m.type === "message")
    .map((m) => m.data as Record<string, unknown>);
const subscribed = (s: FakeSocket) => received(s).some((m) => m.type === "subscribed");
const errors = (s: FakeSocket) => received(s).filter((m) => m.type === "error");

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};

const AGENT = "6f1c2d3e-4a5b-4c6d-8e9f-0a1b2c3d4e5f";
const RUN = "b8e2a1c4-1111-4222-8333-944455556666";
const PROPOSAL = "c9f3b2d5-2222-4333-8444-a55566667777";
const AT = "2026-12-03T21:04:05.123Z";

/** One valid event of each type, as the trigger / the middleware build them. */
const valid: Record<string, Record<string, unknown>> = {
  "run.started": { v: 1, type: "run.started", at: AT, agentId: AGENT, runId: RUN },
  "run.finished": {
    v: 1,
    type: "run.finished",
    at: AT,
    agentId: AGENT,
    runId: RUN,
    status: "success",
    durationMs: 1234,
  },
  "run.failed": {
    v: 1,
    type: "run.failed",
    at: AT,
    agentId: AGENT,
    runId: RUN,
    status: "error",
    durationMs: null,
  },
  "proposal.created": {
    v: 1,
    type: "proposal.created",
    at: AT,
    agentId: AGENT,
    proposalId: PROPOSAL,
    status: "pending",
    kon: "kon-blog",
    operationId: "blog.delete-post",
  },
  "proposal.decided": {
    v: 1,
    type: "proposal.decided",
    at: AT,
    agentId: AGENT,
    proposalId: PROPOSAL,
    status: "rejected",
  },
  "write.blocked": {
    v: 1,
    type: "write.blocked",
    at: AT,
    agentId: AGENT,
    count: 2,
    op: "delete",
    kon: null,
  },
};

/** What must never reach a socket, whatever a notification carries. */
const SECRET = "sk-live-NEVER-LEAVES";
const contraband = {
  body: { title: SECRET },
  diff: [{ field: "title", before: "a", after: SECRET }],
  reason: SECRET,
  path: `/api/blog/posts/1?token=${SECRET}`,
  decisionComment: SECRET,
  decidedBy: "user-alice",
  name: `Chat: ${SECRET}`,
  input: { message: SECRET },
  output: { response: SECRET },
  tokensIn: 1000,
  tokensOut: 2000,
  estimatedCost: 0.42,
  errorMessage: SECRET,
  systemPrompt: SECRET,
  scopes: ["admin:*"],
  keyId: "key-1",
  table: "users",
  rowId: "row-1",
  userId: "user-bob",
  metadata: { model: SECRET },
};

beforeEach(() => {
  sessions.clear();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  wiring.wireRealtimeAuthorization();
  realtime.setSessionValidator(async (id) => sessions.get(id) ?? null);
});

afterEach(() => {
  for (const id of openClients.splice(0)) realtimeManager.removeClient(id);
  realtime.setSessionValidator(null);
  vi.restoreAllMocks();
});

// ── Who may subscribe ────────────────────────────────────────────────────────

describe("subscribe to agents:activity", () => {
  it.each([
    ["admin", true],
    ["editor", true],
    ["author", false],
    ["user", false],
    ["viewer", false],
    [null, false],
  ])("a signed-in %s: %s", async (role, allowed) => {
    const c = connect("u-1", role);
    await realtimeManager.subscribeToChannel(c.id, AGENT_ACTIVITY_CHANNEL);
    expect(subscribed(c.socket)).toBe(allowed);
    if (!allowed) expect(errors(c.socket)[0]?.message).toMatch(/Not authorized/);
  });

  it("an anonymous socket is refused", async () => {
    const anon = connect(null, null);
    await realtimeManager.subscribeToChannel(anon.id, AGENT_ACTIVITY_CHANNEL);
    expect(subscribed(anon.socket)).toBe(false);
  });

  it("a role on a socket without a user opens nothing", () => {
    expect(maySubscribeToAgentActivity({ id: null, role: "admin" })).toBe(false);
  });

  it("the role is the CURRENT one: an admin demoted since the upgrade is closed, not subscribed", async () => {
    const c = connect("u-2", "admin");
    sessions.set(`s-${c.id}`, { userId: "u-2", role: "user", expiresAt: Date.now() + 60_000 });
    await realtimeManager.subscribeToChannel(c.id, AGENT_ACTIVITY_CHANNEL);
    expect(subscribed(c.socket)).toBe(false);
    expect(c.socket.close).toHaveBeenCalled();
  });

  it.each(["agents:activity:x", "agents:other", "agents:", "kon:office:agents:activity"])(
    "a look-alike name (%s) is not this channel",
    async (channel) => {
      const c = connect("u-3", "admin");
      await realtimeManager.subscribeToChannel(c.id, channel);
      expect(subscribed(c.socket)).toBe(false);
    }
  );
});

// ── What each subscriber receives ────────────────────────────────────────────

describe("delivery", () => {
  async function subscribedAs(role: string) {
    const c = connect(`u-${role}`, role);
    await realtimeManager.subscribeToChannel(c.id, AGENT_ACTIVITY_CHANNEL);
    expect(subscribed(c.socket)).toBe(true);
    return c;
  }

  it("an admin receives every type", async () => {
    const admin = await subscribedAs("admin");
    for (const type of AGENT_ACTIVITY_TYPES)
      realtimeManager.deliverLocal(AGENT_ACTIVITY_CHANNEL, valid[type]);
    await flush();
    expect(messages(admin.socket).map((m) => m.type)).toEqual([...AGENT_ACTIVITY_TYPES]);
  });

  it("an editor receives runs and proposals, never write.blocked", async () => {
    const editor = await subscribedAs("editor");
    for (const type of AGENT_ACTIVITY_TYPES)
      realtimeManager.deliverLocal(AGENT_ACTIVITY_CHANNEL, valid[type]);
    await flush();
    const types = messages(editor.socket).map((m) => m.type);
    expect(types).toEqual(AGENT_ACTIVITY_TYPES.filter((t) => t !== "write.blocked"));
  });

  it("an editor demoted after subscribing gets nothing more (the sweep closes the socket)", async () => {
    const editor = await subscribedAs("editor");
    sessions.set(`s-${editor.id}`, {
      userId: "u-editor",
      role: "author",
      expiresAt: Date.now() + 60_000,
    });
    await realtimeManager.revalidateAll();
    realtimeManager.deliverLocal(AGENT_ACTIVITY_CHANNEL, valid["run.started"]);
    await flush();
    expect(messages(editor.socket)).toHaveLength(0);
    expect(editor.socket.close).toHaveBeenCalled();
  });

  it("the per-subscriber filter refuses a non-staff user even if one were subscribed", () => {
    for (const role of ["author", "user", null]) {
      expect(agentActivityFor(valid["run.started"], { id: "u", role })).toBeNull();
    }
    expect(agentActivityFor(valid["run.started"], { id: null, role: "admin" })).toBeNull();
  });
});

// ── What never leaves ────────────────────────────────────────────────────────

describe("content: ids and statuses only", () => {
  const ALLOWED_KEYS: Record<string, string[]> = {
    "run.started": ["v", "type", "at", "agentId", "runId"],
    "run.finished": ["v", "type", "at", "agentId", "runId", "status", "durationMs"],
    "run.failed": ["v", "type", "at", "agentId", "runId", "status", "durationMs"],
    "proposal.created": [
      "v",
      "type",
      "at",
      "agentId",
      "proposalId",
      "status",
      "kon",
      "operationId",
    ],
    "proposal.decided": ["v", "type", "at", "agentId", "proposalId", "status"],
    "write.blocked": ["v", "type", "at", "agentId", "count", "op", "kon"],
  };

  it.each(AGENT_ACTIVITY_TYPES)("%s keeps exactly its fields and drops the rest", async (type) => {
    const admin = connect("u-admin", "admin");
    await realtimeManager.subscribeToChannel(admin.id, AGENT_ACTIVITY_CHANNEL);
    realtimeManager.deliverLocal(AGENT_ACTIVITY_CHANNEL, { ...valid[type], ...contraband });
    await flush();
    const [got] = messages(admin.socket);
    expect(got).toBeDefined();
    expect(Object.keys(got!).sort()).toEqual([...ALLOWED_KEYS[type]!].sort());
    const frames = admin.socket.send.mock.calls.map((c) => c[0] as string).join("\n");
    expect(frames).not.toContain(SECRET);
    expect(frames).not.toContain("user-alice");
    expect(frames).not.toContain("user-bob");
    expect(frames).not.toContain("admin:*");
  });

  it("from the Postgres notification too (relay)", () => {
    const delivered: unknown[] = [];
    const ok = relayAgentActivity(
      JSON.stringify({ ...valid["proposal.created"], ...contraband }),
      (_c, m) => delivered.push(m)
    );
    expect(ok).toBe(true);
    expect(JSON.stringify(delivered)).not.toContain(SECRET);
    expect(relayAgentActivity("not json", () => delivered.push("x"))).toBe(false);
    expect(delivered).toHaveLength(1);
  });

  it.each([
    ["a run id that is not a uuid", { ...valid["run.started"], runId: "../../etc" }],
    ["an agent id with spaces", { ...valid["run.started"], agentId: "drop table" }],
    ["a made-up type", { ...valid["run.started"], type: "run.secret" }],
    ["another version", { ...valid["run.started"], v: 2 }],
    ["a status out of its set", { ...valid["run.failed"], status: "running" }],
    ["a negative duration", { ...valid["run.finished"], durationMs: -1 }],
    ["a kon that is a path", { ...valid["proposal.created"], kon: "/api/blog?x=1" }],
    ["an operation id with spaces", { ...valid["proposal.created"], operationId: SECRET + " x" }],
    ["a proposal status out of its set", { ...valid["proposal.decided"], status: "approved" }],
    ["a blocked op out of its set", { ...valid["write.blocked"], op: "insert" }],
    ["a zero count", { ...valid["write.blocked"], count: 0 }],
    ["a time that is not ISO", { ...valid["run.started"], at: "yesterday" }],
  ])("drops the whole event with %s", async (_label, raw) => {
    expect(toAgentActivity(raw)).toBeNull();
    const admin = connect("u-admin2", "admin");
    await realtimeManager.subscribeToChannel(admin.id, AGENT_ACTIVITY_CHANNEL);
    realtimeManager.deliverLocal(AGENT_ACTIVITY_CHANNEL, raw);
    await flush();
    expect(messages(admin.socket)).toHaveLength(0);
  });

  it("caps an absurd blocked count", () => {
    const e = toAgentActivity({ ...valid["write.blocked"], count: 10_000_000 });
    expect(e && e.type === "write.blocked" && e.count).toBe(activity.MAX_BLOCKED_COUNT);
  });
});

// ── The trigger reads only ids, statuses and times ───────────────────────────

describe("migration 0102", () => {
  const sql = readFileSync(
    path.resolve(__dirname, "../../apps/api/src/db/migrations/0102_agent_activity_notify.sql"),
    "utf8"
  ).replace(/--.*$/gm, "");

  it("only reads id, status, agent, kon, operation and time columns of NEW", () => {
    const columns = new Set([...sql.matchAll(/NEW\.([a-z_]+)/g)].map((m) => m[1]));
    expect([...columns].sort()).toEqual(
      [
        "agent_id",
        "completed_at",
        "id",
        "kon_id",
        "operation_id",
        "started_at",
        "status",
        "total_duration_ms",
      ].sort()
    );
  });

  it("notifies on the channel the API listens to, and only when the status changed", () => {
    expect(sql).toContain(`pg_notify('${activity.AGENT_ACTIVITY_NOTIFY}'`);
    expect(sql.match(/WHEN \(OLD\.status IS DISTINCT FROM NEW\.status\)/g)).toHaveLength(2);
  });
});

// ── Blocked writes ───────────────────────────────────────────────────────────

describe("write.blocked from the glass box", () => {
  const now = new Date(AT);

  it("only for an agent's request", () => {
    expect(
      blockedWriteEvent(
        undefined,
        [{ table: "users", operation: "update", reason: "not_yours" }],
        null,
        now
      )
    ).toBeNull();
  });

  it("`not_found` is not a block", () => {
    expect(
      blockedWriteEvent(
        AGENT,
        [{ table: "posts", operation: "delete", reason: "not_found" }],
        null,
        now
      )
    ).toBeNull();
  });

  it("counts the blocks, says delete when any was, and names no table", () => {
    const e = blockedWriteEvent(
      AGENT,
      [
        { table: "users", operation: "update", reason: "not_yours" },
        { table: "kon_secret_table", operation: "delete", reason: "not_yours" },
        { table: "posts", operation: "update", reason: "not_found" },
      ],
      "kon-blog",
      now
    );
    expect(e).toEqual({
      v: 1,
      type: "write.blocked",
      at: AT,
      agentId: AGENT,
      count: 2,
      op: "delete",
      kon: "kon-blog",
    });
    expect(JSON.stringify(e)).not.toMatch(/users|kon_secret_table|posts/);
  });
});
