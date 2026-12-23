/**
 * Content releases (lib/releases.ts, migration 0103) on a real Postgres (PGlite).
 *
 *   - an item is checked by its kind when it is added: unknown kind, unknown action, a ref that
 *     does not exist and the same row twice are refused;
 *   - publishing applies every item in ONE transaction: one that throws leaves nothing of the
 *     others, the release `failed` with the item, and it can be published again once fixed;
 *   - a kind that is not loaded fails the release before anything is applied;
 *   - after commit: each kind's `afterPublish`, and `release:published`;
 *   - reverting puts every row back from its snapshot, newest first;
 *   - only due scheduled releases are published by the tick;
 *   - kinds are named from the kon's id, never from the definition.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const pg = new PGlite();
const testDb = drizzle(pg);

vi.mock("../../apps/api/src/db", () => ({ db: testDb, isPgMem: false }));

const releases = await import("../../apps/api/src/lib/releases");
const kinds = await import("../../apps/api/src/lib/release-kinds");
const { events } = await import("../../apps/api/src/lib/events");

const MIGRATION = readFileSync(
  resolve(__dirname, "../../apps/api/src/db/migrations/0103_content_releases.sql"),
  "utf8"
);

/** A kon's table: games and their current patch. */
async function patchOf(slug: string): Promise<string | null> {
  const r = await pg.query<{ patch: string | null }>(`SELECT patch FROM t_games WHERE slug = $1`, [
    slug,
  ]);
  return r.rows[0]?.patch ?? null;
}

const after: string[] = [];
let failOn: string | null = null;

function registerGames(konId = "kon-games") {
  kinds.registerReleaseKind(konId, {
    kind: "patch",
    label: "Game patch",
    actions: ["set-patch"],
    describe: async ({ ref }) => {
      const r = await pg.query(`SELECT slug FROM t_games WHERE slug = $1`, [ref]);
      return r.rows.length ? { title: `Patch of ${ref}` } : null;
    },
    apply: async (item, { tx }) => {
      if (failOn === item.ref) throw new Error(`cannot patch ${item.ref}`);
      const t = tx as typeof testDb;
      const before = await t.execute(sql`SELECT patch FROM t_games WHERE slug = ${item.ref}`);
      await t.execute(
        sql`UPDATE t_games SET patch = ${String(item.payload.version)} WHERE slug = ${item.ref}`
      );
      return { patch: (before.rows[0] as { patch: string | null } | undefined)?.patch ?? null };
    },
    revert: async (item, snapshot, { tx }) => {
      const s = snapshot as { patch: string | null };
      await (tx as typeof testDb).execute(
        sql`UPDATE t_games SET patch = ${s.patch} WHERE slug = ${item.ref}`
      );
    },
    afterPublish: (item) => {
      after.push(`published ${item.ref}`);
    },
    afterRevert: (item) => {
      after.push(`reverted ${item.ref}`);
    },
  });
}

beforeAll(async () => {
  await pg.exec(MIGRATION);
  await pg.exec(`CREATE TABLE t_games (slug text PRIMARY KEY, patch text)`);
});

afterAll(async () => {
  await pg.close();
});

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await pg.exec(`DELETE FROM content_releases; DELETE FROM t_games;`);
  await pg.exec(`INSERT INTO t_games VALUES ('genshin', '5.2'), ('starrail', '3.0')`);
  kinds.unregisterReleaseKinds("kon-games");
  registerGames();
  after.length = 0;
  failOn = null;
});

async function releaseWith(...refs: Array<[string, string]>) {
  const r = await releases.createRelease(
    { name: "Patch day", game: "genshin", patch: "5.3" },
    "u1"
  );
  for (const [ref, version] of refs) {
    await releases.addItem(r.id, {
      kind: "games:patch",
      ref,
      action: "set-patch",
      payload: { version },
    });
  }
  return r;
}

describe("kinds", () => {
  it("are named from the kon's id and refuse a malformed definition", () => {
    expect(kinds.releaseKind("games:patch")?.konId).toBe("kon-games");
    expect(() => kinds.registerReleaseKind("kon-x", { kind: "Bad Name" } as never)).toThrow(
      /not a valid name/
    );
    expect(() =>
      kinds.registerReleaseKind("kon-x", {
        kind: "ok",
        label: "x",
        actions: [],
        describe: async () => null,
        apply: async () => null,
        revert: async () => undefined,
      })
    ).toThrow(/no actions/);
  });
});

describe("staging", () => {
  it("refuses an unknown kind, an unknown action, a missing row and the same row twice", async () => {
    const r = await releaseWith(["genshin", "5.3"]);
    const add = (input: Record<string, unknown>) => releases.addItem(r.id, input as never);
    await expect(add({ kind: "nope:x", ref: "a", action: "set-patch" })).rejects.toMatchObject({
      status: 422,
    });
    await expect(
      add({ kind: "games:patch", ref: "genshin", action: "delete" })
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      add({ kind: "games:patch", ref: "zelda", action: "set-patch" })
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      add({ kind: "games:patch", ref: "genshin", action: "set-patch" })
    ).rejects.toMatchObject({ status: 409 });
    expect(await releases.itemsOf(r.id)).toHaveLength(1);
  });
});

