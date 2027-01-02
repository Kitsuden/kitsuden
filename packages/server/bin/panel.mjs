/**
 * The admin panel, served by `kitsuden-server` itself, on the API's own origin.
 *
 * WHY: a project made with `npm create kitsuden` has one process and no proxy. The Docker
 * install puts nginx in front (docker/nginx-admin.conf): static files from disk, `/api/` to the
 * API, and `index.html` for every other path, because the panel is a single-page app. This
 * module is that nginx for the package: `createPanelHandler` wraps the API's `fetch`, so
 * `http://localhost:3000/` is the panel and `http://localhost:3000/api/…` is still the API. One
 * origin means no CORS and the session cookie just works, exactly as behind nginx.
 *
 * THE ORDER OF THE RULES (each one exists to keep the API the API):
 *
 *   1. Anything that is not GET or HEAD, and every WebSocket upgrade, goes to the API
 *      unchanged. The panel is read-only files.
 *   2. A RESERVED path (the API's own root-level routes, below) goes to the API unchanged,
 *      whatever is on disk and whatever the API answers. An agent that asks for a route that
 *      does not exist must get the API's JSON 404, never a page of HTML.
 *   3. A path that is a regular file of the panel's build is served from disk.
 *   4. Everything else goes to the API FIRST. Only when the API says 404 to a GET that asks
 *      for HTML (a browser navigation such as `/collections/posts`, a route that exists only
 *      inside the single-page app) is `index.html` returned. The API keeps every route it
 *      has or will have, without this file having to know them.
 *
 * Plain ESM with no dependencies and nothing from Bun: `tests/unit/server-panel.test.ts` runs
 * it on Node.
 */

import { realpath, readFile, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";

/**
 * The same value as `$panel_csp` in docker/nginx-admin.conf and the `header
 * Content-Security-Policy` of docker/Caddyfile; the reason for each directive is in the nginx
 * file. Keep the three in step (tests/unit/server-panel.test.ts compares them).
 */
export const PANEL_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob: https:; media-src 'self' blob: https:; font-src 'self' data: https://fonts.gstatic.com; connect-src 'self'; frame-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'";

/**
 * What the proxies add to a panel response: nginx sends the policy, X-Frame-Options, nosniff
 * and X-XSS-Protection; Caddy adds Referrer-Policy. HSTS is left to whoever terminates TLS:
 * this server speaks plain HTTP, where a browser ignores that header anyway.
 */
export const PANEL_HEADERS = Object.freeze({
  "Content-Security-Policy": PANEL_CSP,
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "SAMEORIGIN",
  "X-XSS-Protection": "1; mode=block",
  "Referrer-Policy": "strict-origin-when-cross-origin",
});

/**
 * The API's root-level routes (apps/api/src/index.ts and what it mounts at "/"):
 *
 *   /api/…            every API route
 *   /llms.txt         the agent guide (anything starting with /llms is kept for it)
 *   /media/…          uploaded files in local storage (STORAGE_LOCAL_URL; the server adds the
 *                     configured prefix when it is another one)
 *   /.well-known/…    OAuth metadata for MCP clients
 *   /live /ready /health /metrics /slo   probes and scraping (lib/observability.ts)
 *
 * The API's `/admin/…` observability routes are NOT listed: the panel has pages under
 * `/admin/` too, and rule 4 already sorts them out (the API answers its own, and says 404 to
 * the panel's). Nothing is served at `/mcp` or `/uploads` on the root: the MCP endpoint is
 * `/api/mcp`, and `/mcp` is a page of the panel.
 */
export const RESERVED_PATHS = Object.freeze([
  "/api",
  "/media",
  "/.well-known",
  "/live",
  "/ready",
  "/health",
  "/metrics",
  "/slo",
]);

/** Is this path the API's, whatever the panel's build contains? */
export function isReservedPath(pathname, extra = []) {
  if (pathname.startsWith("/llms")) return true;
  for (const base of [...RESERVED_PATHS, ...extra]) {
    if (!base || base === "/") continue;
    if (pathname === base || pathname.startsWith(`${base}/`)) return true;
  }
  return false;
}

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".eot": "application/vnd.ms-fontobject",
  ".wasm": "application/wasm",
};

