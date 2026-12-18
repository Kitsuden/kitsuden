/**
 * Focal point per media item
 * ============================================================================
 *
 * Blocks stored a focal point per block, and `POST /focal-point/:id` stored one per
 * item in `metadata.focalPoint`, which the transform reads when the URL has no
 * `fp`. What was missing for an editor (KTG Web CMS): setting it with the other
 * editable fields in `PATCH /:id`, clearing it, and seeing it in the item itself
 * (`GET /`, `GET /:id`). These cases pin that down, plus the transform default.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { respondError } from "@kitsuden/engine";
import { drizzle } from "drizzle-orm/pglite";
import { Hono, type Context, type Next } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createTestKonContext } from "../../apps/api/src/lib/test-kon-context";
import { registerMediaPolicy } from "../../packages/core/media/media.policy";
import { createMediaRouter, focalPointOf } from "../../packages/core/media/media.routes";
import {
  createTransformRouter,
  readTransformOptions,
} from "../../packages/core/media/transform.routes";

const EDITOR = { id: "u-editor", role: "editor" };
const ANA = { id: "u-ana", role: "user" };
const ID = "6a1f0c2e-8b7d-4c3e-9f10-2b3c4d5e6f70";

let client: PGlite;
let app: Hono;
/** Keys the transform asked storage for: the cache key carries the focal point. */
const asked: string[] = [];

