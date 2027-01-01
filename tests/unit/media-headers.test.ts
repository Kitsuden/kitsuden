/**
 * `/media` has to be embeddable from another site
 * ============================================================================
 *
 * `secureHeaders()` sets `Cross-Origin-Resource-Policy: same-origin` on everything.
 * For the API that is fine; for `/media` it is a silent disaster: the browser
 * receives the whole image with a 200 and refuses to paint it, without a single error
 * on the page. It happened with the self-hosted card images.
 *
 * It uses the API's own middleware (`middleware/resource-policy.ts`) and
 * checks both halves: that `/media` comes out `cross-origin` and that the API
 * STILL comes out `same-origin` — opening the policy for everything would be fixing
 * the images by breaking the API's protection.
 */
import { Hono } from "hono";
import { describe, expect, it } from "vitest";

import { securityHeaders } from "../../apps/api/src/middleware/resource-policy";

const BASE = "/media";
const app = new Hono();
app.use("*", securityHeaders(BASE));
// The /media handler sets its own header: it must not be lost
app.get(
  `${BASE}/*`,
  () => new Response("img", { headers: { "Cache-Control": "public, max-age=31536000, immutable" } })
);
app.get("/api/media/preset/:id/:preset", (c) => {
  if (c.req.param("preset") === "nope") return c.json({ error: "Unknown preset" }, 400);
  if (c.req.header("if-none-match")) return c.body(null, 304);
  return c.body("img", 200, { "content-type": "image/webp" });
});
app.get("/api/x/public/widget.js", (c) => c.body("1", 200, { "content-type": "text/javascript" }));
app.get("/api/x/public/data.js", (c) => c.json({ ok: true }));
app.get("/api/something", (c) => c.json({ ok: true }));
// «/medialibrary» starts with «/media» but is not «/media/»: it must not be opened
app.get("/medialibrary", (c) => c.text("x"));

const headers = async (route: string) => (await app.request(route)).headers;

describe("/media headers", () => {
  it("an image can be embedded from another site", async () => {
    expect((await headers("/media/cards/x.webp")).get("Cross-Origin-Resource-Policy")).toBe(
      "cross-origin"
    );
  });

  it("the API stays protected", async () => {
    expect((await headers("/api/something")).get("Cross-Origin-Resource-Policy")).toBe(
      "same-origin"
    );
  });

  it("the rest of the security headers remain on /media", async () => {
    const h = await headers("/media/cards/x.webp");
    expect(h.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("the cache the handler sets is not lost", async () => {
    expect((await headers("/media/cards/x.webp")).get("Cache-Control")).toContain("immutable");
  });

  it("a similar prefix is NOT opened", async () => {
    expect((await headers("/medialibrary")).get("Cross-Origin-Resource-Policy")).toBe(
      "same-origin"
    );
  });

  const CORP = "Cross-Origin-Resource-Policy";

  it("an uploaded cover in a named size can be embedded from another site", async () => {
    expect((await headers("/api/media/preset/1/medium?v=2")).get(CORP)).toBe("cross-origin");
    const again = await app.request("/api/media/preset/1/medium", {
      headers: { "if-none-match": "x" },
    });
    expect(again.status).toBe(304);
    expect(again.headers.get(CORP)).toBe("cross-origin");
  });

  it("an error on that same route is not opened", async () => {
    expect((await headers("/api/media/preset/1/nope")).get(CORP)).toBe("same-origin");
  });

  it("a kon's public script is opened; JSON under a .js path is not", async () => {
    expect((await headers("/api/x/public/widget.js")).get(CORP)).toBe("cross-origin");
    expect((await headers("/api/x/public/data.js")).get(CORP)).toBe("same-origin");
  });
});
