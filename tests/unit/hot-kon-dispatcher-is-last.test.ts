/**
 * The hot-kon catch-all is the last route of the API
 * ============================================================================
 *
 * `registerHotKonDispatcher(app)` adds `ALL /api/*` (lib/hot-kons.ts), which answers `notFound`
 * for any path no panel-installed kon claims. Hono runs handlers in the order they were
 * registered, so a route added after it is never reached: on the first try this put the docs and
 * `/api/llms.txt` behind a 404. Nothing in index.ts may register a route after it.
 *
 * kitsuden-test: needs-no-kons
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const index = readFileSync(resolve(__dirname, "../../apps/api/src/index.ts"), "utf8");

describe("apps/api/src/index.ts", () => {
  it("registers no route after the hot-kon dispatcher", () => {
    const at = index.indexOf("registerHotKonDispatcher(app)");
    expect(at).toBeGreaterThan(0);
    const after = index.slice(at);
    const routes = [...after.matchAll(/\bapp\.(get|post|put|patch|delete|all|route|on)\(/g)].map(
      (m) => m[0]
    );
    expect(routes).toEqual([]);
  });

  it("comes after the docs and the agent guide", () => {
    const at = index.indexOf("registerHotKonDispatcher(app)");
    for (const route of ['app.route("/api/docs"', 'app.get("/api/llms.txt"']) {
      const where = index.indexOf(route);
      expect(where, route).toBeGreaterThan(0);
      expect(where, route).toBeLessThan(at);
    }
  });
});
