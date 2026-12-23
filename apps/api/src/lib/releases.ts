/**
 * Content releases: the engine
 * ============================================================================
 *
 * A release groups changes of several kons (a game's new patch, its patch notes, the tier list
 * and the guide pages that go with it) and ships them together. The core knows nothing of
 * posts or patches: each kon registers the kinds of change it accepts (lib/release-kinds.ts,
 * `ctx.releases.kind`) and the core only orders them.
 *
 *   · STAGE. Items are added while the release is a draft, scheduled or failed. Each one is
 *     checked by its kind (`describe`): a `ref` that does not exist is refused at once, not at
 *     publish time.
 *   · PUBLISH. At `scheduled_at` (the minute tick below, one replica per tick) or on demand, in
 *     ONE transaction: every item's `apply`, in order, through the same `tx`, and the release
 *     marked published. One item that throws rolls the whole release back and leaves it
 *     `failed`, with the error and the item, so it can be fixed and published again. A kind
 *     that is not loaded (its kon was disabled) fails the release before anything is applied.
 *   · AFTER COMMIT. Each kind's `afterPublish` (cache purge, events, emails) and the
 *     `release:published` event. A failure there is logged; the data is already published.
 *   · REVERT. The same in reverse: every `revert` with the snapshot its `apply` returned,
 *     newest first, in one transaction. What left the database (an email, a webhook) cannot
 *     be recalled.
 *
 * Every write goes through the global connection (`db`, empty RLS context = the system), after
 * the route's own permission check (routes/releases.ts), as the approval inbox does.
 */
import type { KonReleaseItem } from "@kitsuden/shared";
import { and, asc, desc, eq, inArray, lte, sql } from "drizzle-orm";

import { db } from "../db";
import { contentReleaseItems, contentReleases, type ContentReleaseStatus } from "../db/schema-core";

import { events } from "./events";
import { logger } from "./logger";
import { releaseKind } from "./release-kinds";
import { claimTick, tickOf } from "./schedule-claim";

export type Release = typeof contentReleases.$inferSelect;
export type ReleaseItem = typeof contentReleaseItems.$inferSelect;

/** At most this many items in one release: one transaction must stay short. */
export const MAX_RELEASE_ITEMS = 200;

/** The states in which a release still takes changes (and can be published). */
export const EDITABLE: ContentReleaseStatus[] = ["draft", "scheduled", "failed"];

/** An answer the route turns into `{ error }` with this status. */
export class ReleaseProblem extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 422,
    message: string
  ) {
    super(message);
  }
}

const errorText = (err: unknown) =>
  (err instanceof Error ? err.message : String(err)).slice(0, 500);

function itemFor(row: ReleaseItem): KonReleaseItem {
  return {
    id: row.id,
    releaseId: row.releaseId,
    ref: row.ref,
    action: row.action,
    payload: (row.payload ?? {}) as Record<string, unknown>,
  };
}

export async function releaseById(id: string): Promise<Release | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [row] = await db.select().from(contentReleases).where(eq(contentReleases.id, id)).limit(1);
  return row ?? null;
}

export async function itemsOf(releaseId: string): Promise<ReleaseItem[]> {
  return db
    .select()
    .from(contentReleaseItems)
    .where(eq(contentReleaseItems.releaseId, releaseId))
    .orderBy(asc(contentReleaseItems.position), asc(contentReleaseItems.createdAt));
}

export async function listReleases(filter: {
  status?: ContentReleaseStatus;
  game?: string;
  site?: string;
  limit?: number;
  offset?: number;
}): Promise<Release[]> {
  const where = [
    filter.status ? eq(contentReleases.status, filter.status) : undefined,
    filter.game ? eq(contentReleases.game, filter.game) : undefined,
    filter.site ? eq(contentReleases.site, filter.site) : undefined,
  ].filter(Boolean);
  return (
    db
      .select()
      .from(contentReleases)
      .where(where.length ? and(...where) : undefined)
      // The id breaks ties, so two pages never share or skip a row.
      .orderBy(desc(contentReleases.createdAt), desc(contentReleases.id))
      .limit(Math.min(Math.max(filter.limit ?? 50, 1), 201))
      .offset(Math.max(filter.offset ?? 0, 0))
  );
}

/** A release that still takes changes, or a ReleaseProblem. */
async function editable(id: string): Promise<Release> {
  const release = await releaseById(id);
  if (!release) throw new ReleaseProblem(404, "Release not found");
  if (!EDITABLE.includes(release.status)) {
    throw new ReleaseProblem(409, `The release is ${release.status}: it no longer takes changes`);
  }
  return release;
}

export interface ReleaseFields {
  name?: string;
  description?: string | null;
  site?: string | null;
  game?: string | null;
  patch?: string | null;
  /** `null` takes it off the schedule (back to draft). */
  scheduledAt?: Date | null;
}

