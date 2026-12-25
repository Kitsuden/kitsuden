/**
 * SIGTERM behind a balancer (lib/shutdown.ts): /ready says 503 first, then the HTTP server stops
 * accepting connections, then the timers stop, then the workers and the queue finish.
 */
import { afterEach, describe, expect, it } from "vitest";

import { observabilityRoutes } from "../../apps/api/src/lib/observability";
import {
  drainMs,
  isDraining,
  resetShutdownForTests,
  setHttpStop,
  shutDown,
} from "../../apps/api/src/lib/shutdown";

afterEach(() => resetShutdownForTests());

describe("shutDown", () => {
  it("drains, stops the server, then the timers, then the teardown", async () => {
    const order: string[] = [];
    setHttpStop(() => order.push("http"));
    await shutDown({
      env: { KITSUDEN_DRAIN_MS: "50" },
      wait: async (ms) => {
        order.push(`wait ${ms} (draining: ${isDraining()})`);
      },
      stopTimers: [
        () => order.push("cron"),
        () => {
          throw new Error("a timer that fails");
        },
        () => order.push("schedules"),
      ],
      teardown: [() => order.push("queue"), async () => order.push("valkey")],
    });
    expect(order).toEqual([
      "wait 50 (draining: true)",
      "http",
      "cron",
      "schedules",
      "queue",
      "valkey",
    ]);
  });

  it("drains 5 s by default with several replicas, not at all on one", () => {
    expect(drainMs({ KITSUDEN_CLOUD: "true" })).toBe(5000);
    expect(drainMs({})).toBe(0);
    expect(drainMs({ KITSUDEN_DRAIN_MS: "1200" })).toBe(1200);
    expect(drainMs({ KITSUDEN_DRAIN_MS: "nope", KITSUDEN_CLOUD: "true" })).toBe(5000);
  });
});

describe("/ready while draining", () => {
  it("answers 503 so the balancer takes the replica out", async () => {
    await shutDown({ env: {}, stopTimers: [], teardown: [] });
    const res = await observabilityRoutes.request("/ready");
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ status: "draining" });
  });
});
