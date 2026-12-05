/**
 * The panel's CSP lets it open the API's realtime socket when the API is on another origin.
 *
 * `connect-src http://api` does not cover `ws://api`: with the panel and the API on two origins
 * (`VITE_API_URL`, as in development) the browser blocked `/api/realtime`, so the kon views that
 * listen on it (koe's inbox, kon-office's floor) fell back to polling. On one origin (the Docker
 * image) `'self'` covers the socket and nothing is added.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

async function connectSrc(apiUrl: string | undefined): Promise<string[]> {
  vi.resetModules();
  if (apiUrl === undefined) delete process.env.VITE_API_URL;
  else process.env.VITE_API_URL = apiUrl;
  // @ts-expect-error kit.config.js is plain JS without types; the cast below names what is read.
  const { default: config } = await import("../../packages/admin/kit.config.js");
  return (config as { csp: { directives: Record<string, string[]> } }).csp.directives[
    "connect-src"
  ];
}

const saved = process.env.VITE_API_URL;
afterEach(() => {
  if (saved === undefined) delete process.env.VITE_API_URL;
  else process.env.VITE_API_URL = saved;
});

describe("panel CSP: the API's socket", () => {
  it("allows wss:// next to an https:// API", async () => {
    expect(await connectSrc("https://api.example.com/")).toEqual(
      expect.arrayContaining(["self", "https://api.example.com", "wss://api.example.com"])
    );
  });

  it("allows ws:// next to an http:// API", async () => {
    expect(await connectSrc("http://localhost:3011")).toEqual(
      expect.arrayContaining(["http://localhost:3011", "ws://localhost:3011"])
    );
  });

  it("adds nothing on one origin", async () => {
    const src = await connectSrc(undefined);
    expect(src.filter((s) => /^wss?:/.test(s))).toEqual([]);
  });
});

describe("panel CSP: workers", () => {
  it("allows workers from the panel and from blobs, as the proxies' header does", async () => {
    vi.resetModules();
    // @ts-expect-error kit.config.js is plain JS without types; the cast below names what is read.
    const { default: config } = await import("../../packages/admin/kit.config.js");
    const directives = (config as { csp: { directives: Record<string, string[]> } }).csp.directives;
    expect(directives["worker-src"]).toEqual(["self", "blob:"]);
    // Scripts stay as they were: blob: is for workers only.
    expect(directives["script-src"]).not.toContain("blob:");
  });
});
