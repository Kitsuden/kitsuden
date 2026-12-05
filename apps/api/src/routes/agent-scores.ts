/**
 * Agent scores: how an agent does in its real runs
 * ============================================================================
 *
 * GET /api/admin/agents/:id/scores?days=7 — per deterministic check (services/agent-scores.ts):
 * runs scored, runs passed and the average score. Runs are scored only when the agent's
 * `scoreSampleRate` is above 0.
 *
 * An SDK operation, not a route of routes/agents.ts: new routes do not join the legacy list.
 */

import { defineOperation } from "@kitsuden/shared";
import { eq } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { z } from "zod";

import { operationsRouter, type AnyOperation } from "../../../../packages/engine/src/operations";
import { db } from "../db";
import { agentIdentities } from "../db/schema";
import { registerCoreOperations } from "../lib/core-operations";
import { optionalAuth, requireAuth } from "../middleware/auth";
import { noAgentsInAgentManagement, requireAdminRole } from "../middleware/auth-guard";
import { scoreSummary } from "../services/agent-scores";

const ParamId = z.object({ id: z.string().min(1).max(200) });
const Query = z.object({ days: z.coerce.number().int().min(1).max(90).optional() });
const Scores = z.object({
  sampleRate: z.number(),
  scores: z.array(
    z.object({
      scorer: z.string(),
      runs: z.number().int(),
      passed: z.number().int(),
      average: z.number(),
    })
  ),
});

export const agentScoreOperations: AnyOperation[] = [
  defineOperation({
    access: "session",
    permission: { roles: ["admin"] },
    before: [
      noAgentsInAgentManagement as unknown as MiddlewareHandler,
      requireAdminRole as unknown as MiddlewareHandler,
    ],
    mcp: {
      exclude:
        "Agent management is for human administrators: an agent does not read how other agents are graded.",
    },
    tags: ["agents"],
    id: "agent-scores",
    method: "GET",
    route: "/:id/scores",
    summary: "Agent scores in real runs (admin)",
    description:
      "Per deterministic check: runs scored, runs passed and the average score over the last `days` (1 to 90, default 7). Runs are scored only when the agent's sample rate is above 0.",
    input: { params: ParamId, query: Query },
    output: { schema: Scores },
    errors: ["KITSUDEN_E_NOT_FOUND"],
    handle: async ({ params, query }, { c }) => {
      const id = (params as { id: string }).id;
      const [agent] = await db
        .select({ scoreSampleRate: agentIdentities.scoreSampleRate })
        .from(agentIdentities)
        .where(eq(agentIdentities.id, id))
        .limit(1);
      if (!agent) return c.json({ error: "Agent not found", code: "KITSUDEN_E_NOT_FOUND" }, 404);
      const days = (query as { days?: number }).days ?? 7;
      return {
        sampleRate: Number(agent.scoreSampleRate ?? 0),
        scores: await scoreSummary(id, days),
      };
    },
  }),
];

export const agentScoresKon = {
  id: "kon-agent-scores",
  name: "Agent scores",
  version: "1.0.0",
  mountPath: "/api/admin/agents",
  operations: agentScoreOperations,
};

registerCoreOperations({
  konId: "kon-agent-scores",
  mountPath: "/api/admin/agents",
  description:
    "How each agent does in its real runs, by deterministic check (administrators only).",
  operations: agentScoreOperations,
});

const context = { auth: { requireAuth, optionalAuth } } as never;
export const agentScoresRoutes = operationsRouter(
  "kon-agent-scores",
  agentScoreOperations,
  context
);
