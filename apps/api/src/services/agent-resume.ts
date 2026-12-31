/**
 * Agent runs that continue when a person decides what they proposed
 * ============================================================================
 *
 * A tool call that needs a person's approval answers the agent with a proposal (202), and the run used to end
 * there: the agent said "I proposed it", and when the person approved, nobody went back to finish the task.
 *
 * A run that asks for it (`resume` on `runAgent`, `ctx.agents.run({ resume })` from a kon) now leaves one row per
 * held proposal (`agent_run_resumes`, migration 0100). When the proposal ends (executed, failed, rejected or
 * expired), `notifyResolution` queues a job in the same transaction as the decision; the job runs the agent again
 * in the same session with the decision as its message, narrowed exactly as before, and hands the answer to
 * whoever started the run through its queue (a kon's `reply_queue`).
 *
 * The decision message carries the proposal's status and, when it ran, the HTTP status and the id of what it
 * wrote. Never the written values: the agent reads the record with its own access if it needs them, so no
 * customer data reaches the model on this path that the agent could not read anyway.
 *
 * A proposal held by a continued run can be continued again: the second run asks for `resume` too.
 */

import { sql } from "drizzle-orm";

import { PermanentError, queue, type QueueJob } from "../../../../packages/engine/src/queue";
import { asSystem, theRequestDb } from "../../../../packages/engine/src/rls-request";
import { db } from "../db";
import { logger } from "../lib/logger";
import { parseToolset } from "../lib/mcp-settings";

import { readProcessors, type ProcessorConfig } from "./agent-processors";

export const RESUME_QUEUE = "kitsuden-agent-resume";

/**
 * How the paused run was narrowed: what the continued run must keep. Not its `history` nor its `context`:
 * they are content, and are not stored here (migration 0100). It has the session's own turns.
 */
export interface ResumableRunOptions {
  allowedTools?: string[];
  toolset?: string;
  limits?: { maxSteps?: number; maxOutputTokens?: number };
  unattended?: boolean;
  holdWrites?: boolean;
  /** The caller's filters; the agent's are read again. */
  processors?: ProcessorConfig[];
}

/**
 * A stored toolset as the continued run takes it. `all` narrowed nothing when it could be stored, and a run
 * refuses it now: without it, a run paused before that change goes on as it was. No other fixed toolset was
 * ever accepted, so none can be stored.
 */
function storedToolset(toolset: string | undefined): string | undefined {
  const parsed = parseToolset(toolset);
  return parsed.ok && parsed.toolset.all ? undefined : toolset;
}

export interface ResumeRequest {
  /** A queue (already in its owner's namespace) that gets `agent-resumed` with the continued run's answer. */
  queue?: string;
  /** Returned as is in that job: what the caller needs to find its conversation again. Small JSON. */
  data?: unknown;
}

export interface AgentResumedJob {
  proposalId: string;
  decision: string;
  agentId: string;
  sessionId: string;
  traceId: string | null;
  response: string;
  data: unknown;
}

const run = (query: ReturnType<typeof sql>) =>
  asSystem(async () => {
    const r = await theRequestDb(db).execute(query);
    return ((r as unknown as { rows?: Array<Record<string, unknown>> }).rows ?? []) as Array<
      Record<string, unknown>
    >;
  });

const MAX_DATA_BYTES = 4096;

/**
 * Remembers a run held on a proposal, if the proposal exists and is that agent's. Called by the engine for each
 * held call of a run that asked for it.
 */
export async function rememberPausedRun(input: {
  proposalId: string;
  agentId: string;
  sessionId: string;
  traceId: string | null;
  toolName: string;
  options: ResumableRunOptions;
  resume: ResumeRequest;
}): Promise<void> {
  const data = input.resume.data === undefined ? null : JSON.stringify(input.resume.data);
  if (data && data.length > MAX_DATA_BYTES) {
    throw new Error(`resume.data is ${data.length} bytes; at most ${MAX_DATA_BYTES}`);
  }
  const options: ResumableRunOptions = {
    ...(input.options.allowedTools ? { allowedTools: input.options.allowedTools } : {}),
    ...(input.options.toolset ? { toolset: input.options.toolset } : {}),
    ...(input.options.limits ? { limits: input.options.limits } : {}),
    ...(input.options.unattended ? { unattended: true } : {}),
    ...(input.options.holdWrites ? { holdWrites: true } : {}),
    ...(input.options.processors?.length ? { processors: input.options.processors } : {}),
  };
  await run(sql`INSERT INTO agent_run_resumes
      (proposal_id, agent_id, session_id, trace_id, tool_name, run_options, reply_queue, reply_data)
    SELECT id, agent_id, ${input.sessionId}::text, ${input.traceId}::uuid, ${input.toolName}::text,
           ${JSON.stringify(options)}::jsonb, ${input.resume.queue ?? null}::text, ${data}::jsonb
      FROM agent_proposals WHERE id = ${input.proposalId}::uuid AND agent_id = ${input.agentId}
    ON CONFLICT (proposal_id) DO NOTHING`);
}

