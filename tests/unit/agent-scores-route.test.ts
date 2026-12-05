/**
 * GET /api/admin/agents/:id/scores as an SDK operation (routes/agent-scores.ts)
 * ============================================================================
 *
 * The route left routes/agents.ts (and the legacy list) for an SDK operation. What it must keep:
 * administrators only, 404 for an unknown agent, `days` between 1 and 90 (7 by default) and the
 * agent's sample rate next to its scores.
 */
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  role: "admin" as string,
  agent: { scoreSampleRate: 0.25 } as null | { scoreSampleRate: number },
  summaries: [] as Array<{ id: string; days: number }>,
}));

vi.mock("../../apps/api/src/lib/auth", () => ({
  auth: {
    api: {
      getSession: vi.fn(async () => ({
        user: { id: "u_admin", role: state.role, email: "a@example.test" },
        session: { id: "s1", userId: "u_admin" },
      })),
    },
  },
}));

vi.mock("../../apps/api/src/db", () => {
  const chain = {
    select: () => chain,
    from: () => chain,
    where: () => chain,
    limit: async () => (state.agent ? [state.agent] : []),
  };
  return { db: chain, isLiteMode: false };
});

vi.mock("../../apps/api/src/services/agent-scores", () => ({
  scoreSummary: vi.fn(async (id: string, days: number) => {
    state.summaries.push({ id, days });
    return [{ scorer: "answered", runs: 4, passed: 3, average: 0.75 }];
  }),
}));

import { agentScoresRoutes } from "../../apps/api/src/routes/agent-scores";

const app = new Hono();
app.route("/api/admin/agents", agentScoresRoutes);
const get = (path: string) => app.request(path, { headers: { cookie: "session=x" } });

beforeEach(() => {
  state.role = "admin";
  state.agent = { scoreSampleRate: 0.25 };
  state.summaries = [];
});

describe("agent scores", () => {
  it("gives the sample rate and the scores, over 7 days by default", async () => {
    const r = await get("/api/admin/agents/ag_1/scores");
    expect(r.status).toBe(200);
    const body = (await r.json()) as Record<string, unknown>;
    const data = (body.data ?? body) as Record<string, unknown>;
    expect(data).toEqual({
      sampleRate: 0.25,
      scores: [{ scorer: "answered", runs: 4, passed: 3, average: 0.75 }],
    });
    expect(state.summaries).toEqual([{ id: "ag_1", days: 7 }]);
  });

  it("takes days between 1 and 90", async () => {
    expect((await get("/api/admin/agents/ag_1/scores?days=30")).status).toBe(200);
    expect(state.summaries.at(-1)).toEqual({ id: "ag_1", days: 30 });
    expect((await get("/api/admin/agents/ag_1/scores?days=0")).status).toBe(422);
    expect((await get("/api/admin/agents/ag_1/scores?days=91")).status).toBe(422);
  });

  it("answers 404 for an agent that does not exist", async () => {
    state.agent = null;
    expect((await get("/api/admin/agents/ag_nobody/scores")).status).toBe(404);
    expect(state.summaries).toEqual([]);
  });

  it("is for administrators only", async () => {
    state.role = "editor";
    expect((await get("/api/admin/agents/ag_1/scores")).status).toBe(403);
    expect(state.summaries).toEqual([]);
  });
});
