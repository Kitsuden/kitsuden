/**
 * A renamed kon: its former mount paths and its old id in the kons file
 * ============================================================================
 *
 * kon-chat became kon-assistant (2.0.0). Two pieces of the core keep an installation working:
 *
 *   - `mount.formerPaths` in kon.json: the router is also served at the old path, through the same chain,
 *     and every answer there says it is deprecated and where the route lives now;
 *   - `formerIds` in kon.json: a `kitsuden.kons.json` (or `KITSUDEN_KONS`) that still names `chat` loads
 *     the kon that declares `"formerIds": ["kon-chat"]`, unless the old kon is still in its folder. The
 *     core holds no list of renames: it names no kon.
 *
 * The database side (0101_kon_chat_renamed_to_assistant.sql) is not tested here.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";

import { listInstalledKons } from "../../apps/api/src/lib/installed-kons";
import { deprecatedMountHeaders, konFormerPaths } from "../../apps/api/src/lib/module-loader";

describe("mount.formerPaths", () => {
  it("keeps valid former paths and skips the kon's own path, duplicates, another kon's path and malformed ones", () => {
    const manifest = {
      mount: {
        formerPaths: [
          "/api/chat",
          "/api/chat/",
          "/api/assistant",
          "/api/crm",
          "api/x",
          "/api/../core",
          7,
        ],
      },
    };
    expect(
      konFormerPaths("kon-assistant", manifest, "/api/assistant", new Set(["/api/crm"]))
    ).toEqual(["/api/chat"]);
  });

  it("is empty without the field, and ignores a field that is not a list", () => {
    expect(konFormerPaths("kon-x", { mount: {} }, "/api/x")).toEqual([]);
    expect(konFormerPaths("kon-x", null, "/api/x")).toEqual([]);
    expect(konFormerPaths("kon-x", { mount: { formerPaths: "/api/y" } }, "/api/x")).toEqual([]);
  });

  function app() {
    const router = new Hono();
    router.get("/public/widget.js", (c) => c.text("widget"));
    router.post("/bots/:slug/chat", (c) => c.json({ slug: c.req.param("slug") }, 201));
    router.get("/moved", () => Response.redirect("https://example.com/elsewhere", 302));
    const host = new Hono();
    host.route("/api/assistant", router);
    host.use("/api/chat", deprecatedMountHeaders("/api/chat", "/api/assistant"));
    host.use("/api/chat/*", deprecatedMountHeaders("/api/chat", "/api/assistant"));
    host.route("/api/chat", router);
    return host;
  }

  it("answers at the former path as at the new one, with Deprecation and the successor's Link", async () => {
    const res = await app().request("/api/chat/public/widget.js");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("widget");
    expect(res.headers.get("Deprecation")).toBe("true");
    expect(res.headers.get("Link")).toBe(
      '</api/assistant/public/widget.js>; rel="successor-version"'
    );

    const posted = await app().request("/api/chat/bots/help/chat", { method: "POST" });
    expect(posted.status).toBe(201);
    expect(await posted.json()).toEqual({ slug: "help" });
    expect(posted.headers.get("Link")).toBe(
      '</api/assistant/bots/help/chat>; rel="successor-version"'
    );
  });

  it("leaves the current path's answers alone", async () => {
    const res = await app().request("/api/assistant/public/widget.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("Deprecation")).toBeNull();
    expect(res.headers.get("Link")).toBeNull();
  });

  it("marks an answer whose headers cannot change (a redirect) too", async () => {
    const res = await app().request("/api/chat/moved");
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("https://example.com/elsewhere");
    expect(res.headers.get("Deprecation")).toBe("true");
  });
});

describe("formerIds", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  });

  function root(
    kons: Record<string, unknown>,
    folders: Record<string, string>,
    formerIds: Record<string, unknown> = { "kon-assistant": ["kon-chat"] }
  ) {
    const dir = mkdtempSync(join(tmpdir(), "kitsuden-renamed-"));
    roots.push(dir);
    writeFileSync(join(dir, "kitsuden.kons.json"), JSON.stringify({ kons }));
    for (const [folder, id] of Object.entries(folders)) {
      mkdirSync(join(dir, "kons", folder), { recursive: true });
      writeFileSync(
        join(dir, "kons", folder, "kon.json"),
        JSON.stringify({
          id,
          name: id,
          version: "2.0.0",
          mount: { path: "/api/assistant" },
          ...(formerIds[id] ? { formerIds: formerIds[id] } : {}),
        })
      );
    }
    return dir;
  }

  it("does not take a kon for the old one unless it says so", () => {
    const dir = root(
      { chat: { path: "kons/kon-chat" } },
      { "kon-assistant": "kon-assistant" },
      { "kon-assistant": [] }
    );
    const kons = listInstalledKons({ root: dir, env: "", refresh: true });
    expect(kons.map((k) => k.id)).toEqual(["kon-chat"]);
    expect(kons[0]!.path).toBeNull();
  });

  it("accepts the old id with or without its prefix", () => {
    const dir = root(
      { chat: { path: "kons/kon-chat" } },
      { "kon-assistant": "kon-assistant" },
      { "kon-assistant": ["chat"] }
    );
    const kons = listInstalledKons({ root: dir, env: "", refresh: true });
    expect(kons.map((k) => k.id)).toEqual(["kon-assistant"]);
  });

  it("gives a former id two kons claim to neither, whichever folder is listed first", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const dir = root(
      { chat: {} },
      { "kon-assistant": "kon-assistant", "kon-squatter": "kon-squatter" },
      { "kon-assistant": ["kon-chat"], "kon-squatter": ["kon-chat"] }
    );
    const kons = listInstalledKons({ root: dir, env: "", refresh: true });
    expect(kons.map((k) => k.id)).toEqual(["kon-chat"]);
    expect(kons[0]!.path).toBeNull();
    expect(warn.mock.calls.flat().join(" ")).toMatch(/none of them takes its place/);
    warn.mockRestore();
  });

  it("finds the successor of an old id declared with no path, in kons/", () => {
    const dir = root({ chat: {} }, { "kon-assistant": "kon-assistant" });
    const kons = listInstalledKons({ root: dir, env: "", refresh: true });
    expect(kons.map((k) => k.id)).toEqual(["kon-assistant"]);
    expect(kons[0]!.path).toBe(join(dir, "kons", "kon-assistant"));
  });

  it("loads kon-assistant for a kons file that still names `chat` with the old folder", () => {
    const dir = root({ chat: { path: "kons/kon-chat" } }, { "kon-assistant": "kon-assistant" });
    const kons = listInstalledKons({ root: dir, env: "", refresh: true });
    expect(kons.map((k) => k.id)).toEqual(["kon-assistant"]);
    expect(kons[0]!.path).toBe(join(dir, "kons", "kon-assistant"));
    expect(kons[0]!.manifest?.id).toBe("kon-assistant");
  });

  it("renames KITSUDEN_KONS entries too, and never duplicates a kon declared under both names", () => {
    const dir = root(
      { "kon-assistant": { path: "kons/kon-assistant" } },
      { "kon-assistant": "kon-assistant" }
    );
    const kons = listInstalledKons({ root: dir, env: "chat=kons/kon-chat", refresh: true });
    expect(kons.map((k) => k.id)).toEqual(["kon-assistant"]);
  });

  it("keeps kon-chat while its folder still holds kon-chat (kons not updated yet)", () => {
    const dir = root({ chat: { path: "kons/kon-chat" } }, { "kon-chat": "kon-chat" });
    const kons = listInstalledKons({ root: dir, env: "", refresh: true });
    expect(kons.map((k) => k.id)).toEqual(["kon-chat"]);
    expect(kons[0]!.manifest?.id).toBe("kon-chat");
  });
});
