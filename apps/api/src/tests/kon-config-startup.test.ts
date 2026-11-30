/**
 * What the panel saves for a kon is what the kon is built with on the next start.
 *
 * kon-broadcast's games section is off by default (`enableGames`). With it saved as on in
 * `modules.settings.config` BEFORE the API starts, Broadcast must come up with games on and
 * the saved game profile, which its public `/sections` route reports. The grimoire must not
 * be what turns it on, or this would prove nothing.
 *
 * Run on its own (`bun test` of this file): it needs a fresh start of the app. The test
 * database keeps Broadcast off, so it is switched on too; the module row is put back as it was.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { eq } from "drizzle-orm";

import { db } from "../db";
import { modules } from "../db/schema";

import { isDatabaseAvailable } from "./setup";

const KON = "kon-broadcast";
const SAVED = { enableGames: true, gameProfile: "lol" };

let dbAvailable = false;
let appInstance: any = null;
let original: typeof modules.$inferSelect | null = null;
let inserted = false;

async function row() {
  const rows = await db.select().from(modules);
  return rows.find((r) => r.key === KON || r.key === "broadcast") ?? null;
}

describe("Kon settings at startup (DB)", () => {
  beforeAll(async () => {
    dbAvailable = await isDatabaseAvailable();
    if (!dbAvailable) return;
    original = await row();
    if (original) {
      await db
        .update(modules)
        // On, so it is mounted at all (the test database keeps it off).
        .set({ enabled: true, settings: { ...(original.settings ?? {}), config: SAVED } })
        .where(eq(modules.key, original.key));
    } else {
      inserted = true;
      await db.insert(modules).values({
        key: KON,
        name: "Broadcast",
        category: "optional",
        enabled: true,
        settings: { config: SAVED },
      });
    }
    // Only now does the API start and build its kons.
    appInstance = (await import("../index")).app;
  });

  afterAll(async () => {
    if (!dbAvailable) return;
    if (original) {
      await db
        .update(modules)
        .set({ enabled: original.enabled, settings: original.settings })
        .where(eq(modules.key, original.key));
    } else if (inserted) {
      await db.delete(modules).where(eq(modules.key, KON));
    }
  });

  it("the grimoire does not turn games on by itself", async () => {
    if (!dbAvailable) return;
    const { getActiveGrimoire, getGrimoireKonConfig, resolveWorkspaceRoot } =
      await import("../lib/module-loader");
    const grimoire = await getActiveGrimoire();
    const config = grimoire
      ? await getGrimoireKonConfig(grimoire, await resolveWorkspaceRoot())
      : {};
    expect(config[KON]?.enableGames).not.toBe(true);
  });

  it("the kon was built with the saved values", async () => {
    if (!dbAvailable) return;
    const { getRunningKonConfig } = await import("../lib/module-loader");
    expect(getRunningKonConfig()[KON]).toMatchObject(SAVED);

    const res = await appInstance.request(
      new Request("http://localhost:3000/api/broadcast/sections")
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { id: string; enabled: boolean }[];
      profile: string | null;
    };
    const games = body.data.find((s) => s.id === "games");
    expect(games?.enabled).toBe(true);
    expect(body.profile).toBe("lol");
  });
});
