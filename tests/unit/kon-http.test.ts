/**
 * A kon's `http` section in kon.json (lib/kon-http.ts): the gates and own body-limit paths the
 * core used to hold for the kons of Kitsuden/kitsuden-kons (until 2026-12-07).
 *
 *   - every path is relative to the kon's mount, so a kon can only gate its own routes;
 *   - a declaration that does not validate is refused (the loader does not mount the kon);
 *   - registering a kon again replaces its rules, and `pattern` is tested on the mount-relative path;
 *   - the rules apply at every mount given (current and former paths).
 */
import { afterEach, describe, expect, it } from "vitest";

import { hasOwnLimit } from "../../apps/api/src/lib/body-limit";
import { forgetKonHttp, konHttpProblem, registerKonHttp } from "../../apps/api/src/lib/kon-http";
import { ADMIN_ONLY_ROUTES, ruleFor } from "../../apps/api/src/middleware/auth-guard";

afterEach(() => {
  forgetKonHttp("kon-demo");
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
