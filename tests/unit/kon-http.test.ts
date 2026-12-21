/**
 * A kon's `http` section in kon.json (lib/kon-http.ts): the gates and own body-limit paths the
 * core used to hold for the kons of Kitsuden/kitsuden-kons (until 2026-12-07).
 *
 *   - every path is relative to the kon's mount, so a kon can only gate its own routes;
 *   - a declaration that does not validate is refused (the loader does not mount the kon);
 *   - registering a kon again replaces its rules, and `pattern` is tested on the mount-relative path;
 *   - the rules apply at every mount given (current and former paths);
 *   - a mount that is not `/api/<segment>…` is refused, and a kon that is off is reserved only at
 *     mounts nobody serves, so its gates and own body limits cannot reach `/api` or a core route;
 *   - a kon with no `http` (published before kons declared it) gets the core's former rules, and
 *     kon-members its former magic-link limit (lib/kon-legacy-declarations.ts).
 */
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";

import { hasOwnLimit } from "../../apps/api/src/lib/body-limit";
import { reservableMountRoutes } from "../../apps/api/src/lib/deferred-kons";
import { forgetKonHttp, konHttpProblem, registerKonHttp } from "../../apps/api/src/lib/kon-http";
import {
  konRateLimitsWithLegacy,
  legacyRateLimitsFor,
} from "../../apps/api/src/lib/kon-legacy-declarations";
import { ADMIN_ONLY_ROUTES, ruleFor } from "../../apps/api/src/middleware/auth-guard";

afterEach(() => {
  forgetKonHttp("kon-demo");
  forgetKonHttp("kon-crm");
  vi.restoreAllMocks();
});