export async function createRelease(
  fields: ReleaseFields & { name: string },
  userId: string | null
) {
  const [row] = await db
    .insert(contentReleases)
    .values({
      name: fields.name,
      description: fields.description ?? null,
      site: fields.site ?? null,
      game: fields.game ?? null,
      patch: fields.patch ?? null,
      scheduledAt: fields.scheduledAt ?? null,
      status: fields.scheduledAt ? "scheduled" : "draft",
      createdBy: userId,
    })
    .returning();
  return row!;
}

export async function updateRelease(id: string, fields: ReleaseFields): Promise<Release> {
  const release = await editable(id);
  const scheduledAt = fields.scheduledAt === undefined ? release.scheduledAt : fields.scheduledAt;
  const [row] = await db
    .update(contentReleases)
    .set({
      ...(fields.name !== undefined ? { name: fields.name } : {}),
      ...(fields.description !== undefined ? { description: fields.description } : {}),
      ...(fields.site !== undefined ? { site: fields.site } : {}),
      ...(fields.game !== undefined ? { game: fields.game } : {}),
      ...(fields.patch !== undefined ? { patch: fields.patch } : {}),
      scheduledAt,
      // A failed release stays failed until it is published again or rescheduled.
      status:
        fields.scheduledAt === undefined ? release.status : scheduledAt ? "scheduled" : "draft",
      updatedAt: new Date(),
    })
    .where(and(eq(contentReleases.id, id), inArray(contentReleases.status, EDITABLE)))
    .returning();
  if (!row) throw new ReleaseProblem(409, "The release changed state meanwhile");
  return row;
}

export async function deleteRelease(id: string): Promise<void> {
  await editable(id);
  await db
    .delete(contentReleases)
    .where(and(eq(contentReleases.id, id), inArray(contentReleases.status, EDITABLE)));
}

export async function addItem(
  releaseId: string,
  input: { kind: string; ref: string; action: string; payload?: Record<string, unknown> }
): Promise<ReleaseItem> {
  await editable(releaseId);
  const kind = releaseKind(input.kind);
  if (!kind) throw new ReleaseProblem(422, `No loaded kon takes "${input.kind}" in a release`);
  if (!kind.actions.includes(input.action)) {
    throw new ReleaseProblem(
      422,
      `"${input.kind}" does not take "${input.action}": ${kind.actions.join(", ")}`
    );
  }
  const payload = input.payload ?? {};
  const described = await kind.describe({ ref: input.ref, action: input.action, payload });
  if (!described) throw new ReleaseProblem(404, `${input.kind} "${input.ref}" not found`);

  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(contentReleaseItems)
    .where(eq(contentReleaseItems.releaseId, releaseId));
  if (count >= MAX_RELEASE_ITEMS) {
    throw new ReleaseProblem(409, `A release holds at most ${MAX_RELEASE_ITEMS} changes`);
  }
  const [row] = await db
    .insert(contentReleaseItems)
    .values({
      releaseId,
      kind: input.kind,
      ref: input.ref,
      action: input.action,
      payload,
      title: described.title.slice(0, 300),
      position: count,
    })
    .onConflictDoNothing()
    .returning();
  if (!row)
    throw new ReleaseProblem(409, `${input.kind} "${input.ref}" is already in this release`);
  return row;
}

export async function removeItem(releaseId: string, itemId: string): Promise<boolean> {
  await editable(releaseId);
  const deleted = await db
    .delete(contentReleaseItems)
    .where(and(eq(contentReleaseItems.id, itemId), eq(contentReleaseItems.releaseId, releaseId)))
    .returning({ id: contentReleaseItems.id });
  return deleted.length > 0;
}

/** Moves a release from one state to another only if it is still in one of `from`. */
async function claim(
  id: string,
  from: ContentReleaseStatus[],
  to: ContentReleaseStatus
): Promise<Release | null> {
  const [row] = await db
    .update(contentReleases)
    .set({ status: to, updatedAt: new Date() })
    .where(and(eq(contentReleases.id, id), inArray(contentReleases.status, from)))
    .returning();
  return row ?? null;
}

/** Runs the after-commit hooks of each item; a failure is logged, never thrown. */
async function afterCommit(items: ReleaseItem[], hook: "afterPublish" | "afterRevert") {
  for (const row of items) {
    const kind = releaseKind(row.kind);
    const fn = kind?.[hook];
    if (!fn) continue;
    try {
      await fn.call(kind, itemFor(row));
    } catch (err) {
      logger.warn(
        { err: errorText(err), item: row.id, kind: row.kind },
        `[releases] ${hook} failed`
      );
    }
  }
}

export type PublishOutcome =
  | { ok: true; release: Release }
  | { ok: false; release: Release; error: string; failedItemId: string | null };

/**
 * Publishes a release now: every item in one transaction. `userId` is who published it
 * (`null`: the scheduler).
 */
