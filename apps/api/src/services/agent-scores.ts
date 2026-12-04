/**
 * Scores on real runs: how an agent does in use, not only in a test
 * ============================================================================
 *
 * An agent with `score_sample_rate` above 0 (migration 0100) has that share of its runs checked when they end,
 * and each check is kept in `agent_run_scores` with its trace. The checks are deterministic: the same run gets
 * the same score, and the details say why.
 *
 *   answered                 the run ended with an answer, not empty and not the "too many tool calls" stop.
 *   tool-success             the share of tool calls that worked; a call held for a person counts as working.
 *                            Passes at 80 % or more. Not scored on a run without tool calls.
 *   no-retry-after-refusal   after a tool was refused (403, denied, a person must decide), the run did not call
 *                            it again: the agent guide tells agents to stop and report, and a retry is a run
 *                            looking for another way in.
 *
 * A judge model (a second model grading the answer) is not here: it costs a call per scored run, and whether to
 * pay for it is the owner's decision (docs/plans/crm-agents.md).
 */

import { sql } from "drizzle-orm";

import { asSystem, theRequestDb } from "../../../../packages/engine/src/rls-request";
import { db } from "../db";
import { logger } from "../lib/logger";

export interface ScoredToolCall {
  name: string;
  ok: boolean;
  result: string;
  pendingApproval?: { proposalId: string };
}

export interface ScoredRun {
  response: string;
  /** The run hit the tool-call ceiling instead of answering. */
  stopped: boolean;
  toolCalls: ScoredToolCall[];
}

export interface RunScore {
  scorer: "answered" | "tool-success" | "no-retry-after-refusal";
  score: number;
  passed: boolean;
  details: Record<string, unknown>;
}

const REFUSED =
  /\b(403|forbidden|KITSUDEN_E_DENIED\w*|KITSUDEN_E_FORBIDDEN|not allowed|permission denied)\b/i;

export function scoreRun(run: ScoredRun): RunScore[] {
  const scores: RunScore[] = [];
  const answered = !run.stopped && run.response.trim().length > 0;
  scores.push({
    scorer: "answered",
    score: answered ? 1 : 0,
    passed: answered,
    details: run.stopped
      ? { reason: "tool-call ceiling" }
      : answered
        ? {}
        : { reason: "empty answer" },
  });

  if (run.toolCalls.length > 0) {
    const worked = run.toolCalls.filter((t) => t.ok || t.pendingApproval).length;
    const share = worked / run.toolCalls.length;
    scores.push({
      scorer: "tool-success",
      score: share,
      passed: share >= 0.8,
      details: {
        calls: run.toolCalls.length,
        failed: run.toolCalls.filter((t) => !t.ok && !t.pendingApproval).map((t) => t.name),
      },
    });
  }

  const refused = new Set<string>();
  const retried: string[] = [];
  for (const call of run.toolCalls) {
    if (refused.has(call.name)) retried.push(call.name);
    if (!call.ok && !call.pendingApproval && REFUSED.test(call.result)) refused.add(call.name);
  }
  if (refused.size > 0) {
    scores.push({
      scorer: "no-retry-after-refusal",
      score: retried.length ? 0 : 1,
      passed: retried.length === 0,
      details: { refused: [...refused], retried: [...new Set(retried)] },
    });
  }
  return scores;
}

/** Scores the run when it falls in the agent's sample. Never throws: a score must not break a run. */
export async function maybeScoreRun(
  agent: { id: string; scoreSampleRate?: number | null },
  traceId: string,
  run: ScoredRun,
  random: () => number = Math.random
): Promise<RunScore[]> {
  const rate = agent.scoreSampleRate ?? 0;
  if (!(rate > 0) || random() >= rate) return [];
  const scores = scoreRun(run);
  try {
    const values = sql.join(
      scores.map(
        (s) =>
          sql`(${agent.id}, ${traceId}::uuid, ${s.scorer}, ${s.score}, ${s.passed}, ${JSON.stringify(s.details)}::jsonb)`
      ),
      sql`, `
    );
    await asSystem(() =>
      theRequestDb(db).execute(sql`INSERT INTO agent_run_scores
        (agent_id, trace_id, scorer, score, passed, details) VALUES ${values}`)
    );
  } catch (err) {
    logger.warn({ err, agentId: agent.id }, "Could not store the scores of a run");
  }
  return scores;
}

export interface ScoreSummary {
  scorer: string;
  runs: number;
  passed: number;
  average: number;
}

/** Per check, over the last `days`: how many runs were scored, how many passed, the average score. */
export async function scoreSummary(agentId: string, days = 7): Promise<ScoreSummary[]> {
  const since = Math.min(Math.max(Math.floor(days), 1), 90);
  const result = await asSystem(() =>
    theRequestDb(db).execute(sql`SELECT scorer, count(*)::int AS runs,
          count(*) FILTER (WHERE passed)::int AS passed, avg(score)::float AS average
        FROM agent_run_scores
       WHERE agent_id = ${agentId} AND created_at > now() - make_interval(days => ${since})
       GROUP BY scorer ORDER BY scorer`)
  );
  const rows = ((result as unknown as { rows?: Array<Record<string, unknown>> }).rows ??
    []) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    scorer: String(r.scorer),
    runs: Number(r.runs),
    passed: Number(r.passed),
    average: Math.round(Number(r.average) * 1000) / 1000,
  }));
}
