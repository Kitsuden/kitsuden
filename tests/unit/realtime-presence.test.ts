/**
 * Realtime: who may enter a presence room.
 *
 *   - a session is required (an anonymous socket never enters);
 *   - a plain room is for the team (admins and editors), not for any signed-in account;
 *   - a kon's room (`kon:<short>:<rest>`) is decided by that kon's channel authorizer, and is
 *     denied, admins included, while the kon has none;
 *   - the periodic sweep asks again and takes the socket out of a room it may no longer be in;
 *   - without a registered presence authorizer only admins enter (deny-by-default).
 *
 * No database or Valkey: both are doubles.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../apps/api/src/lib/valkey", () => ({
  subscribe: vi.fn(async () => async () => undefined),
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
  return { db: { select } };
});

const realtime = await import("../../apps/api/src/lib/realtime");
const wiring = await import("../../apps/api/src/lib/realtime-wiring");
const channels = await import("../../apps/api/src/lib/realtime-kon-channels");

const { realtimeManager, SESSION_REVALIDATE_MS } = realtime;

interface FakeSocket {
  send: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  data: Record<string, unknown>;
}

/** The session each signed-in user has NOW (what the validator reads). */
const sessions = new Map<string, { userId: string; role: string | null; expiresAt: number }>();
const open: string[] = [];
let next = 0;

function connect(userId: string | null, role: string | null) {
  const id = `ws_presence_${++next}`;
  const socket: FakeSocket = { send: vi.fn(), close: vi.fn(), data: {} };
  realtimeManager.addClient(id, socket as never, userId, role, {
    id: userId ? `s-${userId}` : null,
    expiresAt: userId ? Date.now() + 3_600_000 : null,
  });
  if (userId) sessions.set(`s-${userId}`, { userId, role, expiresAt: Date.now() + 3_600_000 });
  open.push(id);
  return { id, socket };
}

const received = (s: FakeSocket) =>
  s.send.mock.calls.map((c) => JSON.parse(c[0] as string) as Record<string, unknown>);
const errors = (s: FakeSocket) =>
  received(s)
    .filter((m) => m.type === "error")
    .map((m) => m.message);
/** The last presence list this socket received for the room (ids), or null. */
const lastPresence = (s: FakeSocket, room: string): string[] | null => {
  const lists = received(s).filter((m) => m.type === "presence" && m.room === room);
  const last = lists.at(-1) as { users: Array<{ id: string }> } | undefined;
  return last ? last.users.map((u) => u.id) : null;
};
const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
};
const join = async (clientId: string, room: string) => {
  realtimeManager.handleMessage(clientId, JSON.stringify({ type: "presence:join", room }));
  await flush();
};

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  wiring.wireRealtimeAuthorization();
  realtime.setSessionValidator(async (sessionId) => sessions.get(sessionId) ?? null);
  channels.unregisterKonChannels("kon-blog");
});

afterEach(() => {
  for (const id of open.splice(0)) realtimeManager.removeClient(id);
  realtime.setSessionValidator(null);
  sessions.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("presence rooms", () => {
  it("an anonymous socket never enters", async () => {
    const anon = connect(null, null);
    await join(anon.id, "editor:doc-1");
    expect(errors(anon.socket)).toContain("Presence requires an authenticated session");
    expect(lastPresence(anon.socket, "editor:doc-1")).toBeNull();
  });

  it("a plain room is for the team, not for a reader account", async () => {
    const reader = connect("reader", "user");
    const editor = connect("eve", "editor");
    const admin = connect("root", "admin");

    await join(reader.id, "editor:doc-1");
    await join(editor.id, "editor:doc-1");
    await join(admin.id, "editor:doc-1");

    expect(errors(reader.socket)).toContain("Not authorized for this room");
    expect(lastPresence(reader.socket, "editor:doc-1")).toBeNull();
    // The reader is not listed to the others either.
    expect(lastPresence(editor.socket, "editor:doc-1")).toEqual(["eve", "root"]);
    expect(lastPresence(admin.socket, "editor:doc-1")).toEqual(["eve", "root"]);
  });

  it("a kon's room is denied, admins included, until the kon authorizes its channels", async () => {
    const admin = connect("root", "admin");
    await join(admin.id, "kon:blog:lock:p1");
    expect(errors(admin.socket)).toContain("Not authorized for this room");
  });

  it("a kon's room follows that kon's channel authorizer", async () => {
    const seen: Array<[string, string | null]> = [];
    channels.registerKonChannels("kon-blog", (rest, user) => {
      seen.push([rest, user.id]);
      return rest.startsWith("lock:") && (user.role === "admin" || user.role === "editor");
    });
    const editor = connect("eve", "editor");
    const reader = connect("reader", "user");

    await join(editor.id, "kon:blog:lock:p1");
    await join(reader.id, "kon:blog:lock:p1");
    await join(editor.id, "kon:blog:other:p1");

    expect(lastPresence(editor.socket, "kon:blog:lock:p1")).toEqual(["eve"]);
    expect(errors(reader.socket)).toContain("Not authorized for this room");
    expect(lastPresence(editor.socket, "kon:blog:other:p1")).toBeNull();
    expect(seen).toContainEqual(["lock:p1", "eve"]);
  });

  it("the sweep takes a socket out of a room it may no longer be in", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    let anaAllowed = true;
    channels.registerKonChannels("kon-blog", (_rest, user) => user.id !== "ana" || anaAllowed);
    const ana = connect("ana", "editor");
    const eve = connect("eve", "editor");
    await join(ana.id, "kon:blog:lock:p1");
    await join(eve.id, "kon:blog:lock:p1");
    expect(lastPresence(eve.socket, "kon:blog:lock:p1")).toEqual(["ana", "eve"]);

    anaAllowed = false; // taken off the post
    await vi.advanceTimersByTimeAsync(SESSION_REVALIDATE_MS);
    await flush();

    expect(received(ana.socket)).toContainEqual({
      type: "presence:left",
      room: "kon:blog:lock:p1",
    });
    expect(lastPresence(eve.socket, "kon:blog:lock:p1")).toEqual(["eve"]);
  });

  it("a socket whose session was revoked does not enter", async () => {
    const eve = connect("eve", "editor");
    sessions.delete("s-eve");
    await join(eve.id, "editor:doc-1");
    expect(lastPresence(eve.socket, "editor:doc-1")).toBeNull();
    expect(eve.socket.close).toHaveBeenCalled();
  });

  it("without a presence authorizer only admins enter", async () => {
    realtime.setPresenceAuthorizer(null);
    try {
      const editor = connect("eve", "editor");
      const admin = connect("root", "admin");
      await join(editor.id, "editor:doc-1");
      await join(admin.id, "editor:doc-1");
      expect(errors(editor.socket)).toContain("Not authorized for this room");
      expect(lastPresence(admin.socket, "editor:doc-1")).toEqual(["root"]);
    } finally {
      wiring.wireRealtimeAuthorization();
    }
  });
});
