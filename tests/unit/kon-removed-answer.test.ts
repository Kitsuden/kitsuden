/**
 * What a removed kon's routes answer until the next restart
 * ============================================================================
 *
 * A kon loaded at startup keeps its routes after it is removed from the panel (Hono's route table
 * is frozen), so its gate answers 404. It used to say "exists but is not activated. Activate it",
 * which the API then refuses ("Kon not installed"). Found by trying the panel end to end.
 *
 * kitsuden-test: needs-no-kons
 */
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";

import {
  inactiveKonBody,
  konActivationGuard,
  konRemoved,
  markKonRemoved,
  resetKonActivationForTests,
  trackStartupKon,
} from "../../apps/api/src/lib/kon-activation";

afterEach(() => resetKonActivationForTests());

function appFor(rows: { key: string; enabled: boolean }[]) {
  resetKonActivationForTests(async () => rows);
  trackStartupKon("kon-hello", true);
  const app = new Hono();
  app.use("/api/hello/*", konActivationGuard("kon-hello"));
  app.get("/api/hello/", (c) => c.json({ ok: true }));
  return app;
}

describe("the gate of a startup kon", () => {
  it("serves the kon while it is on", async () => {
    const res = await appFor([{ key: "kon-hello", enabled: true }]).request("/api/hello/");
    expect(res.status).toBe(200);
  });

  it("says 'activate it' when the kon is only switched off", async () => {
    const res = await appFor([{ key: "kon-hello", enabled: false }]).request("/api/hello/");
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Kon not activated");
  });

  it("says 'removed' once the kon was removed from the panel", async () => {
    const app = appFor([{ key: "kon-hello", enabled: false }]);
    markKonRemoved("kon-hello");
    const res = await app.request("/api/hello/");
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe("Kon not installed");
    expect(body.message).toContain("was removed");
    expect(body.message).not.toContain("Activate it");
  });

  it("forgets the removal when the kon is installed again, with or without the prefix", () => {
    markKonRemoved("hello");
    expect(konRemoved("kon-hello")).toBe(true);
    markKonRemoved("kon-hello", false);
    expect(konRemoved("hello")).toBe(false);
    expect(inactiveKonBody("kon-hello").error).toBe("Kon not activated");
  });
});