describe("publishing", () => {
  it("applies every item, stores the snapshots and runs the after-commit hooks", async () => {
    const heard: unknown[] = [];
    const onPublished = (d: unknown) => heard.push(d);
    events.on("release:published", onPublished);
    const r = await releaseWith(["genshin", "5.3"], ["starrail", "3.1"]);

    const outcome = await releases.publishRelease(r.id, "u1");

    expect(outcome.ok).toBe(true);
    expect(outcome.release.status).toBe("published");
    expect(outcome.release.publishedBy).toBe("u1");
    expect(await patchOf("genshin")).toBe("5.3");
    expect(await patchOf("starrail")).toBe("3.1");
    const items = await releases.itemsOf(r.id);
    expect(items.map((i) => i.snapshot)).toEqual([{ patch: "5.2" }, { patch: "3.0" }]);
    expect(after).toEqual(["published genshin", "published starrail"]);
    expect(heard).toContainEqual(
      expect.objectContaining({ id: r.id, game: "genshin", patch: "5.3" })
    );
    events.off?.("release:published", onPublished);
  });

  it("one item that throws leaves nothing of the others, and it can be published again", async () => {
    const r = await releaseWith(["genshin", "5.3"], ["starrail", "3.1"]);
    failOn = "starrail";

    const failed = await releases.publishRelease(r.id, "u1");

    expect(failed.ok).toBe(false);
    expect(failed.release.status).toBe("failed");
    expect(failed.release.error).toContain("cannot patch starrail");
    const items = await releases.itemsOf(r.id);
    expect(failed.ok === false && failed.failedItemId).toBe(items[1]!.id);
    expect(await patchOf("genshin")).toBe("5.2"); // rolled back
    expect(items.every((i) => i.appliedAt === null)).toBe(true);
    expect(after).toEqual([]);

    failOn = null;
    const again = await releases.publishRelease(r.id, "u1");
    expect(again.ok).toBe(true);
    expect(await patchOf("starrail")).toBe("3.1");
  });

  it("a kind that is not loaded fails the release before anything is applied", async () => {
    const r = await releaseWith(["genshin", "5.3"]);
    kinds.unregisterReleaseKinds("kon-games");
    const outcome = await releases.publishRelease(r.id, "u1");
    expect(outcome.ok).toBe(false);
    expect(outcome.ok === false && outcome.error).toMatch(/No loaded kon takes "games:patch"/);
    expect(await patchOf("genshin")).toBe("5.2");
  });

  it("an empty release does not publish, and a published one takes no more changes", async () => {
    const empty = await releases.createRelease({ name: "Empty" }, "u1");
    expect((await releases.publishRelease(empty.id, "u1")).ok).toBe(false);

    const r = await releaseWith(["genshin", "5.3"]);
    await releases.publishRelease(r.id, "u1");
    await expect(
      releases.addItem(r.id, {
        kind: "games:patch",
        ref: "starrail",
        action: "set-patch",
        payload: { version: "9" },
      })
    ).rejects.toMatchObject({ status: 409 });
    await expect(releases.publishRelease(r.id, "u1")).rejects.toMatchObject({ status: 409 });
  });
});

describe("listing", () => {
  it("pages with offset and never repeats or skips a release", async () => {
    const made = [];
    for (const name of ["A", "B", "C"]) made.push(await releases.createRelease({ name }, "u1"));

    const first = await releases.listReleases({ limit: 2 });
    const second = await releases.listReleases({ limit: 2, offset: 2 });

    expect(first).toHaveLength(2);
    expect(second).toHaveLength(1);
    const ids = [...first, ...second].map((r) => r.id);
    expect(new Set(ids)).toEqual(new Set(made.map((r) => r.id)));
  });
});

describe("reverting", () => {
  it("puts every row back from its snapshot, newest first, once", async () => {
    const r = await releaseWith(["genshin", "5.3"], ["starrail", "3.1"]);
    await releases.publishRelease(r.id, "u1");
    after.length = 0;

    const outcome = await releases.revertRelease(r.id);

    expect(outcome.ok).toBe(true);
    expect(outcome.release.status).toBe("reverted");
    expect(await patchOf("genshin")).toBe("5.2");
    expect(await patchOf("starrail")).toBe("3.0");
    expect(after).toEqual(["reverted starrail", "reverted genshin"]);
    await expect(releases.revertRelease(r.id)).rejects.toMatchObject({ status: 409 });
  });
});

describe("the scheduler", () => {
  it("publishes only the scheduled releases that are due", async () => {
    const due = await releaseWith(["genshin", "5.3"]);
    await releases.updateRelease(due.id, { scheduledAt: new Date(Date.now() + 60_000) });
    const later = await releases.createRelease({ name: "Later" }, "u1");
    await releases.addItem(later.id, {
      kind: "games:patch",
      ref: "starrail",
      action: "set-patch",
      payload: { version: "3.1" },
    });
    await releases.updateRelease(later.id, { scheduledAt: new Date(Date.now() + 3_600_000) });

    await releases.publishDueReleases(new Date(Date.now() + 120_000));

    expect((await releases.releaseById(due.id))?.status).toBe("published");
    expect((await releases.releaseById(due.id))?.publishedBy).toBeNull();
    expect((await releases.releaseById(later.id))?.status).toBe("scheduled");
    expect(await patchOf("starrail")).toBe("3.0");
  });
});