describe("konHttpProblem", () => {
  const bad = (http: unknown) => konHttpProblem("kon-demo", http);

  it("accepts nothing, or a valid section", () => {
    expect(bad(undefined)).toBeNull();
    expect(
      bad({
        gates: [
          { path: "/", methods: ["POST"], role: "staff" },
          { path: "/x/y", pattern: "^/x/y/[^/]+$", role: "session", withoutKonScope: true },
        ],
        ownBodyLimit: ["/media"],
      })
    ).toBeNull();
  });

  it("refuses what would reach outside the kon or would not mean what it says", () => {
    expect(bad([])).toMatch(/object/);
    expect(bad({ gate: [] })).toMatch(/unknown keys: gate/);
    expect(bad({ gates: [{ path: "/api/items" }] })).toBeNull(); // relative: /api/items UNDER the kon
    expect(bad({ gates: [{ path: "../items" }] })).toMatch(/relative to the kon's mount/);
    expect(bad({ gates: [{ path: "/x/" }] })).toMatch(/relative to the kon's mount/);
    expect(bad({ gates: [{ path: "/", methods: ["post"] }] })).toMatch(/capitals/);
    expect(bad({ gates: [{ path: "/", methods: [] }] })).toMatch(/capitals/);
    expect(bad({ gates: [{ path: "/", pattern: "x" }] })).toMatch(/starts with '\^'/);
    expect(bad({ gates: [{ path: "/", pattern: "^(" }] })).toMatch(/not a valid/);
    expect(bad({ gates: [{ path: "/", role: "editor" }] })).toMatch(/admin, staff or session/);
    expect(bad({ gates: [{ path: "/", agentScope: "admin" }] })).toMatch(/content:edit/);
    expect(bad({ gates: [{ path: "/", open: true }] })).toMatch(/unknown keys: open/);
    expect(bad({ ownBodyLimit: ["media"] })).toMatch(/ownBodyLimit/);
    expect(() => registerKonHttp("kon-demo", ["/api/demo"], { gates: [{ path: "x" }] })).toThrow(
      /relative/
    );
  });
});

describe("registerKonHttp", () => {
  it("gates only under the kon's mounts, with a mount-relative pattern", () => {
    registerKonHttp("kon-demo", ["/api/demo", "/api/old-demo"], {
      gates: [
        { path: "/", role: "staff", pattern: "^/(?!public(/|$))" },
        { path: "/files", methods: ["POST"] },
      ],
    });
    const rule = (m: string, p: string) => ruleFor(ADMIN_ONLY_ROUTES, m, p);
    expect(rule("GET", "/api/demo")?.role).toBe("staff");
    expect(rule("GET", "/api/demo/contacts")?.konId).toBe("kon-demo");
    expect(rule("GET", "/api/demo/public/form")).toBeNull();
    expect(rule("GET", "/api/demo/publicity")?.role).toBe("staff");
    expect(rule("GET", "/api/old-demo/contacts")?.role).toBe("staff");
    expect(rule("GET", "/api/demox")).toBeNull();
    expect(rule("GET", "/api/items/x")?.konId).toBeUndefined();
  });

  it("registering again replaces the kon's rules; forgetting removes them", () => {
    registerKonHttp("kon-demo", ["/api/demo"], { gates: [{ path: "/", role: "staff" }] });
    registerKonHttp("kon-demo", ["/api/demo"], { gates: [{ path: "/a", role: "session" }] });
    expect(ADMIN_ONLY_ROUTES.filter((r) => r.konId === "kon-demo")).toHaveLength(1);
    expect(ruleFor(ADMIN_ONLY_ROUTES, "GET", "/api/demo/b")).toBeNull();
    forgetKonHttp("kon-demo");
    expect(ADMIN_ONLY_ROUTES.some((r) => r.konId === "kon-demo")).toBe(false);
  });

  it("own body-limit paths go under the mount", () => {
    registerKonHttp("kon-demo", ["/api/demo"], { ownBodyLimit: ["/media"] });
    expect(hasOwnLimit("/api/demo/media/1")).toBe(true);
    expect(hasOwnLimit("/api/demo/other")).toBe(false);
  });
});

describe("mounts", () => {
  it("refuses a mount that is not /api/<segment>…, before registering anything", () => {
    for (const mount of ["/api", "/api/", "/", "/api/*", "/api/:x", "/other/x"]) {
      expect(() => registerKonHttp("kon-demo", [mount], { ownBodyLimit: ["/"] })).toThrow(
        /must be \/api\/<segment>/
      );
    }
    expect(() =>
      registerKonHttp("kon-demo", ["/api/demo", "/api"], {
        gates: [{ path: "/", role: "admin" }],
        ownBodyLimit: ["/"],
      })
    ).toThrow(/must be \/api\/<segment>/);
    expect(hasOwnLimit("/api/anything")).toBe(false);
    expect(hasOwnLimit("/api/demo/x")).toBe(false);
    expect(ADMIN_ONLY_ROUTES.some((r) => r.konId === "kon-demo")).toBe(false);
  });

  it("a kon that is off is reserved only at well-formed mounts nobody serves", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const app = new Hono();
    app.all("/api/auth/*", (c) => c.text("core"));
    app.get("/api/media", (c) => c.text("core"));
    expect(
      reservableMountRoutes(app as never, "kon-demo", [
        "/api",
        "/api/auth",
        "/api/media",
        "/api/x/*",
        "/api/demo",
        "/api/demo",
        "/api/custom/kon-demo",
      ])
    ).toEqual(["/api/demo", "/api/custom/kon-demo"]);
  });
});

describe("kons published before they declared it", () => {
  it("a kon with no http gets the gates the core held for it", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    registerKonHttp("kon-crm", ["/api/crm"], undefined);
    const rule = (m: string, p: string) => ruleFor(ADMIN_ONLY_ROUTES, m, p);
    expect(rule("GET", "/api/crm/contacts")?.role).toBe("staff");
    expect(rule("POST", "/api/crm/public/form")).toBeNull();
  });

  it("what a kon declares replaces them, even when it declares no gates", () => {
    registerKonHttp("kon-crm", ["/api/crm"], {});
    expect(ruleFor(ADMIN_ONLY_ROUTES, "GET", "/api/crm/contacts")).toBeNull();
  });

  it("kon-members keeps its magic-link limit unless it limits /signin itself", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const own = { path: "/signin", limit: 3, window: 600 };
    expect(konRateLimitsWithLegacy("kon-members", undefined)).toEqual([
      expect.objectContaining({ path: "/signin", limit: 5, window: 3600, failClosed: true }),
    ]);
    expect(konRateLimitsWithLegacy("kon-members", [own])).toEqual([own]);
    expect(konRateLimitsWithLegacy("kon-demo", undefined)).toEqual([]);
  });

  it("from kon-members 2.0.0 (no sign-in of its own) the core adds no limit to a route that is gone", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(konRateLimitsWithLegacy("kon-members", undefined, "1.0.4")).toHaveLength(1);
    expect(konRateLimitsWithLegacy("kon-members", undefined, "2.0.0")).toEqual([]);
    expect(konRateLimitsWithLegacy("kon-members", undefined, "2.1.0-beta.1")).toEqual([]);
    expect(konRateLimitsWithLegacy("kon-members", undefined, "10.0.0")).toEqual([]);
    // A version it cannot read keeps the brake.
    expect(konRateLimitsWithLegacy("kon-members", undefined, "next")).toHaveLength(1);
    expect(legacyRateLimitsFor("kon-members", "1.9.9")).toHaveLength(1);
    expect(legacyRateLimitsFor("kon-members", "2.0.0")).toEqual([]);
  });
});
