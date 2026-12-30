/**
 * A kon that runs an agent for whoever asks it, over its own rows
 * (agent-delegated-run-http.test.ts).
 */
import type { KonContext } from "@kitsuden/shared";
import { Hono } from "hono";

import { defineKonSdk } from "../../../../../../packages/engine/src/operations";
import { reads } from "../../helpers/delegation-kon";

export const kon = defineKonSdk({
  id: "kon-qa-delegated-http",
  name: "Delegated run test",
  version: "0.1.0",
  mountPath: "/api/qa-delegated-http",
  operations: [
    reads("list-rows", {}),
    reads("throws", {
      handle: () => {
        throw new TypeError("while reading of-the-editor");
      },
    }),
  ],
  legacyRoutes(ctx: KonContext) {
    const router = new Hono();
    router.get("/ask", async (c) => {
      const asRequester = ctx.agents!.requester!();
      const read: string[] = [];
      const run = await ctx.agents!.run({
        agentId: c.req.query("agent")!,
        message: "what is mine?",
        toolset: "kon:qa-delegated-http",
        asRequester,
        onEvent: (event) => {
          if (event.type === "tool-result") read.push(String(event.output));
        },
      });
      return c.json({ answer: run.response, read });
    });
    return router;
  },
});
