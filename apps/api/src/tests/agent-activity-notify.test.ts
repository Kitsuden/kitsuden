/**
 * `agents:activity` on real Postgres: the triggers of migration 0102
 * ============================================================================
 *
 * The unit suite (tests/unit/agent-activity.test.ts) checks who may listen and
 * that an event is rebuilt from its fixed fields. This one checks the source:
 *
 *   · a run (agent_traces) announces started / finished / failed when its
 *     STATUS changes, and nothing when another column does;
 *   · a proposal (agent_proposals) announces created / decided;
 *   · NOTIFY waits for COMMIT: a proposal in a rolled-back transaction is never
 *     announced;
 *   · the notification itself (before the API rebuilds it) carries no body,
 *     diff, reason, path, input, output, tokens, error or comment;
 *   · it reaches the API through its LISTEN connection (`startAgentActivity`).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import pg from "pg";

import { db } from "../db";
import { agentIdentities, agentProposals, agentTraces } from "../db/schema";
import {
  AGENT_ACTIVITY_NOTIFY,
  startAgentActivity,
  type AgentActivityEvent,
} from "../lib/agent-activity";
import { closeListener } from "../lib/postgres-listen";

import { generateTestId, isDatabaseAvailable } from "./setup";

// Notifications cross a real connection; under load they take longer than bun's 5 s.
setDefaultTimeout(30_000);

const SECRET = "sk-live-NEVER-IN-A-NOTIFY";
let dbAvailable = false;
let agentId = "";
let listener: pg.Client | null = null;
let stopDelivering: (() => void) | null = null;

/** Raw NOTIFY payloads, as Postgres sent them. */
const raw: string[] = [];
/** What the API's own LISTEN delivered (already rebuilt). */
const delivered: AgentActivityEvent[] = [];

const mine = <T extends { agentId?: string }>(list: T[]) =>
  list.filter((e) => e.agentId === agentId);
const rawMine = () =>
  raw.map((p) => JSON.parse(p) as Record<string, unknown>).filter((e) => e.agentId === agentId);

