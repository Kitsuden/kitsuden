/**
 * The admin panel served by `kitsuden-server` (packages/server/bin/panel.mjs)
 * ============================================================================
 *
 * A project made with `npm create kitsuden` has one process: the API, which also serves the
 * panel's build on its own origin. What must stay true is that the API stays the API:
 *
 *   · its root-level routes are never answered from disk or with `index.html`;
 *   · an unknown `/api/…` route still gets the API's 404, not a page of HTML;
 *   · writes and WebSocket upgrades reach it untouched, with Bun's `server` argument;
 *   · a URL can never read a file outside the panel's build, or a dotfile inside it.
 *
 * The module has no dependency on Bun, so this runs it as it is, over a build made of
 * three files in a temporary folder.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import {
  contentTypeOf,
  createPanelHandler,
  isReservedPath,
  PANEL_CSP,
  PANEL_HEADERS,
  panelFile,
} from "../../packages/server/bin/panel.mjs";

const ROOT = resolve(__dirname, "../..");
const tmp = mkdtempSync(join(tmpdir(), "kitsuden-panel-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const INDEX = "<!doctype html><title>panel</title>";
const dir = join(tmp, "panel");
mkdirSync(join(dir, "_app", "immutable", "chunks"), { recursive: true });
mkdirSync(join(dir, "api"), { recursive: true });
writeFileSync(join(dir, "index.html"), INDEX);
writeFileSync(join(dir, "favicon.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
writeFileSync(join(dir, "_app", "immutable", "chunks", "app.abc123.js"), "export const a = 1;");
writeFileSync(join(dir, "_app", "version.json"), '{"version":"1"}');
writeFileSync(join(dir, ".secret"), "dotfile");
// Files whose names collide with the API's routes: they must never be served.
writeFileSync(join(dir, "api", "health"), "from disk");
writeFileSync(join(dir, "llms.txt"), "from disk");
writeFileSync(join(dir, "live"), "from disk");
// Next to the build, not in it.
writeFileSync(join(tmp, "outside.txt"), "outside the panel");

/** An API that records what reached it and answers like Hono's: JSON, 404 for the unknown. */
function fakeApi() {
  const calls: { method: string; path: string; server: unknown; req: Request }[] = [];
  const known = new Map<string, string>([
    ["/api/health", '{"status":"ok"}'],
    ["/llms.txt", "# the agent guide"],
    ["/live", '{"live":true}'],
    ["/admin/activity", '{"rows":[]}'],
  ]);
  const apiFetch = async (req: Request, server?: unknown) => {
    const path = new URL(req.url).pathname;
    calls.push({ method: req.method, path, server, req });
    const body = known.get(path);
    if (body !== undefined) return new Response(body, { status: 200 });
    return new Response('{"error":"Not Found"}', {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  };
  return { apiFetch, calls };
}

const HTML = { accept: "text/html,application/xhtml+xml,*/*;q=0.8" };
const get = (path: string, headers: Record<string, string> = {}, method = "GET") =>
  new Request(`http://localhost:3000${path}`, { method, headers });

function setup() {
  const api = fakeApi();
  const handler = createPanelHandler({ dir, apiFetch: api.apiFetch });
  return { ...api, handler };
}

describe("the API's own paths", () => {
  it.each(["/api/health", "/llms.txt", "/live"])(
    "%s goes to the API untouched, even with a file of that name in the build",
    async (path) => {
      const { handler, calls } = setup();
      const server = { upgrade() {} };
      const res = await handler(get(path, HTML), server);
      expect(calls).toHaveLength(1);
      expect(calls[0]!.server).toBe(server);
      expect(await res.text()).not.toBe("from disk");
      expect(res.headers.get("content-security-policy")).toBeNull();
    }
  );

  it("an unknown /api route keeps the API's JSON 404, even for a browser", async () => {
    const { handler } = setup();
    const res = await handler(get("/api/nope", HTML));
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.text()).toBe('{"error":"Not Found"}');
  });

  it.each([
    "/api",
    "/api/",
    "/api/mcp",
    "/llms.txt",
    "/llms-full.txt",
    "/media/a.png",
    "/live",
    "/ready",
    "/health",
    "/metrics",
    "/slo",
    "/.well-known/oauth-authorization-server",
  ])("%s is reserved", (path) => {
    expect(isReservedPath(path)).toBe(true);
  });

  it.each([
    "/",
    "/collections/posts",
    "/apiary",
    "/mcp",
    "/healthy",
    "/admin/connectors",
    "/_app/x.js",
  ])("%s is not: it is the panel's, or falls to the API's 404", (path) => {
    expect(isReservedPath(path)).toBe(false);
  });

  it("a configured media prefix is reserved too", () => {
    expect(isReservedPath("/files/a.png")).toBe(false);
    expect(isReservedPath("/files/a.png", ["/files"])).toBe(true);
  });

  it("every reserved root route exists in the API", () => {
    const index = readFileSync(join(ROOT, "apps/api/src/index.ts"), "utf8");
    const observability = readFileSync(join(ROOT, "apps/api/src/lib/observability.ts"), "utf8");
    const oauth = readFileSync(join(ROOT, "apps/api/src/routes/oauth.ts"), "utf8");
    expect(index).toContain('app.get("/llms.txt"');
    expect(index).toContain("app.get(`${BASE_URL_LOCAL}/*`");
    expect(readFileSync(join(ROOT, "apps/api/src/lib/store.ts"), "utf8")).toContain(
      'process.env.STORAGE_LOCAL_URL || "/media"'
    );
    for (const route of ["/live", "/ready", "/health", "/metrics", "/slo"]) {
      expect(observability, route).toMatch(
        new RegExp(`observabilityRoutes\\.get\\(\\s*"${route}"`)
      );
    }
    expect(oauth).toContain('oauthRoutes.get("/.well-known/oauth-authorization-server"');
  });
});

describe("the panel's files", () => {
  it("/ is index.html, never cached under that name, with the panel's headers", async () => {
    const { handler, calls } = setup();
    const res = await handler(get("/", HTML));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(INDEX);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(res.headers.get("content-security-policy")).toBe(PANEL_CSP);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(res.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(calls).toHaveLength(0);
  });

  it("a hashed file is JavaScript, cached for good", async () => {
    const { handler, calls } = setup();
    const res = await handler(get("/_app/immutable/chunks/app.abc123.js"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(res.headers.get("content-security-policy")).toBe(PANEL_CSP);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await res.text()).toBe("export const a = 1;");
    expect(calls).toHaveLength(0);
  });

  it("any other file keeps its name across builds, so it is revalidated", async () => {
    const { handler } = setup();
    const res = await handler(get("/_app/version.json"));
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    const again = await handler(
      get("/_app/version.json", { "if-none-match": res.headers.get("etag")! })
    );
    expect(again.status).toBe(304);
    expect(await again.text()).toBe("");
  });

  it("HEAD gets the headers and no body", async () => {
    const { handler } = setup();
    const res = await handler(get("/favicon.svg", {}, "HEAD"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/svg+xml");
    expect(await res.text()).toBe("");
  });

  it("an unknown extension is never guessed", () => {
    expect(contentTypeOf("a.bin")).toBe("application/octet-stream");
    expect(contentTypeOf("A.WOFF2")).toBe("font/woff2");
  });
});

describe("nothing outside the build, and no dotfile", () => {
  it.each([
    "/../outside.txt",
    "/..%2Foutside.txt",
    "/%2e%2e/outside.txt",
    "/_app/../../outside.txt",
    "/_app/%2e%2e/%2e%2e/outside.txt",
    "/..\\outside.txt",
    "/%5c..%5coutside.txt",
    "/.secret",
    "/%2esecret",
    "/_app/.hidden",
    "/%00",
    "/%E0%A4%A",
    "//etc/passwd",
  ])("%s is not a file of the panel", async (path) => {
    expect(await panelFile(dir, path)).toBeNull();
  });

  it("a traversal reaches the API's 404, not the file", async () => {
    const { handler, calls } = setup();
    // `new Request` normalises `/../`; the encoded forms are what arrive as written.
    for (const path of ["/..%2Foutside.txt", "/%2e%2e%2foutside.txt", "/.secret"]) {
      const res = await handler(get(path));
      expect(res.status, path).toBe(404);
      expect(await res.text(), path).not.toContain("outside the panel");
    }
    expect(calls).toHaveLength(3);
  });

  it("a folder is not a file", async () => {
    expect(await panelFile(dir, "/_app")).toBeNull();
    expect(await panelFile(dir, "/_app/")).toBeNull();
    expect(await panelFile(dir, "/_app/immutable/chunks/app.abc123.js")).not.toBeNull();
  });
});

describe("a page of the single-page app", () => {
  it("is index.html only when the API says 404 to a GET that asks for HTML", async () => {
    const { handler, calls } = setup();
    const res = await handler(get("/collections/posts", HTML));
    expect(calls.map((c) => c.path)).toEqual(["/collections/posts"]);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(INDEX);
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(res.headers.get("content-security-policy")).toBe(PANEL_CSP);
  });

  it("not for a client that did not ask for HTML (curl, fetch, an agent)", async () => {
    const { handler } = setup();
    for (const headers of [{}, { accept: "application/json" }, { accept: "*/*" }]) {
      const res = await handler(get("/collections/posts", headers));
      expect(res.status).toBe(404);
      expect(await res.text()).toBe('{"error":"Not Found"}');
    }
  });

  it("not when the API has that route: its answer stands", async () => {
    const { handler } = setup();
    const res = await handler(get("/admin/activity", HTML));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('{"rows":[]}');
    expect(res.headers.get("content-security-policy")).toBeNull();
  });

  it("not for HEAD", async () => {
    const { handler } = setup();
    expect((await handler(get("/collections/posts", HTML, "HEAD"))).status).toBe(404);
  });
});

describe("what is not a read", () => {
  it.each(["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])(
    "%s passes through unchanged, even to a path that is a file",
    async (method) => {
      const { handler, calls } = setup();
      const server = {};
      const req = new Request("http://localhost:3000/", { method, headers: HTML });
      const res = await handler(req, server);
      expect(calls).toHaveLength(1);
      expect(calls[0]!.req).toBe(req);
      expect(calls[0]!.server).toBe(server);
      expect(res.status).toBe(404);
      expect(res.headers.get("content-security-policy")).toBeNull();
    }
  );

  it("a WebSocket upgrade goes to the API with Bun's server, and its answer is returned as is", async () => {
    const calls: unknown[] = [];
    const handler = createPanelHandler({
      dir,
      // Bun's convention: `undefined` after `server.upgrade(req)`.
      apiFetch: (req: Request, server?: unknown) => {
        calls.push([req, server]);
        return undefined as unknown as Response;
      },
    });
    const server = { upgrade: () => true };
    const req = get("/api/realtime", { upgrade: "websocket", connection: "Upgrade" });
    expect(await handler(req, server)).toBeUndefined();
    expect(calls).toEqual([[req, server]]);
    // Also on a path that is a file: an upgrade is never a read of the panel.
    const onFile = get("/", { upgrade: "websocket" });
    expect(await handler(onFile, server)).toBeUndefined();
    expect(calls).toHaveLength(2);
  });
});

describe("the same headers as the Docker install's proxies", () => {
  it("the policy is nginx's $panel_csp and Caddy's, character by character", () => {
    const nginx = readFileSync(join(ROOT, "docker/nginx-admin.conf"), "utf8");
    const caddy = readFileSync(join(ROOT, "docker/Caddyfile"), "utf8");
    expect(nginx.match(/set \$panel_csp "([^"]+)";/)?.[1]).toBe(PANEL_CSP);
    expect(caddy.match(/header Content-Security-Policy "([^"]+)"/)?.[1]).toBe(PANEL_CSP);
  });

  it("and the rest of what they add to a panel response", () => {
    const nginx = readFileSync(join(ROOT, "docker/nginx-admin.conf"), "utf8");
    const caddy = readFileSync(join(ROOT, "docker/Caddyfile"), "utf8");
    for (const name of ["X-Frame-Options", "X-Content-Type-Options", "X-XSS-Protection"]) {
      const value = nginx.match(new RegExp(`^    add_header ${name} "([^"]+)" always;`, "m"))?.[1];
      expect(PANEL_HEADERS[name as keyof typeof PANEL_HEADERS], name).toBe(value);
    }
    expect(PANEL_HEADERS["Referrer-Policy"]).toBe(caddy.match(/Referrer-Policy "([^"]+)"/)?.[1]);
  });
});

describe("the server package ships and wires it", () => {
  const bin = readFileSync(join(ROOT, "packages/server/bin/kitsuden-server.mjs"), "utf8");
  const stage = readFileSync(join(ROOT, "packages/server/scripts/stage.mjs"), "utf8");
  const pkg = JSON.parse(readFileSync(join(ROOT, "packages/server/package.json"), "utf8"));

  it("ADMIN_URL is defaulted before the API is imported: it reads it once", () => {
    const set = bin.indexOf("process.env.ADMIN_URL = ownOrigin()");
    const load = bin.indexOf(
      'await import(pathToFileURL(join(SERVER, "apps", "api", "src", "index.ts"))'
    );
    expect(set).toBeGreaterThan(-1);
    expect(load).toBeGreaterThan(set);
    expect(bin).toContain("--no-panel");
  });

  it("the release build cannot pack a server without its panel", () => {
    expect(pkg.scripts["build:release"]).toContain("--build-panel");
    expect(pkg.scripts.prepack).toContain("--script=build:release");
    expect(pkg.scripts.prepublishOnly).toContain("--require=bin/panel.mjs,dist/panel/index.html");
    expect(pkg.files).toEqual(expect.arrayContaining(["bin", "dist"]));
    expect(stage).toContain('VITE_API_URL: ""');
  });

  it("stages the registry client the API imports from the CLI: without it the server does not boot", () => {
    const code = readFileSync(join(ROOT, "apps/api/src/lib/kon-registry/registry-code.ts"), "utf8");
    expect(code).toContain("packages/cli/src/registry/client.js");
    expect(stage).toContain('"packages/cli/src/registry"');
  });
});