/** With `nosniff`, an unknown extension must never be guessed: it downloads. */
export function contentTypeOf(file) {
  return TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";
}

/**
 * The file of the panel's build a URL path names, or null.
 *
 * Refused before touching the disk: a path that does not decode, a NUL, a backslash (a
 * separator on Windows), and any segment that starts with a dot, which covers `..` and every
 * dotfile. Then the resolved path must still be inside `dir`, and so must the real path
 * behind it: a symlink in the build cannot point outside.
 */
export async function panelFile(dir, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (!decoded.startsWith("/") || decoded.includes("\0") || decoded.includes("\\")) return null;
  const segments = decoded.split("/").slice(1);
  if (decoded === "/") segments[0] = "index.html";
  if (segments.some((s) => s === "" || s.startsWith("."))) return null;

  const root = resolve(dir);
  const file = resolve(root, ...segments);
  if (!file.startsWith(root + sep)) return null;
  try {
    const info = await stat(file);
    if (!info.isFile()) return null;
    const [realRoot, realFile] = await Promise.all([realpath(root), realpath(file)]);
    if (!realFile.startsWith(realRoot + sep)) return null;
    return { file, size: info.size, mtimeMs: info.mtimeMs };
  } catch {
    return null;
  }
}

/**
 * Only the files SvelteKit names after their content may be cached for good. `index.html`
 * and the rest of the build keep their names across versions, so a browser has to ask again
 * (`no-cache` revalidates with the ETag; it does not mean "do not store").
 */
function cacheControlOf(pathname) {
  return pathname.startsWith("/_app/immutable/")
    ? "public, max-age=31536000, immutable"
    : "no-cache";
}

const wantsHtml = (req) => (req.headers.get("accept") ?? "").toLowerCase().includes("text/html");

/**
 * Wraps the API's `fetch`.
 *
 * @param {object} o
 * @param {string} o.dir         the panel's build (the folder with `index.html`)
 * @param {(req: Request, server?: unknown) => Response | Promise<Response>} o.apiFetch
 * @param {string[]} [o.reserved]  more path prefixes that are the API's (a custom media prefix)
 * @returns {(req: Request, server?: unknown) => Promise<Response>}
 */
export function createPanelHandler({ dir, apiFetch, reserved = [] }) {
  const root = resolve(dir);

  async function serve(req, found, pathname, status = 200) {
    const headers = new Headers(PANEL_HEADERS);
    headers.set("Content-Type", contentTypeOf(found.file));
    headers.set("Cache-Control", cacheControlOf(pathname));
    // Size and modification time: enough to tell one build from the next without hashing.
    const etag = `W/"${found.size.toString(16)}-${Math.floor(found.mtimeMs).toString(16)}"`;
    headers.set("ETag", etag);
    if (status === 200 && req.headers.get("if-none-match") === etag)
      return new Response(null, { status: 304, headers });
    headers.set("Content-Length", String(found.size));
    if (req.method === "HEAD") return new Response(null, { status, headers });
    return new Response(await readFile(found.file), { status, headers });
  }

  return async function panelFetch(req, server) {
    const method = req.method.toUpperCase();
    // The second argument is Bun's server: the API upgrades WebSockets and reads the client's
    // address with it, so it is always handed on.
    if ((method !== "GET" && method !== "HEAD") || req.headers.get("upgrade"))
      return apiFetch(req, server);

    const { pathname } = new URL(req.url);
    if (isReservedPath(pathname, reserved)) return apiFetch(req, server);

    const found = await panelFile(root, pathname);
    if (found) return serve(req, found, pathname);

    const res = await apiFetch(req, server);
    if (!res || res.status !== 404 || method !== "GET" || !wantsHtml(req)) return res;

    // A page of the single-page app. Always 200 and never cached under this address: the
    // next build's index.html names other script files.
    const index = await panelFile(root, "/");
    if (!index) return res;
    // The API's 404 body is dropped; cancelling it frees the stream.
    res.body?.cancel().catch(() => {});
    return serve(req, index, "/index.html");
  };
}
