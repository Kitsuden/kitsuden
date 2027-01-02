/**
 * `ctx.agents.requester()` against the real app: a kon mounted as one installed
 * from the panel, asked from each place its code runs.
 */
import { join } from "node:path";

import { defineOperation, type KonContext } from "@kitsuden/shared";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import {
  operationsRouter,
  registerMountedOperations,
} from "../../../../packages/engine/src/operations";
import { runInRequestScope } from "../../../../packages/engine/src/request-scope";
import { db } from "../db";
import { agentIdentities, apiKeys, modules } from "../db/schema";
import { app } from "../index";
import { invalidateActiveKons } from "../lib/deferred-kons";
import { mountHotKon, stopHotKonSync, unmountHotKon } from "../lib/hot-kons";
import { pauseWorker, processPending, setupWorkers, shutdownQueues } from "../lib/queue";
import { markLiveRequest } from "../lib/requester";
import { createTestKonContext } from "../lib/test-kon-context";
import { optionalAuth, requireAuth } from "../middleware/auth";
import { createAgent } from "../services/agent-auth";
import { mintRunCredential } from "../services/agent-short-tokens";
import { executeAgentTool } from "../services/agent-tools";

import { probe, seen } from "./fixtures/kon-requester-test/index";
import { startFakeLlm } from "./helpers/fake-llm";
import { enterAs, generateTestId, isDatabaseAvailable } from "./setup";

const KON = "kon-qa-requester";
const MOUNT = "/api/qa-requester";
const REFUSED = /^KITSUDEN: no live request from a person/;

let dbAvailable = false;
let cookie = "";
let userId = "";
const agents: string[] = [];
const keys: string[] = [];

async function newAgent() {
  const { agent, plainApiKey } = await createAgent({
    name: `requester-${generateTestId()}`,
    scopes: ["mcp:connect", "mcp:read", "mcp:write", "qa-requester:read"],
    allowedTools: ["qa_requester_probe"],
    rateLimit: 100_000,
  });
  agents.push(agent.id);
  return { id: agent.id, name: agent.name, token: plainApiKey };
}

const get = async (route: string, headers: Record<string, string> = { cookie }) => {
  const res = await app.request(`http://localhost:3000${MOUNT}${route}`, { headers });
  if (res.status === 404) throw new Error(await res.clone().text());
  return { status: res.status, here: ((await res.json()) as { here?: string }).here };
};

beforeAll(async () => {
  dbAvailable = await isDatabaseAvailable();
  if (!dbAvailable) return;
  ({ cookie, userId } = await enterAs(app, {
    email: `requester-${generateTestId()}@example.com`,
    password: "TestPassword123!",
    name: "editor",
    role: "editor",
  }));
  await db.insert(modules).values({ key: KON, name: "Requester test", enabled: true });
  invalidateActiveKons();
  pauseWorker(true);
  stopHotKonSync();
  // Mounted from inside a person's request, as a first activation can be.
  const mounted = await runInRequestScope({}, () => {
    markLiveRequest("whoever-activated");
    return mountHotKon(KON, join(import.meta.dir, "fixtures", "kon-requester-test"), {
      id: KON,
      mount: { path: MOUNT },
    });
  });
  if (!mounted.mounted) throw new Error(mounted.reason);
  await setupWorkers();
}, 120_000);

afterAll(async () => {
  if (!dbAvailable) return;
  unmountHotKon(KON);
  await db.delete(modules).where(eq(modules.key, KON));
  invalidateActiveKons();
  await db.execute(sql`DELETE FROM kitsuden_outbox WHERE queue = 'qa-requester:probe'`);
  await shutdownQueues();
  if (keys.length) await db.delete(apiKeys).where(inArray(apiKeys.id, keys));
  if (agents.length) await db.delete(agentIdentities).where(inArray(agentIdentities.id, agents));
}, 60_000);

