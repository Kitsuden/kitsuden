/**
 * /api/releases — content releases (lib/releases.ts, docs/releases.md)
 * ============================================================================
 *
 * The team (admins and editors) stages changes of several kons in a release, schedules it or
 * publishes it now, and reverts it. Publishing and reverting are `sensitive`: an agent needs a
 * person's approval for them, as for any publication. What each item does is decided by the
 * kon that registered its kind (`GET /api/releases/kinds` lists them).
 *
 * It is an operation of the CORE SDK (`kon-releases`), not of a kon.
 */
import { defineOperation, operationsRouter, type AnyOperation } from "@kitsuden/engine";
import type { Context } from "hono";
import { z } from "zod";

import { registerCoreOperations } from "../lib/core-operations";
import { releaseKinds } from "../lib/release-kinds";
import {
  addItem,
  createRelease,
  deleteRelease,
  itemsOf,
  listReleases,
  publishRelease,
  releaseById,
  ReleaseProblem,
  removeItem,
  revertRelease,
  updateRelease,
  type Release,
  type ReleaseItem,
} from "../lib/releases";
import { optionalAuth, requireAuth } from "../middleware/auth";

export const RELEASES_ROUTE = "/api/releases";

const TEAM = { roles: ["admin", "editor"] };
const STATUS = z.enum([
  "draft",
  "scheduled",
  "publishing",
  "published",
  "failed",
  "reverting",
  "reverted",
]);

const ReleaseOut = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  site: z.string().nullable().describe("The site's key, as the sites kon names it"),
  game: z.string().nullable().describe("The game the release ships with"),
  patch: z.string().nullable().describe("The patch it ships with"),
  status: STATUS,
  scheduledAt: z.string().nullable(),
  publishedAt: z.string().nullable(),
  revertedAt: z.string().nullable(),
  error: z.string().nullable().describe("Why the last publish or revert failed"),
  failedItemId: z.string().nullable(),
  createdBy: z.string().nullable(),
  publishedBy: z.string().nullable().describe("null when the scheduler published it"),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const ItemOut = z.object({
  id: z.string(),
  kind: z.string().describe("`<kon>:<kind>`, e.g. `blog:post`"),
  ref: z.string(),
  action: z.string(),
  payload: z.record(z.string(), z.unknown()),
  title: z.string().nullable(),
  position: z.number().int(),
  appliedAt: z.string().nullable(),
});

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const releaseOut = (r: Release): z.infer<typeof ReleaseOut> => ({
  id: r.id,
  name: r.name,
  description: r.description,
  site: r.site,
  game: r.game,
  patch: r.patch,
  status: r.status,
  scheduledAt: iso(r.scheduledAt),
  publishedAt: iso(r.publishedAt),
  revertedAt: iso(r.revertedAt),
  error: r.error,
  failedItemId: r.failedItemId,
  createdBy: r.createdBy,
  publishedBy: r.publishedBy,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});
const itemOut = (i: ReleaseItem): z.infer<typeof ItemOut> => ({
  id: i.id,
  kind: i.kind,
  ref: i.ref,
  action: i.action,
  payload: (i.payload ?? {}) as Record<string, unknown>,
  title: i.title,
  position: i.position,
  appliedAt: iso(i.appliedAt),
});

const label = (max: number) => z.string().trim().min(1).max(max);
const Fields = z
  .object({
    name: label(200).optional(),
    description: z.string().max(5000).nullable().optional(),
    site: label(100).nullable().optional(),
    game: label(100).nullable().optional(),
    patch: label(50).nullable().optional(),
    scheduledAt: z
      .string()
      .datetime({ offset: true })
      .nullable()
      .optional()
      .describe("ISO time to publish it at; null takes it off the schedule"),
  })
  .strict();

const ParamId = z.object({ id: z.string().describe("The release's id") });
const userOf = (c: Context) => (c.get("user") as { id?: string } | undefined)?.id ?? null;

/** A ReleaseProblem as its answer; anything else is thrown on. */
function problem(c: Context, err: unknown) {
  if (err instanceof ReleaseProblem) return c.json({ error: err.message }, err.status);
  throw err;
}

function fieldsOf(body: z.infer<typeof Fields>) {
  const { scheduledAt, ...rest } = body;
  if (scheduledAt && new Date(scheduledAt).getTime() <= Date.now()) {
    throw new ReleaseProblem(400, "`scheduledAt` must be in the future (publish it now instead)");
  }
  return {
    ...rest,
    ...(scheduledAt !== undefined
      ? { scheduledAt: scheduledAt ? new Date(scheduledAt) : null }
      : {}),
  };
}