async function waitFor(cond: () => boolean, ms = 5000): Promise<void> {
  const until = Date.now() + ms;
  while (!cond() && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
}

/** Lets in-flight notifications land, then asserts nothing new came. */
async function settle(): Promise<void> {
  await new Promise((r) => setTimeout(r, 400));
}

describe("agent activity triggers (migration 0102)", () => {
  beforeAll(async () => {
    dbAvailable = await isDatabaseAvailable();
    if (!dbAvailable) return;
    listener = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await listener.connect();
    listener.on("notification", (m) => {
      if (m.channel === AGENT_ACTIVITY_NOTIFY) raw.push(m.payload ?? "");
    });
    await listener.query(`LISTEN ${AGENT_ACTIVITY_NOTIFY}`);
    // What the whole API suite does in one process, and how this test once failed only in
    // CI: the app starts the bridge first (src/index.ts), a queue test's stop closes every
    // LISTEN (closeListener), and only then does this test add its own sink. It must still
    // get every event.
    const stopApp = await startAgentActivity(() => undefined);
    await closeListener();
    stopApp();
    stopDelivering = await startAgentActivity((_channel, message) => {
      delivered.push(message as AgentActivityEvent);
    });
    const [a] = await db
      .insert(agentIdentities)
      .values({ name: `office-${generateTestId()}`, systemPrompt: SECRET })
      .returning({ id: agentIdentities.id });
    agentId = a!.id;
    // Give the API's LISTEN connection time to attach.
    await new Promise((r) => setTimeout(r, 500));
  }, 60_000);

  afterAll(async () => {
    stopDelivering?.();
    await listener?.end().catch(() => undefined);
    if (!dbAvailable || !agentId) return;
    await db.delete(agentProposals).where(eq(agentProposals.agentId, agentId));
    await db.delete(agentTraces).where(eq(agentTraces.agentId, agentId));
    await db.delete(agentIdentities).where(inArray(agentIdentities.id, [agentId]));
  }, 60_000);

  it("a run: started, nothing on a non-status edit, finished with a duration", async () => {
    if (!dbAvailable) return;
    const started = new Date(Date.now() - 1500);
    const [t] = await db
      .insert(agentTraces)
      .values({
        agentId,
        name: `Chat: ${SECRET}`,
        input: { message: SECRET },
        status: "running",
        startedAt: started,
      })
      .returning({ id: agentTraces.id });
    await waitFor(() => rawMine().length >= 1);

    // Not a status change: no event.
    await db.update(agentTraces).set({ tokensIn: 10 }).where(eq(agentTraces.id, t!.id));
    await settle();
    expect(rawMine()).toHaveLength(1);

    await db
      .update(agentTraces)
      .set({
        status: "success",
        output: { response: SECRET },
        tokensIn: 100,
        tokensOut: 200,
        estimatedCost: 0.5,
        completedAt: new Date(started.getTime() + 1500),
      })
      .where(eq(agentTraces.id, t!.id));
    await waitFor(() => rawMine().length >= 2);

    const [a, b] = rawMine();
    expect(a).toMatchObject({ v: 1, type: "run.started", agentId, runId: t!.id });
    expect(b).toMatchObject({ type: "run.finished", runId: t!.id, status: "success" });
    expect(b!.durationMs).toBeGreaterThanOrEqual(1400);
    expect(b!.durationMs).toBeLessThanOrEqual(1600);
  });

  it("a failed run says how", async () => {
    if (!dbAvailable) return;
    const before = rawMine().length;
    const [t] = await db
      .insert(agentTraces)
      .values({ agentId, status: "pending" })
      .returning({ id: agentTraces.id });
    await settle();
    expect(rawMine()).toHaveLength(before); // pending: nothing to show yet
    await db
      .update(agentTraces)
      .set({ status: "error", errorMessage: SECRET, totalDurationMs: 42 })
      .where(eq(agentTraces.id, t!.id));
    await waitFor(() => rawMine().length > before);
    expect(rawMine().at(-1)).toMatchObject({
      type: "run.failed",
      runId: t!.id,
      status: "error",
      durationMs: 42,
    });
  });

  it("a proposal: created with its kon and operation, then decided", async () => {
    if (!dbAvailable) return;
    const before = rawMine().length;
    const [p] = await db
      .insert(agentProposals)
      .values({
        agentId,
        channel: "rest",
        method: "DELETE",
        path: `/api/blog/posts/1?token=${SECRET}`,
        konId: "kon-blog",
        operationId: "blog.delete-post",
        body: { title: SECRET },
        diff: { before: SECRET },
        fingerprint: generateTestId(),
        reason: SECRET,
        status: "pending",
        expiresAt: new Date(Date.now() + 3_600_000),
      })
      .returning({ id: agentProposals.id });
    await waitFor(() => rawMine().length > before);
    expect(rawMine().at(-1)).toEqual({
      v: 1,
      type: "proposal.created",
      at: expect.any(String),
      agentId,
      proposalId: p!.id,
      status: "pending",
      kon: "kon-blog",
      operationId: "blog.delete-post",
    });

    await db
      .update(agentProposals)
      .set({ status: "rejected", decisionComment: SECRET, decidedAt: new Date() })
      .where(eq(agentProposals.id, p!.id));
    await waitFor(() => rawMine().length > before + 1);
    expect(rawMine().at(-1)).toEqual({
      v: 1,
      type: "proposal.decided",
      at: expect.any(String),
      agentId,
      proposalId: p!.id,
      status: "rejected",
    });
  });

  it("a proposal in a rolled-back transaction is never announced", async () => {
    if (!dbAvailable) return;
    const before = rawMine().length;
    const fingerprint = generateTestId();
    await db
      .transaction(async (tx) => {
        await tx.insert(agentProposals).values({
          agentId,
          channel: "rest",
          method: "POST",
          path: "/api/blog/posts",
          fingerprint,
          reason: "rolled back",
          status: "pending",
          expiresAt: new Date(Date.now() + 3_600_000),
        });
        throw new Error("roll back");
      })
      .catch(() => undefined);
    await settle();
    expect(rawMine()).toHaveLength(before);
  });

  it("no notification carries content, and the API's LISTEN delivered every one", async () => {
    if (!dbAvailable) return;
    expect(raw.join("\n")).not.toContain(SECRET);
    const allowed = new Set([
      "v",
      "type",
      "at",
      "agentId",
      "runId",
      "proposalId",
      "status",
      "durationMs",
      "kon",
      "operationId",
    ]);
    const keys = new Set(rawMine().flatMap((e) => Object.keys(e)));
    expect([...keys].filter((k) => !allowed.has(k))).toEqual([]);
    await waitFor(() => mine(delivered).length >= rawMine().length);
    expect(mine(delivered).map((e) => e.type as string)).toEqual(
      rawMine().map((e) => e.type as string)
    );
  });
});
