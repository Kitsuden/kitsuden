/**
 * Kitsuden — What agents are doing, live: the `agents:activity` channel
 * ============================================================================
 *
 * Runs, proposals and blocked writes of agents could only be POLLED (`/api/agents/…`,
 * `/api/approvals/proposals`, `/api/admin/requests`), and a kon could not hear
 * them at all. Now the panel (or a kon's admin view, with the viewer's own
 * session) subscribes to one channel:
 *
 *   { "type": "subscribe", "channel": "agents:activity" }
 *
 * and receives small events: ids and statuses, never content.
 *
 *   run.started       { agentId, runId }
 *   run.finished      { agentId, runId, status: "success", durationMs }
 *   run.failed        { agentId, runId, status: "error" | "cancelled", durationMs }
 *   proposal.created  { agentId, proposalId, status: "pending", kon, operationId }
 *   proposal.decided  { agentId, proposalId, status: "executing" | "executed" | "failed" | "rejected" | "expired" }
 *   write.blocked     { agentId, count, op: "update" | "delete", kon }
 *
 * Every event also carries `v: 1`, `type` and `at` (ISO time).
 *
 * ── WHERE THEY COME FROM ───────────────────────────────────────────────────
 *
 * Runs and proposals: triggers on `agent_traces` and `agent_proposals`
 * (migration 0102) send `pg_notify('kitsuden_agent_activity', …)` when the
 * status changes. NOTIFY is delivered at COMMIT, so a rolled-back proposal is
 * never announced. Blocked writes: the end of an agent's request with glass-box
 * blocks (`agentActivityBlocks`, below) sends the same NOTIFY.
 *
 * Every API process LISTENs (lib/postgres-listen.ts) and delivers to ITS OWN
 * sockets: each replica receives each notification once, so nothing goes through
 * the realtime bus (that would deliver it once per replica, times the replicas).
 * Without Postgres (pg-mem, lite) there is no channel: the client polls.
 *
 * ── WHO HEARS IT ───────────────────────────────────────────────────────────
 *
 *   admin    every event
 *   editor   run.* and proposal.* (the approvals inbox already lists every
 *            proposal to staff), never write.blocked: that is glass-box data,
 *            admin-only like `/api/admin/requests`
 *   anyone else, anonymous sockets: refused on subscribe. Agents never: a socket
 *   is opened with a person's session, an agent credential is not one.
 *
 * Role changes close the socket (lib/realtime.ts revalidates every minute), so a
 * demoted editor stops hearing within that minute.
 *
 * ── WHAT IS NEVER SENT ─────────────────────────────────────────────────────
 *
 * `toAgentActivity` REBUILDS every event from a fixed list of fields, each one
 * checked (ids as ids, statuses from their sets). Whatever else a notification
 * carries, by mistake or by a future edit of the trigger, is dropped; an event
 * with a field out of shape is dropped whole. Body, diff, reason, path, comment,
 * decider, run name/input/output/tokens/cost/error, prompts, scopes, key ids,
 * table names, row ids and user ids never leave. Guide: docs/agents/activity.md.
 */

import { sql } from "drizzle-orm";
import type { Context, Next } from "hono";

import {
  requestBlockings,
  type AnnotatedBlocking,
} from "../../../../packages/engine/src/glass-box";
import { routeOperation } from "../../../../packages/engine/src/operations";

import { pathKon } from "./kon-routes";
import { logger } from "./logger";
import { AGENT_ACTIVITY_CHANNEL, type RealtimeUser } from "./realtime";

/** The realtime channel (lib/realtime.ts accepts exactly this name). */
export { AGENT_ACTIVITY_CHANNEL };
/** The Postgres NOTIFY channel the triggers (migration 0102) and the API write to. */
export const AGENT_ACTIVITY_NOTIFY = "kitsuden_agent_activity";

// ── The events ─────────────────────────────────────────────────────────────

interface Base {
  v: 1;
  at: string;
  agentId: string;
}

export type RunStatusEnded = "success" | "error" | "cancelled";
export type ProposalDecidedStatus = "executing" | "executed" | "failed" | "rejected" | "expired";

export type AgentActivityEvent =
  | (Base & { type: "run.started"; runId: string })
  | (Base & {
      type: "run.finished";
      runId: string;
      status: "success";
      durationMs: number | null;
    })
  | (Base & {
      type: "run.failed";
      runId: string;
      status: "error" | "cancelled";
      durationMs: number | null;
    })
  | (Base & {
      type: "proposal.created";
      proposalId: string;
      status: "pending";
      kon: string | null;
      operationId: string | null;
    })
  | (Base & { type: "proposal.decided"; proposalId: string; status: ProposalDecidedStatus })
  | (Base & { type: "write.blocked"; count: number; op: "update" | "delete"; kon: string | null });