export async function publishRelease(id: string, userId: string | null): Promise<PublishOutcome> {
  const release = await releaseById(id);
  if (!release) throw new ReleaseProblem(404, "Release not found");
  const claimed = await claim(id, EDITABLE, "publishing");
  if (!claimed) {
    throw new ReleaseProblem(409, `The release is ${release.status}: it cannot be published`);
  }
  const items = await itemsOf(id);
  let failedItemId: string | null = null;
  try {
    if (items.length === 0) throw new Error("The release has no changes");
    // Every kind must be loaded before anything is applied.
    for (const row of items) {
      if (!releaseKind(row.kind)) {
        failedItemId = row.id;
        throw new Error(`No loaded kon takes "${row.kind}" (was it disabled?)`);
      }
    }
    const published = await db.transaction(async (tx) => {
      for (const row of items) {
        failedItemId = row.id;
        const kind = releaseKind(row.kind)!;
        const snapshot = await kind.apply(itemFor(row), { tx });
        await tx
          .update(contentReleaseItems)
          .set({ snapshot: (snapshot ?? null) as never, appliedAt: new Date() })
          .where(eq(contentReleaseItems.id, row.id));
      }
      failedItemId = null;
      const [row] = await tx
        .update(contentReleases)
        .set({
          status: "published",
          publishedAt: new Date(),
          publishedBy: userId,
          error: null,
          failedItemId: null,
          updatedAt: new Date(),
        })
        .where(eq(contentReleases.id, id))
        .returning();
      return row!;
    });
    await afterCommit(items, "afterPublish");
    events.emit("release:published", {
      id,
      name: published.name,
      site: published.site,
      game: published.game,
      patch: published.patch,
      items: items.map((i) => ({ kind: i.kind, ref: i.ref, action: i.action })),
    });
    return { ok: true, release: published };
  } catch (err) {
    const error = errorText(err);
    const [failed] = await db
      .update(contentReleases)
      .set({ status: "failed", error, failedItemId, updatedAt: new Date() })
      .where(eq(contentReleases.id, id))
      .returning();
    logger.warn({ release: id, item: failedItemId, err: error }, "[releases] publish failed");
    return { ok: false, release: failed ?? claimed, error, failedItemId };
  }
}

/** Undoes a published release, newest change first, in one transaction. */
export async function revertRelease(id: string): Promise<PublishOutcome> {
  const release = await releaseById(id);
  if (!release) throw new ReleaseProblem(404, "Release not found");
  const claimed = await claim(id, ["published"], "reverting");
  if (!claimed) {
    throw new ReleaseProblem(409, `The release is ${release.status}: only a published one reverts`);
  }
  const items = (await itemsOf(id)).filter((i) => i.appliedAt).reverse();
  let failedItemId: string | null = null;
  try {
    for (const row of items) {
      if (!releaseKind(row.kind)) {
        failedItemId = row.id;
        throw new Error(`No loaded kon takes "${row.kind}" (was it disabled?)`);
      }
    }
    const reverted = await db.transaction(async (tx) => {
      for (const row of items) {
        failedItemId = row.id;
        await releaseKind(row.kind)!.revert(itemFor(row), row.snapshot, { tx });
      }
      failedItemId = null;
      const [row] = await tx
        .update(contentReleases)
        .set({ status: "reverted", revertedAt: new Date(), error: null, updatedAt: new Date() })
        .where(eq(contentReleases.id, id))
        .returning();
      return row!;
    });
    await afterCommit(items, "afterRevert");
    events.emit("release:reverted", {
      id,
      name: reverted.name,
      game: reverted.game,
      patch: reverted.patch,
    });
    return { ok: true, release: reverted };
  } catch (err) {
    const error = errorText(err);
    // Nothing was reverted: it is still published, with the reason.
    const [back] = await db
      .update(contentReleases)
      .set({ status: "published", error, failedItemId, updatedAt: new Date() })
      .where(eq(contentReleases.id, id))
      .returning();
    logger.warn({ release: id, item: failedItemId, err: error }, "[releases] revert failed");
    return { ok: false, release: back ?? claimed, error, failedItemId };
  }
}

/** Publishes every scheduled release that is due. Returns how many it tried. */
export async function publishDueReleases(now = new Date()): Promise<number> {
  const due = await db
    .select({ id: contentReleases.id })
    .from(contentReleases)
    .where(and(eq(contentReleases.status, "scheduled"), lte(contentReleases.scheduledAt, now)))
    .orderBy(asc(contentReleases.scheduledAt))
    .limit(20);
  for (const { id } of due) {
    try {
      await publishRelease(id, null);
    } catch (err) {
      // Another replica took it meanwhile (409), or it was deleted.
      logger.debug?.({ release: id, err: errorText(err) }, "[releases] scheduled publish skipped");
    }
  }
  return due.length;
}

let timer: ReturnType<typeof setInterval> | null = null;

/** Every minute, on one replica (the tick claim): the due releases. */
export function startReleaseScheduler(): void {
  if (timer) return;
  timer = setInterval(() => {
    const now = new Date();
    void claimTick("content-releases", tickOf(now, "* * * * *"))
      .then((mine) => (mine ? publishDueReleases(now) : 0))
      .catch((err: unknown) => logger.warn({ err: errorText(err) }, "[releases] tick failed"));
  }, 60_000);
  (timer as { unref?: () => void }).unref?.();
}
