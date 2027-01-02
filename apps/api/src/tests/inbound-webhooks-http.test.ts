/**
 * POST /api/hooks/:slug, with the real app and a real database
 * ============================================================================
 *
 * `tests/unit/inbound-webhook.test.ts` covers the order of the checks with everything passed in.
 * This one is the whole path: the route is mounted and public, the action is read from its table,
 * the delivery lands in `action_executions` without the credential, the rule that listens to
 * `webhook:<slug>` runs, a repeated delivery does not, and an event of that name on the bus does
 * not either.
 */
import { createHmac } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { eq, inArray } from "drizzle-orm";

import { db } from "../db";
import { actionExecutions, actions } from "../db/schema";
import { app } from "../index";
import { events } from "../lib/events";

import { enterAs, generateTestId, isDatabaseAvailable } from "./setup";

const SECRET = "a-webhook-secret-of-sixteen-or-more";
const BODY = '{"type":"invoice.paid","amount":1200}';
const tag = generateTestId()
  .toLowerCase()
  .replace(/[^a-z0-9]/g, "");
const slug = `hook-${tag}`;
const stripeSlug = `hook-stripe-${tag}`;

const sign = (body: string, secret = SECRET) =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

function deliver(to: string, headers: Record<string, string>, body = BODY) {
  return app.request(
    new Request(`http://localhost:3000/api/hooks/${to}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body,
    })
  );
}

async function executionsOf(actionId: string) {
  return db.select().from(actionExecutions).where(eq(actionExecutions.actionId, actionId));
}

/** The listening rule runs after the 202: wait for it, but not for ever. */
async function waitForExecutions(actionId: string, count: number) {
  const deadline = Date.now() + 5000;
  for (;;) {
    const rows = await executionsOf(actionId);
    if (rows.length >= count || Date.now() > deadline) return rows;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

let available = false;
let cookie = "";
const ids = { hook: "", stripe: "", listener: "" };

describe("POST /api/hooks/:slug", () => {
  beforeAll(async () => {
    available = await isDatabaseAvailable();
    if (!available) return;

    ({ cookie } = await enterAs(app, {
      email: `hooks-${tag}@example.com`,
      password: "TestPassword123!",
      name: "Hooks Admin",
      role: "admin",
    }));

    const create = async (body: unknown) => {
      const res = await app.request(
        new Request("http://localhost:3000/api/actions", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify(body),
        })
      );
      const text = await res.text();
      if (res.status >= 300) throw new Error(`create action: ${res.status} ${text}`);
      const json = JSON.parse(text) as { id?: string; action?: { id: string } };
      return (json.action?.id ?? json.id) as string;
    };

    ids.hook = await create({
      name: "Payments hook",
      slug,
      type: "webhook_in",
      trigger: "http",
      config: { authType: "hmac", secret: SECRET },
    });
    ids.stripe = await create({
      name: "Stripe-style hook",
      slug: stripeSlug,
      type: "webhook_in",
      trigger: "http",
      config: { authType: "hmac", secret: SECRET, signatureScheme: "stripe" },
    });
    ids.listener = await create({
      name: "On payment",
      slug: `on-${slug}`,
      type: "rule",
      trigger: "event",
      triggerConfig: { eventName: `webhook:${slug}` },
      config: {
        steps: [
          {
            handler: "core:branch",
            config: {
              conditions: [{ field: "event.body.type", op: "eq", value: "invoice.paid" }],
              then: "end",
            },
          },
        ],
      },
    });
  });

  afterAll(async () => {
    const created = Object.values(ids).filter(Boolean);
    if (available && created.length) await db.delete(actions).where(inArray(actions.id, created));
  });

  it("refuses an unsigned delivery and leaves nothing on the action", async () => {
    if (!available) return;
    const res = await deliver(slug, {});
    expect(res.status).toBe(401);
    const forged = await deliver(slug, { "X-Signature": sign(BODY, "some-other-secret-value") });
    expect(forged.status).toBe(401);
    expect(await executionsOf(ids.hook)).toHaveLength(0);
  });

  it("does not say which hooks exist", async () => {
    if (!available) return;
    expect((await deliver(`nope-${tag}`, { "X-Signature": sign(BODY) })).status).toBe(404);
    // A rule is an action with a slug too, and it is not a webhook.
    expect((await deliver(`on-${slug}`, { "X-Signature": sign(BODY) })).status).toBe(404);
  });

  it("records a signed delivery without its signature and runs the listening rule", async () => {
    if (!available) return;
    const res = await deliver(slug, {
      "X-Signature": sign(BODY),
      "X-GitHub-Delivery": `d-${tag}-1`,
      Authorization: "Bearer should-never-be-stored",
    });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ received: true });

    const recorded = await executionsOf(ids.hook);
    expect(recorded).toHaveLength(1);
    expect(recorded[0].triggerType).toBe("http");
    const stored = JSON.stringify(recorded[0]);
    expect(stored).not.toContain(sign(BODY));
    expect(stored).not.toContain("should-never-be-stored");
    expect(stored).toContain("invoice.paid");

    const ran = await waitForExecutions(ids.listener, 1);
    expect(ran).toHaveLength(1);
    expect(ran[0].triggerEvent).toBe(`webhook:${slug}`);
    expect(JSON.stringify(ran[0])).not.toContain(sign(BODY));
  });

  it("answers a repeated delivery and runs nothing again", async () => {
    if (!available) return;
    const res = await deliver(slug, {
      "X-Signature": sign(BODY),
      "X-GitHub-Delivery": `d-${tag}-1`,
    });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ received: true, duplicate: true });

    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await executionsOf(ids.hook)).toHaveLength(1);
    expect(await executionsOf(ids.listener)).toHaveLength(1);
  });

  it("runs a second delivery with its own id", async () => {
    if (!available) return;
    const res = await deliver(slug, {
      "X-Signature": sign(BODY),
      "X-GitHub-Delivery": `d-${tag}-2`,
    });
    expect(res.status).toBe(202);
    expect(await waitForExecutions(ids.listener, 2)).toHaveLength(2);
  });

  it("does not run the rule for an event of that name on the bus", async () => {
    if (!available) return;
    events.emit(`webhook:${slug}`, { slug, body: { type: "invoice.paid" } });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(await executionsOf(ids.listener)).toHaveLength(2);
  });

  it("takes a Stripe-style signature and refuses an old one", async () => {
    if (!available) return;
    const header = (t: number) =>
      `t=${t},v1=${createHmac("sha256", SECRET).update(`${t}.${BODY}`).digest("hex")}`;
    const now = Math.floor(Date.now() / 1000);

    expect((await deliver(stripeSlug, { "Stripe-Signature": header(now - 3600) })).status).toBe(
      401
    );
    expect((await deliver(stripeSlug, { "X-Signature": sign(BODY) })).status).toBe(401);
    expect((await deliver(stripeSlug, { "Stripe-Signature": header(now) })).status).toBe(202);
    expect(await executionsOf(ids.stripe)).toHaveLength(1);
  });

  it("refuses a body over the limit before reading it", async () => {
    if (!available) return;
    const big = "x".repeat(1_048_577);
    const res = await deliver(slug, { "X-Signature": sign(big) }, big);
    expect(res.status).toBe(413);
  });

  it("refuses to save a webhook with a misspelt signature scheme", async () => {
    if (!available) return;
    const res = await app.request(
      new Request("http://localhost:3000/api/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          name: "Typo",
          slug: `typo-${tag}`,
          type: "webhook_in",
          trigger: "http",
          config: { authType: "hmac", secret: SECRET, signatureScheme: "stirpe" },
        }),
      })
    );
    expect(res.status).toBe(400);
  });
});