export type AgentActivityType = AgentActivityEvent["type"];

export const AGENT_ACTIVITY_TYPES: readonly AgentActivityType[] = [
  "run.started",
  "run.finished",
  "run.failed",
  "proposal.created",
  "proposal.decided",
  "write.blocked",
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `agent_identities.id` is text (a uuid by default; seeds use short slugs). */
const AGENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;
/** A kon id as the registry writes it (`kon-blog`, `blog`). */
const KON = /^[a-z0-9][a-z0-9-]{0,47}$/;
/** An SDK operation id (`blog.delete-post`, `deletePost`). */
const OPERATION = /^[A-Za-z0-9_.:-]{1,120}$/;
const PROPOSAL_DECIDED = new Set<string>([
  "executing",
  "executed",
  "failed",
  "rejected",
  "expired",
]);
/** One request blocks at most this many writes worth reporting. */
export const MAX_BLOCKED_COUNT = 1000;

function str(v: unknown, re: RegExp): string | undefined {
  return typeof v === "string" && re.test(v) ? v : undefined;
}

/** `null` stays `null`; a value out of shape is `undefined` (the event is dropped). */
function nullable(v: unknown, re: RegExp): string | null | undefined {
  if (v === null || v === undefined) return null;
  return str(v, re);
}

function duration(v: unknown): number | null | undefined {
  if (v === null || v === undefined) return null;
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 2_147_483_647
    ? v
    : undefined;
}

/**
 * The ONLY way an event is made: a fresh object from a fixed list of checked
 * fields. Anything else in `raw` is dropped; a listed field out of shape drops
 * the whole event (`null`).
 */
export function toAgentActivity(raw: unknown): AgentActivityEvent | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.v !== 1) return null;
  const at = str(r.at, ISO);
  const agentId = str(r.agentId, AGENT_ID);
  if (!at || !agentId) return null;
  const base = { v: 1 as const, at, agentId };

  switch (r.type) {
    case "run.started": {
      const runId = str(r.runId, UUID);
      return runId ? { ...base, type: "run.started", runId } : null;
    }
    case "run.finished": {
      const runId = str(r.runId, UUID);
      const durationMs = duration(r.durationMs);
      if (!runId || durationMs === undefined || r.status !== "success") return null;
      return { ...base, type: "run.finished", runId, status: "success", durationMs };
    }
    case "run.failed": {
      const runId = str(r.runId, UUID);
      const durationMs = duration(r.durationMs);
      if (!runId || durationMs === undefined) return null;
      if (r.status !== "error" && r.status !== "cancelled") return null;
      return { ...base, type: "run.failed", runId, status: r.status, durationMs };
    }
    case "proposal.created": {
      const proposalId = str(r.proposalId, UUID);
      const kon = nullable(r.kon, KON);
      const operationId = nullable(r.operationId, OPERATION);
      if (!proposalId || kon === undefined || operationId === undefined) return null;
      if (r.status !== "pending") return null;
      return { ...base, type: "proposal.created", proposalId, status: "pending", kon, operationId };
    }
    case "proposal.decided": {
      const proposalId = str(r.proposalId, UUID);
      if (!proposalId || typeof r.status !== "string" || !PROPOSAL_DECIDED.has(r.status)) {
        return null;
      }
      return {
        ...base,
        type: "proposal.decided",
        proposalId,
        status: r.status as ProposalDecidedStatus,
      };
    }
    case "write.blocked": {
      const kon = nullable(r.kon, KON);
      const count = r.count;
      if (kon === undefined || (r.op !== "update" && r.op !== "delete")) return null;
      if (typeof count !== "number" || !Number.isInteger(count) || count < 1) return null;
      return {
        ...base,
        type: "write.blocked",
        count: Math.min(count, MAX_BLOCKED_COUNT),
        op: r.op,
        kon,
      };
    }
    default:
      return null;
  }
}

// ── Who hears what ─────────────────────────────────────────────────────────

/** Admins and editors with a session; nobody else (anonymous sockets included). */
export function maySubscribeToAgentActivity(user: RealtimeUser): boolean {
  return !!user.id && (user.role === "admin" || user.role === "editor");
}

/**
 * What one subscriber receives of an event (`null`: nothing). Runs on every
 * delivery, after the subscribe check: a socket that got in and lost its role
 * still receives nothing.
 */
export function agentActivityFor(data: unknown, user: RealtimeUser): AgentActivityEvent | null {
  if (!maySubscribeToAgentActivity(user)) return null;
  const event = toAgentActivity(data);
  if (!event) return null;
  if (event.type === "write.blocked" && user.role !== "admin") return null;
  return event;
}