describe("a kon asks for the person of the request", () => {
  it("with a person's session: issued", async () => {
    if (!dbAvailable) return;
    expect(await get("/probe")).toEqual({ status: 200, here: "issued" });
  });

  it("without a session: refused", async () => {
    if (!dbAvailable) return;
    const r = await get("/probe", {});
    expect(r.status).toBe(200);
    expect(r.here).toMatch(REFUSED);
  });

  it("with an agent's token, even next to a person's cookie: refused", async () => {
    if (!dbAvailable) return;
    const authorization = `Bearer ${(await newAgent()).token}`;
    const attempts: Record<string, string>[] = [{ authorization }, { authorization, cookie }];
    for (const headers of attempts) {
      const r = await get("/probe", headers);
      expect(r.status).toBe(200);
      expect(r.here).toMatch(REFUSED);
    }
  });

  it("with a kitsuden_sk_ key: not even answered (retired)", async () => {
    if (!dbAvailable) return;
    const token = `kitsuden_sk_${generateTestId()}`;
    const [key] = await db
      .insert(apiKeys)
      .values({
        name: "requester",
        hint: "test",
        createdById: userId,
        keyHash: new Bun.CryptoHasher("sha256").update(token).digest("hex"),
      })
      .returning({ id: apiKeys.id });
    keys.push(key!.id);
    expect(await get("/probe", { authorization: `Bearer ${token}` })).toEqual({
      status: 401,
      here: undefined,
    });
  });

  it("in a queue job that request queued: refused", async () => {
    if (!dbAvailable) return;
    expect((await get("/enqueue")).here).toBe("issued");
    await processPending();
    expect(seen.job).toMatch(REFUSED);
  });

  it("in a listener of an event that request emitted: refused", async () => {
    if (!dbAvailable) return;
    expect((await get("/emit")).here).toBe("issued");
    expect(seen.event).toMatch(REFUSED);
  });

  it("in a timer that request left behind: refused", async () => {
    if (!dbAvailable) return;
    expect((await get("/later")).here).toBe("issued");
    await Bun.sleep(100);
    expect(seen.timer).toMatch(REFUSED);
  });

  it("in the kon's startup, run inside somebody's request: refused", () => {
    if (!dbAvailable) return;
    expect(seen.startup).toMatch(REFUSED);
  });

  it("in a tool of an agent run that request started: refused, and the route keeps it", async () => {
    if (!dbAvailable) return;
    const agent = await newAgent();
    const llm = startFakeLlm([
      { toolCalls: [{ name: "qa_requester_probe", arguments: {} }] },
      { text: "done" },
    ]);
    try {
      expect(await get(`/run?agent=${agent.id}`)).toEqual({ status: 200, here: "issued" });
    } finally {
      llm.stop();
    }
    expect(seen.toolAction).toMatch(REFUSED);
  });

  it("in a kon operation an agent calls inside that request: refused", async () => {
    if (!dbAvailable) return;
    const answers: string[] = [];
    const operations = [
      defineOperation({
        id: "probe",
        method: "GET",
        route: "/op",
        summary: "Probe",
        description: "Asks for the requester.",
        access: "session",
        permission: { scopes: ["qa-requester:read"] },
        output: { schema: z.object({ here: z.string() }) },
        handle: () => {
          answers.push(probe());
          return { here: answers.at(-1)! };
        },
      }),
    ];
    const router = operationsRouter(
      "kon-qa-requester-ops",
      operations,
      createTestKonContext({ auth: { requireAuth, optionalAuth } as unknown as KonContext["auth"] })
    );
    registerMountedOperations("kon-qa-requester-ops", "/api/qa-requester-ops", operations, router);
    try {
      const agent = await newAgent();
      const credential = await mintRunCredential(
        agent.id,
        ["mcp:connect", "qa-requester:read"],
        crypto.randomUUID()
      );
      await runInRequestScope({}, async () => {
        markLiveRequest("somebody");
        await executeAgentTool(
          "qa-requester-ops__probe",
          {},
          {
            agentId: agent.id,
            agentName: agent.name,
            allowedTools: [],
            konTools: ["qa-requester-ops__probe"],
            runCredentialId: credential.id,
          }
        );
        // The request itself still has it.
        expect(probe()).toBe("issued");
      });
    } finally {
      registerMountedOperations("kon-qa-requester-ops", "/api/qa-requester-ops", [], router);
    }
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatch(REFUSED);
  });
});
