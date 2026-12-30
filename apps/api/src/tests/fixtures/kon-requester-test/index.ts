/**
 * A kon that asks for `ctx.agents.requester()` from every place a kon's code
 * runs, and keeps what each place got (agent-requester.test.ts).
 */
import type { KonContext } from "@kitsuden/shared";
import { Hono } from "hono";

import { defineAction } from "../../../../../../packages/engine/src/actions";

/** What each place got: "issued", or the refusal. */
export const seen: Record<string, string> = {};

let host: KonContext | undefined;

export function probe(): string {
  try {
    host!.agents!.requester!();
    return "issued";
  } catch (err) {
    return (err as Error).message;
  }
}

export const kon = {
  id: "kon-qa-requester",
  name: "Requester test",
  version: "0.1.0",
  mountPath: "/api/qa-requester",

  createRouter(ctx: KonContext) {
    host = ctx;
    ctx.queue!.handle("probe", async () => {
      seen.job = probe();
    });
    ctx.events.on("qa-requester:probed", () => {
      seen.event = probe();
    });
    defineAction({
      trigger: "agent.tool:qa_requester_probe",
      description: "Asks for the requester",
      run: async () => {
        seen.toolAction = probe();
        return { success: true, data: {} };
      },
    });

    const router = new Hono();
    router.get("/probe", (c) => c.json({ here: probe() }));
    router.get("/enqueue", async (c) => {
      await ctx.queue!.add("probe", "probe", {});
      return c.json({ here: probe() });
    });
    router.get("/emit", (c) => {
      ctx.events.emit("qa-requester:probed", {});
      return c.json({ here: probe() });
    });
    router.get("/later", (c) => {
      setTimeout(() => (seen.timer = probe()), 20);
      return c.json({ here: probe() });
    });
    router.get("/run", async (c) => {
      await ctx.agents!.run({ agentId: c.req.query("agent")!, message: "go" });
      return c.json({ here: probe() });
    });
    return router;
  },

  hooks: {
    async onStartup() {
      seen.startup = probe();
    },
  },
};