export const releaseOperations: AnyOperation[] = [
  defineOperation({
    id: "list-release-kinds",
    unpaginated: "The kinds the loaded kons registered: a few per kon, read as one list.",
    method: "GET",
    route: "/kinds",
    summary: "What a release can carry",
    description:
      "The kinds of change the loaded kons accept in a release (`blog:post`, `games:patch`…), each with its actions. A kind of a disabled kon is not listed.",
    tags: ["releases"],
    input: {},
    output: {
      schema: z.object({
        kinds: z.array(
          z.object({ kind: z.string(), label: z.string(), actions: z.array(z.string()) })
        ),
      }),
    },
    access: "session",
    permission: TEAM,
    handle: async () => ({
      kinds: releaseKinds().map((k) => ({ kind: k.name, label: k.label, actions: k.actions })),
    }),
  }),

  defineOperation({
    id: "list-releases",
    method: "GET",
    route: "/",
    summary: "List content releases",
    description:
      "Releases, newest first, optionally by status, game or site. A release groups changes of several kons that publish together.",
    tags: ["releases"],
    input: {
      query: z
        .object({
          status: STATUS.optional(),
          game: z.string().max(100).optional(),
          site: z.string().max(100).optional(),
          limit: z.coerce.number().int().min(1).max(200).optional().describe("Default 50"),
          offset: z.coerce.number().int().min(0).default(0),
        })
        .passthrough(),
    },
    output: { schema: z.object({ releases: z.array(ReleaseOut), hasMore: z.boolean() }) },
    access: "session",
    permission: TEAM,
    handle: async ({ query }) => {
      const q = (query ?? {}) as {
        status?: Release["status"];
        game?: string;
        site?: string;
        limit?: number;
        offset: number;
      };
      const limit = q.limit ?? 50;
      // One row past the page says whether there is a next one.
      const rows = await listReleases({ ...q, limit: limit + 1 });
      return { releases: rows.slice(0, limit).map(releaseOut), hasMore: rows.length > limit };
    },
  }),

  defineOperation({
    id: "create-release",
    method: "POST",
    route: "/",
    summary: "Create a content release",
    description:
      "A release in draft, or scheduled when `scheduledAt` is given. Label the patch it ships with in `game` and `patch`. Add its changes with add-release-item.",
    tags: ["releases"],
    input: { body: Fields.required({ name: true }) },
    output: { status: 201, schema: ReleaseOut },
    errors: ["KITSUDEN_E_VALIDATION"],
    access: "session",
    permission: TEAM,
    handle: async ({ body }, { c }) => {
      try {
        const fields = fieldsOf(body as z.infer<typeof Fields>);
        const row = await createRelease({ ...fields, name: fields.name! }, userOf(c));
        return c.json(releaseOut(row), 201);
      } catch (err) {
        return problem(c, err);
      }
    },
  }),

  defineOperation({
    id: "get-release",
    method: "GET",
    route: "/:id",
    summary: "A release and its changes",
    description: "The release and its items in publishing order.",
    tags: ["releases"],
    input: { params: ParamId },
    output: { schema: ReleaseOut.extend({ items: z.array(ItemOut) }) },
    errors: ["KITSUDEN_E_NOT_FOUND"],
    access: "session",
    permission: TEAM,
    handle: async ({ params }, { c }) => {
      const release = await releaseById((params as { id: string }).id);
      if (!release) return c.json({ error: "Release not found" }, 404);
      return { ...releaseOut(release), items: (await itemsOf(release.id)).map(itemOut) };
    },
  }),

  defineOperation({
    id: "update-release",
    method: "PATCH",
    route: "/:id",
    summary: "Change a release",
    description:
      "Name, description, labels or time. Setting `scheduledAt` schedules it; `null` takes it back to draft. Only while it is a draft, scheduled or failed.",
    tags: ["releases"],
    input: { params: ParamId, body: Fields },
    output: { schema: ReleaseOut },
    errors: ["KITSUDEN_E_NOT_FOUND", "KITSUDEN_E_CONFLICT"],
    access: "session",
    permission: TEAM,
    handle: async ({ params, body }, { c }) => {
      try {
        const row = await updateRelease(
          (params as { id: string }).id,
          fieldsOf(body as z.infer<typeof Fields>)
        );
        return releaseOut(row);
      } catch (err) {
        return problem(c, err);
      }
    },
  }),

  defineOperation({
    id: "delete-release",
    method: "DELETE",
    route: "/:id",
    summary: "Delete a release that was not published",
    description:
      "Deletes a draft, scheduled or failed release and its staged changes. Nothing was applied.",
    tags: ["releases"],
    input: { params: ParamId },
    output: { schema: z.object({ success: z.literal(true) }) },
    errors: ["KITSUDEN_E_NOT_FOUND", "KITSUDEN_E_CONFLICT"],
    access: "session",
    permission: TEAM,
    handle: async ({ params }, { c }) => {
      try {
        await deleteRelease((params as { id: string }).id);
        return { success: true as const };
      } catch (err) {
        return problem(c, err);
      }
    },
  }),

  defineOperation({
    id: "add-release-item",
    method: "POST",
    route: "/:id/items",
    summary: "Stage a change in a release",
    description:
      "Adds one change: `kind` from list-release-kinds, `ref` the kon's own row (a post id, a game slug), `action` one of the kind's actions and `payload` what it needs. The kon checks it now: a row that does not exist is refused. A row is in a release once.",
    tags: ["releases"],
    input: {
      params: ParamId,
      body: z
        .object({
          kind: z.string().regex(/^[a-z0-9-]{1,40}:[a-z0-9-]{1,40}$/),
          ref: z.string().trim().min(1).max(200),
          action: z.string().regex(/^[a-z0-9-]{1,40}$/),
          payload: z.record(z.string(), z.unknown()).optional(),
        })
        .strict(),
    },
    output: { status: 201, schema: ItemOut },
    errors: ["KITSUDEN_E_NOT_FOUND", "KITSUDEN_E_CONFLICT", "KITSUDEN_E_VALIDATION"],
    access: "session",
    permission: TEAM,
    handle: async ({ params, body }, { c }) => {
      try {
        const row = await addItem((params as { id: string }).id, body as never);
        return c.json(itemOut(row), 201);
      } catch (err) {
        return problem(c, err);
      }
    },
  }),

  defineOperation({
    id: "remove-release-item",
    method: "DELETE",
    route: "/:id/items/:itemId",
    summary: "Take a change out of a release",
    description: "Only while the release is a draft, scheduled or failed.",
    tags: ["releases"],
    input: { params: ParamId.extend({ itemId: z.string() }) },
    output: { schema: z.object({ success: z.literal(true) }) },
    errors: ["KITSUDEN_E_NOT_FOUND", "KITSUDEN_E_CONFLICT"],
    access: "session",
    permission: TEAM,
    handle: async ({ params }, { c }) => {
      const { id, itemId } = params as { id: string; itemId: string };
      try {
        if (!(await removeItem(id, itemId))) return c.json({ error: "Item not found" }, 404);
        return { success: true as const };
      } catch (err) {
        return problem(c, err);
      }
    },
  }),

  defineOperation({
    id: "publish-release",
    method: "POST",
    route: "/:id/publish",
    summary: "Publish a release now",
    description:
      "Applies every change of the release in one transaction: all of them or none. On failure the release is `failed`, with the error and the change that caused it, and nothing was applied; fix it and publish again.",
    tags: ["releases"],
    input: { params: ParamId },
    output: { schema: ReleaseOut },
    errors: ["KITSUDEN_E_NOT_FOUND", "KITSUDEN_E_CONFLICT"],
    access: "session",
    permission: TEAM,
    sensitive: true,
    handle: async ({ params }, { c }) => {
      try {
        const outcome = await publishRelease((params as { id: string }).id, userOf(c));
        if (!outcome.ok)
          return c.json({ error: outcome.error, release: releaseOut(outcome.release) }, 409);
        return releaseOut(outcome.release);
      } catch (err) {
        return problem(c, err);
      }
    },
  }),

  defineOperation({
    id: "revert-release",
    method: "POST",
    route: "/:id/revert",
    summary: "Revert a published release",
    description:
      "Puts every change back as it was before the release, newest first, in one transaction. What already left the site (emails sent, webhooks called) cannot be recalled.",
    tags: ["releases"],
    input: { params: ParamId },
    output: { schema: ReleaseOut },
    errors: ["KITSUDEN_E_NOT_FOUND", "KITSUDEN_E_CONFLICT"],
    access: "session",
    permission: TEAM,
    sensitive: true,
    handle: async ({ params }, { c }) => {
      try {
        const outcome = await revertRelease((params as { id: string }).id);
        if (!outcome.ok)
          return c.json({ error: outcome.error, release: releaseOut(outcome.release) }, 409);
        return releaseOut(outcome.release);
      } catch (err) {
        return problem(c, err);
      }
    },
  }),
];

registerCoreOperations({
  konId: "kon-releases",
  mountPath: RELEASES_ROUTE,
  description:
    "Content releases: changes of several kons staged together and published, or reverted, at one time.",
  operations: releaseOperations,
});

const context = { auth: { requireAuth, optionalAuth } } as never;
export const releaseRoutes = operationsRouter("kon-releases", releaseOperations, context);
