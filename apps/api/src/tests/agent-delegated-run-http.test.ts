/**
 * A run on behalf of the person who asks, end to end: a signed-in editor calls a
 * route of a mounted kon, and the kon runs an agent for them.
 */
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { eq } from "drizzle-orm";

import { db } from "../db";
import { agentIdentities, agentTraces, modules } from "../db/schema";
import { app } from "../index";
import { invalidateActiveKons } from "../lib/deferred-kons";
import { mountHotKon, stopHotKonSync, unmountHotKon } from "../lib/hot-kons";
import { logger } from "../lib/logger";
import { createAgent } from "../services/agent-auth";
import { delegateOf } from "../services/agent-delegation";
import { runAgent } from "../services/agent-engine";

import {
  createPerson,
  createRows,
  removePeopleAndRows,
  type People,
} from "./helpers/delegation-kon";
import { startFakeLlm } from "./helpers/fake-llm";
import { enterAs, generateTestId, isDatabaseAvailable } from "./setup";

const KON = "kon-qa-delegated-http";
const MOUNT = "/api/qa-delegated-http";

let dbAvailable = false;
let people: People | undefined;
let cookie = "";
let agentId = "";

beforeAll(async () => {
  dbAvailable = await isDatabaseAvailable();
  if (!dbAvailable) return;
  const session = await enterAs(app, {
    email: `delegated-${generateTestId()}@example.com`,
    password: "TestPassword123!",
    name: "editor",
    role: "editor",
  });
  cookie = session.cookie;
  const editor = await delegateOf(session.userId, []);
  if (!editor.ok) throw new Error(editor.reason);
  people = {
    editor: editor.person,
    other: await createPerson("editor", "QA other"),
    admin: await createPerson("admin", "QA admin"),
  };
  await createRows(people);
  const { agent } = await createAgent({
    name: `delegated-http-${generateTestId()}`,
    scopes: ["qa-delegation:read", "user:on-behalf"],
    rateLimit: 100_000,
  });
  agentId = agent.id;
  await db.insert(modules).values({ key: KON, name: "Delegated run test", enabled: true });
  invalidateActiveKons();
  stopHotKonSync();
  const mounted = await mountHotKon(
    KON,
    join(import.meta.dir, "fixtures", "kon-delegated-run-test"),
    { id: KON, mount: { path: MOUNT } }
  );
  if (!mounted.mounted) throw new Error(mounted.reason);
}, 120_000);

afterAll(async () => {
  if (!dbAvailable) return;
  unmountHotKon(KON);
  await db.delete(modules).where(eq(modules.key, KON));
  invalidateActiveKons();
  if (agentId) await db.delete(agentIdentities).where(eq(agentIdentities.id, agentId));
  if (people) await removePeopleAndRows(people);
}, 60_000);

const traces = () => db.select().from(agentTraces).where(eq(agentTraces.agentId, agentId));

describe("a person asks a kon, and its agent answers for them", () => {
  it("with the editor's session: the editor's rows, and nobody else's", async () => {
    if (!dbAvailable) return;
    const llm = startFakeLlm([
      { toolCalls: [{ name: "qa-delegated-http__list-rows", arguments: {} }] },
      { text: "yours" },
    ]);
    try {
      const url = `http://localhost:3000${MOUNT}/ask?agent=${agentId}`;
      const res = await app.request(url, { headers: { cookie } });
      const body = await res.text();
      expect(res.status, body).toBe(200);
      expect(JSON.parse(body).answer).toBe("yours");
      expect(body).toContain("of-the-editor");
      expect(body).not.toContain("of-the-other");
      expect((await traces()).map((t) => t.metadata)).toEqual([
        { onBehalfOf: people!.editor.userId },
      ]);

      // Nobody signed in: there is nobody to ask for, and nothing runs.
      const requests = llm.requests.length;
      const nobody = await app.request(url);
      const answer = await nobody.text();
      expect(nobody.status, answer).toBe(401);
      expect(answer).toContain("no live request from a person");
      expect(llm.requests).toHaveLength(requests);
      expect(await traces()).toHaveLength(1);
    } finally {
      llm.stop();
    }
  });

  it("an operation that throws: a kon mounted this way has its own error handler, with the same rule", async () => {
    if (!dbAvailable) return;
    const printed = spyOn(console, "error");
    const logged = spyOn(logger, "error");
    const llm = startFakeLlm([
      { toolCalls: [{ name: "qa-delegated-http__throws", arguments: {} }] },
      { text: "ok" },
      { toolCalls: [{ name: "qa-delegated-http__throws", arguments: {} }] },
      { text: "ok" },
    ]);
    const lines = () => Bun.inspect([printed.mock.calls, logged.mock.calls], { depth: 10 });
    try {
      const url = `http://localhost:3000${MOUNT}/ask?agent=${agentId}`;
      expect((await app.request(url, { headers: { cookie } })).status).toBe(200);
      expect(lines()).not.toContain("of-the-editor");
      expect(logged.mock.calls.map((args) => args[0] as unknown)).toEqual([
        {
          kon: KON,
          operation: "throws",
          error: "TypeError",
          requestId: expect.any(String),
        },
      ]);
      // As the agent, what it printed before.
      await runAgent({ agentId, message: "go", toolset: "kon:qa-delegated-http" });
      expect(printed.mock.calls.at(-1)![0]).toBe(`[Kons] ${KON} returned 500:`);
      expect(String(printed.mock.calls.at(-1)![1])).toContain("of-the-editor");
    } finally {
      llm.stop();
      printed.mockRestore();
      logged.mockRestore();
    }
  });
});
