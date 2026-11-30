/**
 * A kon's settings (/api/admin/kon-config/:kon) on real PostgreSQL.
 *
 * The panel's form reads the kon's `konConfigSchema` as fields, saves what an
 * administrator sets in `modules.settings.config` (keeping the module's other settings),
 * refuses unknown keys and wrong types, and the next start builds each kon with the
 * grimoire's settings and the saved ones over them (`startupKonConfig`).
 *
 * The kon is a fixture (tests/fixtures/kon-config-fixture: a kon.json and no code), declared
 * through KITSUDEN_KONS AFTER the app has started, so nothing tries to load it and the test
 * does not depend on which kons a clone has installed. Its module row is removed afterwards.
 */

import { join } from "node:path";

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { eq, inArray } from "drizzle-orm";

import { db } from "../db";
import { modules } from "../db/schema";
import { forgetInstalledKons } from "../lib/installed-kons";
import { panelKonConfig, startupKonConfig } from "../lib/module-loader";

import { isDatabaseAvailable, generateTestId, enterAs } from "./setup";

const KON = "kon-config-fixture";
const FIXTURE = join(import.meta.dir, "fixtures", KON);

let dbAvailable = false;
let appInstance: any = null;
let admin = "";
let editor = "";
let previousKons: string | undefined;
const extraKeys: string[] = [];

function req(path: string, cookie: string, opts: RequestInit = {}): Request {
  const headers = new Headers(opts.headers);
  if (cookie) headers.set("Cookie", cookie);
  headers.set("Content-Type", "application/json");
  return new Request(`http://localhost:3000/api/admin/kon-config${path}`, { ...opts, headers });
}

async function call(path: string, cookie = admin, opts: RequestInit = {}) {
  const res = await appInstance.request(req(path, cookie, opts));
  const text = await res.text();
  let body: any = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status as number, body };
}

const put = (values: Record<string, unknown>, cookie = admin) =>
  call(`/${KON}`, cookie, { method: "PUT", body: JSON.stringify({ values }) });

async function row() {
  const [r] = await db.select().from(modules).where(eq(modules.key, KON));
  return r ?? null;
}

describe("Kon settings HTTP (DB)", () => {
  beforeAll(async () => {
    dbAvailable = await isDatabaseAvailable();
    if (!dbAvailable) return;
    appInstance = (await import("../index")).app;
    // Only now: the app has already loaded its kons, so the fixture is never loaded.
    previousKons = process.env.KITSUDEN_KONS;
    process.env.KITSUDEN_KONS = [previousKons, `${KON}=${FIXTURE}`].filter(Boolean).join(",");
    forgetInstalledKons();
    ({ cookie: admin } = await enterAs(appInstance, {
      email: `kon-config-${generateTestId()}@example.com`,
      password: "TestPassword123!",
      name: "Kon Config Admin",
      role: "admin",
    }));
    ({ cookie: editor } = await enterAs(appInstance, {
      email: `kon-config-ed-${generateTestId()}@example.com`,
      password: "TestPassword123!",
      name: "Kon Config Editor",
      role: "editor",
    }));
    // Starting the app (when no other file has) takes longer than bun's 5 s for a hook.
  }, 60_000);

  afterAll(async () => {
    if (previousKons === undefined) delete process.env.KITSUDEN_KONS;
    else process.env.KITSUDEN_KONS = previousKons;
    forgetInstalledKons();
    if (!dbAvailable) return;
    await db.delete(modules).where(inArray(modules.key, [KON, ...extraKeys]));
  });

  it("only an administrator reads or writes a kon's settings", async () => {
    if (!dbAvailable) return;
    expect((await call(`/${KON}`, "")).status).toBe(401);
    expect((await call(`/${KON}`, editor)).status).toBe(403);
    expect((await put({ enableGames: true }, editor)).status).toBe(403);
  });

  it("GET gives the schema as fields (short and typed forms), and an unknown kon is a 404", async () => {
    if (!dbAvailable) return;
    const r = await call(`/${KON}`);
    expect(r.status).toBe(200);
    const byKey = Object.fromEntries(r.body.fields.map((f: any) => [f.key, f]));
    // A sentence whose key reads as a yes/no.
    expect(byKey.enableGames).toMatchObject({
      type: "boolean",
      label: "Enable games",
      default: false,
    });
    expect(byKey.gameProfile).toMatchObject({
      type: "string",
      label: "Game profile",
      default: "1v1",
    });
    expect(byKey.mode).toMatchObject({ type: "enum", options: ["fast", "safe"], default: "safe" });
    expect(r.body.saved).toEqual({});
    expect((await call("/kon-does-not-exist")).status).toBe(404);
  });

  it("PUT saves the values in modules.settings.config, keeping the module's other settings", async () => {
    if (!dbAvailable) return;
    // A module row that keeps something else in its settings, which a save must not drop.
    await db.insert(modules).values({
      key: KON,
      name: "Config fixture",
      category: "optional",
      enabled: false,
      settings: { keepMe: "yes" },
    });

    const r = await put({ enableGames: true, gameProfile: "lol", mode: "fast" });
    expect(r.status).toBe(200);
    expect(r.body.saved).toEqual({ enableGames: true, gameProfile: "lol", mode: "fast" });
    expect(r.body.effective).toMatchObject({ enableGames: true, gameProfile: "lol" });
    // This process was built without them: they wait for a restart.
    expect(r.body.pendingRestart).toBe(true);

    const stored = await row();
    expect((stored!.settings as any).config).toEqual({
      enableGames: true,
      gameProfile: "lol",
      mode: "fast",
    });
    expect((stored!.settings as any).keepMe).toBe("yes");
    // Saving settings never switches the kon on.
    expect(stored!.enabled).toBe(false);

    // What the next start builds the kon with.
    expect((await panelKonConfig())[KON]).toEqual({
      enableGames: true,
      gameProfile: "lol",
      mode: "fast",
    });
    expect((await startupKonConfig(null))[KON]).toEqual({
      enableGames: true,
      gameProfile: "lol",
      mode: "fast",
    });
  });

  it("refuses an unknown key, a wrong type or a value off the list, and changes nothing", async () => {
    if (!dbAvailable) return;
    const before = (await row())!.settings;
    const r = await put({ enableGamse: true, enableGames: "yes", mode: "slow" });
    expect(r.status).toBe(422);
    expect(Object.keys(r.body.errors).sort()).toEqual(["enableGames", "enableGamse", "mode"]);
    expect((await row())!.settings).toEqual(before);
  });

  it("an empty save clears what the panel set", async () => {
    if (!dbAvailable) return;
    const r = await put({});
    expect(r.status).toBe(200);
    expect(r.body.saved).toEqual({});
    expect((await row())!.settings as any).toMatchObject({ config: {}, keepMe: "yes" });
    expect((await panelKonConfig())[KON]).toBeUndefined();
  });

  it("the next start reads a row with the legacy key, without the prefix, as its kon", async () => {
    if (!dbAvailable) return;
    const key = `zztest${generateTestId()
      .replace(/[^a-z0-9]/gi, "")
      .slice(0, 10)}`.toLowerCase();
    extraKeys.push(key);
    await db.insert(modules).values({
      key,
      name: "Legacy",
      category: "optional",
      enabled: false,
      settings: { config: { mode: "safe" } },
    });
    expect((await panelKonConfig())[`kon-${key}`]).toEqual({ mode: "safe" });
  });
});