/** Called when a proposal ends: queues the continuation of a run waiting on it, in the deciding transaction. */
export async function queueResumeIfWaiting(view: { id: string; status: string }): Promise<void> {
  const rows = await run(
    sql`SELECT id FROM agent_run_resumes WHERE proposal_id = ${view.id}::uuid AND status = 'waiting'`
  );
  if (rows.length === 0) return;
  await queue.dispatch(
    RESUME_QUEUE,
    "resume",
    { proposalId: view.id, decision: view.status, result: summaryOf(view) },
    { attempts: 3, dedupeKey: `resume:${view.id}` }
  );
}

/** What the agent is told about what ran: the HTTP status and the id it wrote, never the values. */
function summaryOf(view: Record<string, unknown>): { status?: number; id?: string } {
  const result = (view.result ?? null) as { status?: unknown; body?: unknown } | null;
  const body = (result?.body ?? null) as Record<string, unknown> | null;
  const id = body && typeof body.id === "string" ? body.id : undefined;
  return {
    ...(typeof result?.status === "number" ? { status: result.status } : {}),
    ...(id ? { id } : {}),
  };
}

/** An id as the core or a kon makes them. Anything else in that place may be a text somebody wrote. */
const ID = /^[\w.:-]{1,100}$/;

/**
 * The message the continued run starts from. No filter runs on it (`messageFromCore`), so all it carries is
 * the core's: the proposal's id, the name of a registered tool, a status and, if it is shaped like one, an id.
 */
export function decisionMessage(input: {
  proposalId: string;
  toolName: string;
  decision: string;
  result?: { status?: number; id?: string };
}): string {
  const { status, id } = input.result ?? {};
  const record = typeof id === "string" && ID.test(id) ? id : undefined;
  const what = `your proposal ${input.proposalId} (${input.toolName})`;
  const outcome =
    input.decision === "executed"
      ? `A person approved ${what} and it ran${status ? ` (HTTP ${status})` : ""}${
          record ? `; it wrote the record ${record}` : ""
        }.`
      : input.decision === "rejected"
        ? `A person rejected ${what}. Do not try it again another way.`
        : input.decision === "expired"
          ? `Nobody decided ${what} in time and it expired.`
          : `A person approved ${what} but it failed when it ran.`;
  return `[Approval decided] ${outcome} Continue the task from where you stopped, and tell the person what is done and what is not.`;
}

/** Runs one continuation. Exported for tests; the queue handler calls it. */
export async function resumeRun(job: {
  proposalId: string;
  decision: string;
  result?: { status?: number; id?: string };
}): Promise<AgentResumedJob | null> {
  const [row] = await run(sql`UPDATE agent_run_resumes SET status = 'resuming'
     WHERE proposal_id = ${job.proposalId}::uuid AND status = 'waiting'
     RETURNING id, agent_id, session_id, tool_name, run_options, reply_queue, reply_data`);
  if (!row) return null; // already continued, or never waiting
  const options = (row.run_options ?? {}) as ResumableRunOptions;
  try {
    const { runAgent } = await import("./agent-engine");
    const replyQueue = row.reply_queue ? String(row.reply_queue) : undefined;
    const result = await runAgent({
      agentId: String(row.agent_id),
      sessionId: String(row.session_id),
      message: decisionMessage({
        proposalId: job.proposalId,
        toolName: String(row.tool_name),
        decision: job.decision,
        result: job.result,
      }),
      ...options,
      toolset: storedToolset(options.toolset),
      processors: readProcessors(options.processors),
      messageFromCore: true,
      // Nobody waits on this run as it happens; a person may still decide what it proposes next.
      unattended: options.unattended ?? false,
      enableMemory: false,
      enableBrainSearch: false,
      resume: { queue: replyQueue, data: row.reply_data ?? undefined },
    });
    await run(sql`UPDATE agent_run_resumes
       SET status = 'resumed', decision = ${job.decision}, resumed_trace_id = ${result.traceId}::uuid,
           resumed_at = now()
     WHERE id = ${String(row.id)}::uuid`);
    const resumed: AgentResumedJob = {
      proposalId: job.proposalId,
      decision: job.decision,
      agentId: String(row.agent_id),
      sessionId: String(row.session_id),
      traceId: result.traceId ?? null,
      response: result.response,
      data: row.reply_data ?? null,
    };
    if (replyQueue) await queue.dispatch(replyQueue, "agent-resumed", resumed, { attempts: 5 });
    return resumed;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await run(sql`UPDATE agent_run_resumes SET status = 'failed', decision = ${job.decision},
        error = ${message.slice(0, 1000)}, resumed_at = now()
      WHERE id = ${String(row.id)}::uuid`).catch(() => undefined);
    logger.warn({ err: message, proposalId: job.proposalId }, "Could not continue an agent run");
    throw new PermanentError(message);
  }
}

/** Registers the continuation worker (called by the worker startup, lib/queue.ts). */
export function registerAgentResume(): void {
  queue.handle(
    RESUME_QUEUE,
    async (job: QueueJob) =>
      resumeRun(
        job.payload as {
          proposalId: string;
          decision: string;
          result?: { status?: number; id?: string };
        }
      ),
    { concurrency: 2 }
  );
}
