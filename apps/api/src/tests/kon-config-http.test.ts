/**
 * A kon's settings (/api/admin/kon-config/:kon) on real PostgreSQL.
 *
 * The panel's form reads the kon's `konConfigSchema` as fields, saves what an
 * administrator sets in `modules.settings.config` (keeping the module's other settings),
 * refuses unknown keys and wrong types, and the next start reads the saved values
 * (`panelKonConfig`, layered over the grimoire's in loadKons). The kon used is
 * kon-broadcast, whose schema says what each setting does.
 *
 * The test database is shared: the module row is put back as it was.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { eq, inArray } from "drizzle-orm";

import { db } from "../db";
import { modules } from "../db/schema";
import { panelKonConfig } from "../lib/module-loader";

import { isDatabaseAvailable, generateTestId, enterAs } from "./setup";

const KON = "kon-broadcast";

let dbAvailable = false;
let appInstance: any = null;
let admin = "";
let editor = "";
/** The kon's module row before the tests (null: there was none). */
let original: typeof modules.$inferSelect | null = null;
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
  const rows = await db.select().from(modules);
  return rows.find((r) => r.key === KON || r.key === "broadcast") ?? null;
}

describe("Kon settings HTTP (DB)", () => {
  beforeAll(async () => {
    dbAvailable = await isDatabaseAvailable();
    if (!dbAvailable) return;
    appInstance = (await import("../index")).app;
    original = await row();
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
  });

  afterAll(async () => {
    if (!dbAvailable) return;
    if (original) {
      await db
        .update(modules)
        .set({ settings: original.settings })
        .where(eq(modules.key, original.key));
    } else {
      await db.delete(modules).where(eq(modules.key, KON));
    }
    if (extraKeys.length) await db.delete(modules).where(inArray(modules.key, extraKeys));
  });

  it("only an administrator reads or writes a kon's settings", async () => {
    if (!dbAvailable) return;
    expect((await call(`/${KON}`, "")).status).toBe(401);
    expect((await call(`/${KON}`, editor)).status).toBe(403);
    expect((await put({ enableGames: true }, editor)).status).toBe(403);
  });

  it("GET gives the schema as fields, and an unknown kon is a 404", async () => {
    if (!dbAvailable) return;
    const r = await call(`/${KON}`);
    expect(r.status).toBe(200);
    const byKey = Object.fromEntries(r.body.fields.map((f: any) => [f.key, f]));
    expect(byKey.enableGames).toMatchObject({ type: "boolean" });
    expect(byKey.gameProfile).toMatchObject({ type: "string" });
    expect(r.body).toHaveProperty("grimoire");
    expect(r.body).toHaveProperty("running");
    expect((await call("/kon-does-not-exist")).status).toBe(404);
  });

  it("PUT saves the values in modules.settings.config, keeping the module's other settings", async () => {
    if (!dbAvailable) return;
    // Something else the module keeps in its settings, which a save must not drop.
    const before = await row();
    if (before) {
      await db
        .update(modules)
        .set({ settings: { ...(before.settings ?? {}), keepMe: "yes" } })
        .where(eq(modules.key, before.key));
    }

    const r = await put({ enableGames: true, gameProfile: "lol" });
    expect(r.status).toBe(200);
    expect(r.body.saved).toEqual({ enableGames: true, gameProfile: "lol" });
    expect(r.body.effective).toMatchObject({ enableGames: true, gameProfile: "lol" });
    // This process was built with other values: the change waits for a restart.
    expect(r.body.pendingRestart).toBe(true);

    const stored = await row();
    expect(stored).not.toBeNull();
    expect((stored!.settings as any).config).toEqual({ enableGames: true, gameProfile: "lol" });
    if (before) expect((stored!.settings as any).keepMe).toBe("yes");

    // What the next start reads.
    const next = await panelKonConfig();
    expect(next[KON]).toEqual({ enableGames: true, gameProfile: "lol" });
  });

  it("refuses an unknown key or a wrong type, and changes nothing", async () => {
    if (!dbAvailable) return;
    const before = (await row())!.settings;
    const r = await put({ enableGamse: true, enableGames: "yes" });
    expect(r.status).toBe(422);
    expect(Object.keys(r.body.errors).sort()).toEqual(["enableGames", "enableGamse"]);
    expect((await row())!.settings).toEqual(before);
  });

  it("an empty save clears what the panel set", async () => {
    if (!dbAvailable) return;
    const r = await put({});
    expect(r.status).toBe(200);
    expect(r.body.saved).toEqual({});
    expect((await row())!.settings as any).toMatchObject({ config: {} });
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