function req(method: string, route: string, user: object | null, body?: unknown) {
  return app.request(route, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(user ? { "x-test-user": JSON.stringify(user) } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

beforeEach(() => {
  registerMediaPolicy();
});

afterAll(async () => {
  await client?.close();
});

beforeAll(async () => {
  client = new PGlite();
  await client.exec(
    readFileSync(join(__dirname, "../../packages/core/media/migrations/0000_initial.sql"), "utf8")
  );
  const db = drizzle(client);
  const requireAuth = async (c: Context, next: Next) =>
    c.get("user") ? next() : c.json({ error: "Unauthorized" }, 401);
  const ctx = createTestKonContext({
    db: { instance: db } as never,
    auth: { requireAuth } as never,
    storage: {
      put: async (key: string, content: Buffer) => ({
        key,
        url: `/media/${key}`,
        bytes: content.length,
      }),
      // A cached transform for every key: the route serves it without running sharp.
      get: async (key: string) => {
        asked.push(key);
        return key.startsWith("transforms/") ? Buffer.from([1, 2, 3]) : null;
      },
      delete: async () => {},
      publicUrl: (k: string) => `/media/${k}`,
      getSignedDownloadUrl: async (k: string) => `/media/${k}`,
    } as never,
  });
  app = new Hono();
  app.onError((err, c) => respondError(c, err));
  app.use("*", async (c, next) => {
    const raw = c.req.header("x-test-user");
    c.set("user" as never, (raw ? JSON.parse(raw) : null) as never);
    await next();
  });
  app.route("/", createMediaRouter(ctx));
  app.route("/", createTransformRouter(ctx));

  await client.query(
    `INSERT INTO media (id, filename, original_name, mime_type, size, key, bucket, public_url, metadata)
     VALUES ('${ID}', 'boss.png', 'boss.png', 'image/png', 10, 'uploads/1_boss.png', 'b',
             '/media/uploads/1_boss.png', '{"format":"png"}')`
  );
});

describe("PATCH /:id with a focal point", () => {
  it("an item with none set reads focalPoint: null in the detail and the list", async () => {
    const one = await req("GET", `/${ID}`, EDITOR);
    expect(one.status).toBe(200);
    expect((await one.json()).focalPoint).toBeNull();

    const list = await (await req("GET", "/", EDITOR)).json();
    expect(list.docs.find((d: { id: string }) => d.id === ID).focalPoint).toBeNull();
  });

  it("sets it, keeps the rest of metadata, and every read returns it", async () => {
    const res = await req("PATCH", `/${ID}`, EDITOR, {
      altText: "Boss arena",
      focalPoint: { x: 0.3, y: 0.7 },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.focalPoint).toEqual({ x: 0.3, y: 0.7 });
    expect(body.altText).toBe("Boss arena");
    expect(body.metadata, "other metadata survives").toMatchObject({ format: "png" });

    expect((await (await req("GET", `/${ID}`, EDITOR)).json()).focalPoint).toEqual({
      x: 0.3,
      y: 0.7,
    });
    const list = await (await req("GET", "/", EDITOR)).json();
    expect(list.docs.find((d: { id: string }) => d.id === ID).focalPoint).toEqual({
      x: 0.3,
      y: 0.7,
    });
    expect(
      (await (await req("GET", `/focal-point/${ID}`, null)).json()).focalPoint,
      "the older focal-point route reads the same place"
    ).toEqual({ x: 0.3, y: 0.7 });
  });

  it("refuses values outside 0-1 or that are not numbers, and changes nothing", async () => {
    // Out of range: the handler's own 400.
    for (const focalPoint of [
      { x: 1.5, y: 0.5 },
      { x: -0.1, y: 0.5 },
    ]) {
      const res = await req("PATCH", `/${ID}`, EDITOR, { focalPoint });
      expect(res.status, JSON.stringify(focalPoint)).toBe(400);
    }
    // Wrong shape: the operation's input schema answers 422 first.
    for (const focalPoint of [{ x: 0.5 }, { x: "0.5", y: 0.5 }, "center"]) {
      const res = await req("PATCH", `/${ID}`, EDITOR, { focalPoint });
      expect(res.status, JSON.stringify(focalPoint)).toBe(422);
    }
    expect((await (await req("GET", `/${ID}`, EDITOR)).json()).focalPoint).toEqual({
      x: 0.3,
      y: 0.7,
    });
  });

  it("needs the same permission as altText", async () => {
    const res = await req("PATCH", `/${ID}`, ANA, { focalPoint: { x: 0.1, y: 0.1 } });
    expect(res.status).toBe(403);
  });

  it("the transform uses the saved point when the URL has no fp; an explicit fp wins", async () => {
    asked.length = 0;
    expect((await req("GET", `/transform/${ID}?w=400&h=400&fit=cover`, null)).status).toBe(200);
    expect(asked.join(" ")).toContain("fp30_70");

    asked.length = 0;
    expect(
      (await req("GET", `/transform/${ID}?w=400&h=400&fit=cover&fp=0.5,0.5`, null)).status
    ).toBe(200);
    expect(asked.join(" ")).toContain("fp50_50");
    expect(asked.join(" ")).not.toContain("fp30_70");
  });

  it("null clears it and the rest of metadata stays", async () => {
    const res = await req("PATCH", `/${ID}`, EDITOR, { focalPoint: null });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.focalPoint).toBeNull();
    expect(body.metadata).toEqual({ format: "png" });

    asked.length = 0;
    await req("GET", `/transform/${ID}?w=400&h=400&fit=cover`, null);
    expect(asked.join(" ")).not.toContain("_fp");
  });
});

describe("reading a focal point", () => {
  it("only two numbers between 0 and 1 count", () => {
    expect(focalPointOf({ focalPoint: { x: 0, y: 1 } })).toEqual({ x: 0, y: 1 });
    expect(focalPointOf({ focalPoint: { x: 2, y: 0 } })).toBeNull();
    expect(focalPointOf({ focalPoint: { x: Number.NaN, y: 0 } })).toBeNull();
    expect(focalPointOf({})).toBeNull();
    expect(focalPointOf(null)).toBeNull();
  });

  it("readTransformOptions: saved point by default, fp in the URL first", () => {
    const metadata = { focalPoint: { x: 0.3, y: 0.7 } };
    expect(readTransformOptions({ w: "400" }, metadata).focalPoint).toEqual({ x: 0.3, y: 0.7 });
    expect(readTransformOptions({ w: "400", fp: "0.5,0.5" }, metadata).focalPoint).toEqual({
      x: 0.5,
      y: 0.5,
    });
    expect(readTransformOptions({ w: "400" }).focalPoint).toBeUndefined();
  });
});
