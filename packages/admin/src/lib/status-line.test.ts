/** The shell's status bar, from GET /api/health ($lib/status-line.ts). */
import { describe, expect, it } from "vitest";

import { environmentLine, statusItems, type HealthBody } from "./status-line";

const t = (key: string, vars?: Record<string, unknown>) =>
  vars ? `${key}(${Object.values(vars).join(",")})` : key;
const at = new Date("2026-11-27T12:04:05Z");

const FULL: HealthBody = {
  status: "ok",
  version: "0.9.0-beta",
  environment: "production",
  checks: {
    database: { status: "ok", details: { responseTime: "3ms" } },
    queue: { status: "ok", details: { worker: "running", waiting: 2, dead: 0 } },
    realtime: { status: "ok" },
    storage: { status: "ok" },
  },
};

const byId = (items: ReturnType<typeof statusItems>) =>
  Object.fromEntries(items.map((i) => [i.id, i]));

describe("status bar readings", () => {
  it("an administrator sees each dependency with its figure, and links", () => {
    const items = statusItems(
      { body: FULL, reachable: true, at },
      { admin: true, locale: "en", t }
    );
    expect(items.map((i) => i.id)).toEqual(["api", "database", "queue", "storage", "sync"]);
    const i = byId(items);
    expect(i.api).toMatchObject({ status: "ok", live: true, href: "/health" });
    expect(i.database).toMatchObject({ status: "ok", value: "3 ms" });
    expect(i.queue).toMatchObject({
      status: "ok",
      value: "statusLine.queueWaiting(2)",
      href: "/activity?tab=queue",
    });
    expect(i.sync!.value).toMatch(/\d/);
  });

  it("dead jobs are what the queue shows, as a warning", () => {
    const body: HealthBody = {
      ...FULL,
      checks: { ...FULL.checks, queue: { status: "warning", details: { waiting: 0, dead: 4 } } },
    };
    const q = byId(
      statusItems({ body, reachable: true, at }, { admin: true, locale: "en", t })
    ).queue!;
    expect(q).toMatchObject({ status: "warn", value: "statusLine.queueDead(4)" });
  });

  it("someone who is not an administrator gets verdicts only: no figures, no links", () => {
    const verdicts: HealthBody = {
      status: "degraded",
      version: "0.9.0-beta",
      checks: { database: { status: "error" }, queue: { status: "ok" }, storage: { status: "ok" } },
    };
    const i = byId(
      statusItems({ body: verdicts, reachable: true, at }, { admin: false, locale: "en", t })
    );
    expect(i.api).toMatchObject({ status: "warn", href: undefined });
    expect(i.database).toMatchObject({ status: "down", value: undefined });
    expect(i.queue).toMatchObject({ status: "ok", value: undefined, href: undefined });
  });

  it("an API that does not answer is down and nothing else is claimed; before the first poll, unknown", () => {
    expect(
      statusItems({ body: null, reachable: false, at }, { admin: true, locale: "en", t })
    ).toEqual([
      { id: "api", label: "statusLine.api", status: "down", live: true, href: "/health" },
    ]);
    expect(statusItems(null, { admin: true, locale: "en", t })[0]).toMatchObject({
      status: "unknown",
    });
  });

  it("the far end says environment and version, or what there is", () => {
    expect(environmentLine(FULL)).toBe("production · 0.9.0-beta");
    expect(environmentLine({ status: "ok", version: "0.9.0-beta" })).toBe("0.9.0-beta");
    expect(environmentLine(null)).toBe("");
  });
});