// ── Into the sockets ───────────────────────────────────────────────────────

/** The local delivery the realtime manager offers (injected: no import cycle in tests). */
export type DeliverLocal = (channel: string, data: unknown) => void;

/**
 * A NOTIFY payload → this process's sockets. Rebuilt by `toAgentActivity`
 * before it goes anywhere: a payload out of shape is dropped and logged.
 */
export function relayAgentActivity(payload: string, deliver: DeliverLocal): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return false;
  }
  const event = toAgentActivity(parsed);
  if (!event) {
    logger.warn("[agent-activity] a notification out of shape was dropped");
    return false;
  }
  deliver(AGENT_ACTIVITY_CHANNEL, event);
  return true;
}

/** Who gets the events on this process: the realtime server, and a test's own sink. */
const deliverers = new Set<DeliverLocal>();

/**
 * Listens to the triggers' notifications and delivers them on this process, to
 * every caller's `deliver`. One LISTEN per process however many call it; without
 * Postgres (pg-mem, lite) it does nothing and the client polls. Returns what stops
 * this caller's deliveries.
 *
 * It listens again whenever the channel is no longer registered: `closeListener()`
 * (the queue's stop, which tests in the same process call) drops every LISTEN, and a
 * flag saying "started" kept the channel deaf for the rest of the process. The API
 * suite's trigger test failed in CI that way: the app had started it first, a queue
 * test closed the listener, and the test's own sink was never added.
 */
export async function startAgentActivity(deliver: DeliverLocal): Promise<() => void> {
  const stop = () => {
    deliverers.delete(deliver);
  };
  const { isListening, listen, listenUrl } = await import("./postgres-listen");
  if (!listenUrl()) return stop;
  deliverers.add(deliver);
  // No await between this check and listen() registering its handler: two callers
  // never both register one.
  if (isListening(AGENT_ACTIVITY_NOTIFY)) return stop;
  try {
    await listen(AGENT_ACTIVITY_NOTIFY, (payload) => {
      // Rebuilt once, then handed to each.
      relayAgentActivity(payload, (channel, event) => {
        for (const d of deliverers) d(channel, event);
      });
    });
  } catch (err) {
    logger.warn(
      { err: String(err) },
      "[agent-activity] no Postgres LISTEN: no live agent activity"
    );
  }
  return stop;
}

// ── Blocked writes ─────────────────────────────────────────────────────────

/** The `write.blocked` event of one request (`null`: nothing worth announcing). */
export function blockedWriteEvent(
  agentId: string | undefined,
  blockings: readonly AnnotatedBlocking[],
  kon: string | null,
  now = new Date()
): AgentActivityEvent | null {
  if (!agentId) return null;
  // `not_found` is not a block: the row did not exist for anyone.
  const blocked = blockings.filter((b) => b.reason === "not_yours");
  if (blocked.length === 0) return null;
  const op = blocked.some((b) => b.operation === "delete") ? "delete" : "update";
  return toAgentActivity({
    v: 1,
    type: "write.blocked",
    at: now.toISOString(),
    agentId,
    count: blocked.length,
    op,
    kon,
  });
}

/** Sends one event through Postgres, outside any request transaction. */
async function notify(event: AgentActivityEvent): Promise<void> {
  const { db, isPgMem, isLiteMode } = await import("../db");
  if (isPgMem || isLiteMode) return;
  await db.execute(sql`SELECT pg_notify(${AGENT_ACTIVITY_NOTIFY}, ${JSON.stringify(event)})`);
}

/**
 * Middleware: at the end of an AGENT's request, a write the owner filter or RLS
 * set aside (engine/src/glass-box.ts) is announced as `write.blocked`. Runs
 * whether request traces are on or off; never changes the response.
 */
export function agentActivityBlocks() {
  return async (c: Context, next: Next): Promise<void> => {
    try {
      await next();
    } finally {
      try {
        const agent = (c.get as (k: string) => unknown)("agent") as
          { agentId?: string } | undefined;
        const blockings = agent?.agentId ? requestBlockings() : [];
        if (blockings.length > 0) {
          const op = routeOperation(c.req.method, c.req.path);
          const event = blockedWriteEvent(
            agent?.agentId,
            blockings,
            op?.konId ?? pathKon(c.req.path)
          );
          if (event) {
            void notify(event).catch((err: unknown) => {
              logger.warn({ err: String(err) }, "[agent-activity] write.blocked not sent");
            });
          }
        }
      } catch {
        // An extra: it never breaks the response.
      }
    }
  };
}
