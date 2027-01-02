/**
 * The public address of a `webhook_in` action: POST /api/hooks/:slug
 * ============================================================================
 *
 * What matters is the order: nothing is recorded, and the action takes no blame, until the
 * sender's signature (or token) has been checked over the raw bytes. And what is recorded or
 * handed on never carries the credential.
 */
import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import { deliveryMemory } from "../../apps/api/src/lib/actions/delivery-memory";
import {
  executeWebhookInAction,
  webhookInConfigProblem,
} from "../../apps/api/src/lib/actions/handlers/webhook-in-handler";
import {
  MAX_INBOUND_WEBHOOK_BYTES,
  deliveryKey,
  inboundWebhookEvent,
  receiveInboundWebhook,
  withoutCredentialHeaders,
  type InboundWebhookDeps,
  type InboundWebhookInput,
  inboundWebhookCatalogEvents,
} from "../../apps/api/src/lib/actions/inbound-webhook";
import type { Action, ActionContext, ActionResult } from "../../apps/api/src/lib/actions/types";
import { inMemoryStore } from "../../apps/api/src/lib/idempotency";
import { isReservedEventName, konEventsProblem } from "../../packages/shared/src/kon-events";

const SECRET = "a-secret-of-sixteen-or-more";

function action(over: Partial<Action> = {}): Action {
  return {
    id: "a1",
    slug: "stripe",
    type: "webhook_in",
    status: "active",
    config: { authType: "hmac", secret: SECRET },
    ...over,
  } as Action;
}

function harness(found: Action | null) {
  const executed: Partial<ActionContext>[] = [];
  const dispatched: { name: string; data: Record<string, unknown> }[] = [];
  const deps: InboundWebhookDeps = {
    findBySlug: async () => found,
    // The real handler, so the `verified` path is the one under test.
    execute: async (a, context): Promise<ActionResult> => {
      executed.push(context);
      return executeWebhookInAction(a, context as ActionContext, context.request as never, {
        verified: context.requestVerified === true,
      });
    },
    dispatch: async (name, data) => {
      dispatched.push({ name, data });
    },
  };
  return { deps, executed, dispatched };
}

const BODY = '{"type":"invoice.paid","amount":1200}';
const sign = (body: string, secret = SECRET) =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

function input(over: Partial<InboundWebhookInput> = {}): InboundWebhookInput {
  return {
    slug: "stripe",
    method: "POST",
    path: "/api/hooks/stripe",
    headers: { "content-type": "application/json", "x-signature": sign(BODY) },
    query: {},
    rawBody: BODY,
    ...over,
  };
}

describe("a signed delivery", () => {
  it("is recorded and handed to the actions that listen to webhook:<slug>", async () => {
    const h = harness(action());
    expect(await receiveInboundWebhook(h.deps, input())).toEqual({ status: "accepted" });

    expect(h.executed).toHaveLength(1);
    expect(h.executed[0].trigger).toBe("http");
    expect(h.dispatched).toHaveLength(1);
    expect(h.dispatched[0].name).toBe(inboundWebhookEvent("stripe"));
    expect(h.dispatched[0].name).toBe("webhook:stripe");
    expect(h.dispatched[0].data.body).toEqual({ type: "invoice.paid", amount: 1200 });
  });

  it("the signature covers the raw bytes, not a re-serialization", async () => {
    const spaced = '{ "type" : "invoice.paid" }';
    const h = harness(action());
    const outcome = await receiveInboundWebhook(
      h.deps,
      input({
        rawBody: spaced,
        headers: { "content-type": "application/json", "x-signature": sign(spaced) },
      })
    );
    expect(outcome.status).toBe("accepted");
  });

  it("neither the record nor the event carries the signature, a token or a cookie", async () => {
    const h = harness(action({ config: { authType: "bearer", secret: SECRET } }));
    const outcome = await receiveInboundWebhook(
      h.deps,
      input({
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${SECRET}`,
          cookie: "session=abc",
          "x-hub-signature-256": "sha256=00",
          "x-api-key": "k",
          "user-agent": "provider/1.0",
        },
      })
    );
    expect(outcome.status).toBe("accepted");

    const stored = JSON.stringify([h.executed, h.dispatched]);
    expect(stored).not.toContain(SECRET);
    expect(stored).not.toContain("session=abc");
    expect(stored).not.toContain("x-hub-signature-256");
    expect(stored).not.toContain("x-api-key");
    expect(stored).toContain("provider/1.0");
  });

  it("a body that is not JSON is passed on as text", async () => {
    const h = harness(action());
    const text = "a=1&b=2";
    await receiveInboundWebhook(
      h.deps,
      input({
        rawBody: text,
        headers: { "content-type": "application/x-www-form-urlencoded", "x-signature": sign(text) },
      })
    );
    expect(h.dispatched[0].data.body).toBe(text);
  });
});

describe("a delivery that does not authenticate", () => {
  const refused = async (over: Partial<InboundWebhookInput>, a: Action | null = action()) => {
    const h = harness(a);
    const outcome = await receiveInboundWebhook(h.deps, input(over));
    // Nothing recorded, nothing run: ten of these must not pause the action nor fill its history.
    expect(h.executed).toHaveLength(0);
    expect(h.dispatched).toHaveLength(0);
    return outcome.status;
  };

  it("no signature", async () => {
    expect(await refused({ headers: { "content-type": "application/json" } })).toBe("unauthorized");
  });

  it("a signature made with another secret", async () => {
    expect(
      await refused({
        headers: {
          "content-type": "application/json",
          "x-signature": sign(BODY, "another-secret-000"),
        },
      })
    ).toBe("unauthorized");
  });

  it("a valid signature of a different body", async () => {
    expect(await refused({ rawBody: '{"type":"invoice.paid","amount":999999}' })).toBe(
      "unauthorized"
    );
  });

  it("a wrong bearer token", async () => {
    expect(
      await refused(
        { headers: { authorization: "Bearer not-the-secret-at-all" } },
        action({ config: { authType: "bearer", secret: SECRET } })
      )
    ).toBe("unauthorized");
  });

  it("an action saved without authType accepts nobody", async () => {
    expect(await refused({}, action({ config: {} }))).toBe("unauthorized");
  });
});

describe("what the route does not answer for", () => {
  const notFound = async (a: Action | null, slug = "stripe") => {
    const h = harness(a);
    const outcome = await receiveInboundWebhook(h.deps, input({ slug }));
    expect(h.executed).toHaveLength(0);
    return outcome.status;
  };

  it("an unknown slug, another type of action and a paused one look the same", async () => {
    expect(await notFound(null)).toBe("not_found");
    expect(await notFound(action({ type: "code" }))).toBe("not_found");
    expect(await notFound(action({ status: "paused" }))).toBe("not_found");
  });

  it("a slug that could not be an event name is not even looked up", async () => {
    let asked = false;
    const deps: InboundWebhookDeps = {
      findBySlug: async () => {
        asked = true;
        return action();
      },
      execute: async () => ({ success: true, durationMs: 0 }),
      dispatch: async () => {},
    };
    for (const slug of ["Stripe", "a:b", "../x", "", "a".repeat(101)]) {
      expect((await receiveInboundWebhook(deps, input({ slug }))).status).toBe("not_found");
    }
    expect(asked).toBe(false);
  });

  it("a body over the limit is refused before the signature is computed", async () => {
    const big = "x".repeat(MAX_INBOUND_WEBHOOK_BYTES + 1);
    const h = harness(action());
    const outcome = await receiveInboundWebhook(
      h.deps,
      input({ rawBody: big, headers: { "x-signature": sign(big) } })
    );
    expect(outcome.status).toBe("too_large");
    expect(h.executed).toHaveLength(0);
  });
});

describe("authType none, chosen on purpose", () => {
  it("accepts an unsigned delivery", async () => {
    const h = harness(action({ config: { authType: "none" } }));
    const outcome = await receiveInboundWebhook(h.deps, input({ headers: {} }));
    expect(outcome.status).toBe("accepted");
  });
});

describe("the verified flag does not open the administrator's route", () => {
  it("without it, the handler still checks the signature", async () => {
    const r = await executeWebhookInAction(action(), {} as ActionContext, {
      method: "POST",
      path: "/",
      headers: {},
      body: {},
    });
    expect(r.success).toBe(false);
  });
});

describe("withoutCredentialHeaders", () => {
  it("keeps the ordinary ones", () => {
    expect(
      withoutCredentialHeaders({
        "Content-Type": "application/json",
        "X-GitHub-Event": "push",
        "X-Kitsuden-Signature": "sha256=aa",
        "Stripe-Signature": "t=1,v1=aa",
        "X-Auth-Token": "t",
      })
    ).toEqual({ "content-type": "application/json", "x-github-event": "push" });
  });
});

// ── Signatures that cover a timestamp ────────────────────────────────────────

describe("signature schemes", () => {
  const NOW = 1_800_000_000_000;
  const T = String(NOW / 1000);
  const stripe = (over: Partial<Action> = {}) =>
    action({ config: { authType: "hmac", secret: SECRET, signatureScheme: "stripe" }, ...over });
  const stripeHeader = (t: string, body: string, secret = SECRET) =>
    `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
  const send = (found: Action, headers: Record<string, string>, now = NOW) => {
    const h = harness(found);
    return receiveInboundWebhook(
      { ...h.deps, now: () => now },
      input({ headers: { "content-type": "application/json", ...headers } })
    );
  };

  it("takes a Stripe signature over `<t>.<body>`", async () => {
    const outcome = await send(stripe(), { "stripe-signature": stripeHeader(T, BODY) });
    expect(outcome.status).toBe("accepted");
  });

  it("takes the second `v1` while the provider rotates its secret", async () => {
    const other = stripeHeader(T, BODY, "another-secret-of-sixteen").split(",")[1];
    const good = stripeHeader(T, BODY).split(",")[1];
    const outcome = await send(stripe(), { "stripe-signature": `t=${T},${other},${good}` });
    expect(outcome.status).toBe("accepted");
  });

  it("refuses a Stripe delivery replayed after the tolerance", async () => {
    const header = { "stripe-signature": stripeHeader(T, BODY) };
    expect((await send(stripe(), header, NOW + 301_000)).status).toBe("unauthorized");
    expect((await send(stripe(), header, NOW + 299_000)).status).toBe("accepted");
  });

  it("refuses a Stripe signature whose timestamp was changed", async () => {
    const [, v1] = stripeHeader(T, BODY).split(",");
    const outcome = await send(stripe(), { "stripe-signature": `t=${Number(T) + 10},${v1}` });
    expect(outcome.status).toBe("unauthorized");
  });

  it("does not take a plain body signature when the action asks for Stripe's", async () => {
    expect((await send(stripe(), { "x-signature": sign(BODY) })).status).toBe("unauthorized");
  });

  it("does not take a timestamp that is not plain digits", async () => {
    const t = "1.8e9";
    const outcome = await send(stripe(), { "stripe-signature": stripeHeader(t, BODY) });
    expect(outcome.status).toBe("unauthorized");
  });

  const KEY = Buffer.from("a-standard-webhooks-key-of-32-by");
  const standard = () =>
    action({
      config: {
        authType: "hmac",
        secret: `whsec_${KEY.toString("base64")}`,
        signatureScheme: "standard-webhooks",
      },
    });
  const standardHeaders = (id: string, t: string, body: string) => ({
    "webhook-id": id,
    "webhook-timestamp": t,
    "webhook-signature": `v1,${createHmac("sha256", KEY).update(`${id}.${t}.${body}`).digest("base64")}`,
  });

  it("takes a Standard Webhooks signature over `<id>.<t>.<body>`", async () => {
    const outcome = await send(standard(), standardHeaders("msg_1", T, BODY));
    expect(outcome.status).toBe("accepted");
  });

  it("refuses a Standard Webhooks signature moved to another delivery id", async () => {
    const headers = { ...standardHeaders("msg_1", T, BODY), "webhook-id": "msg_2" };
    expect((await send(standard(), headers)).status).toBe("unauthorized");
  });

  it("refuses a Standard Webhooks delivery outside the tolerance", async () => {
    const headers = standardHeaders("msg_1", String(Number(T) - 301), BODY);
    expect((await send(standard(), headers)).status).toBe("unauthorized");
  });

  it("refuses an unknown scheme instead of falling back to the default", async () => {
    const found = action({
      config: { authType: "hmac", secret: SECRET, signatureScheme: "stirpe" },
    });
    expect((await send(found, { "x-signature": sign(BODY) })).status).toBe("unauthorized");
  });

  it("validates the scheme when an action is saved", () => {
    expect(
      webhookInConfigProblem({ authType: "hmac", secret: SECRET, signatureScheme: "stripe" })
    ).toBeNull();
    expect(
      webhookInConfigProblem({ authType: "hmac", secret: SECRET, signatureScheme: "stirpe" })
    ).toMatch(/signatureScheme/);
    expect(
      webhookInConfigProblem({ authType: "bearer", secret: SECRET, signatureScheme: "stripe" })
    ).toMatch(/only applies/);
  });
});

// ── Repeated deliveries ──────────────────────────────────────────────────────

describe("repeated deliveries", () => {
  const signed = (extra: Record<string, string> = {}) =>
    input({ headers: { "content-type": "application/json", "x-signature": sign(BODY), ...extra } });

  function withMemory(found: Action) {
    const h = harness(found);
    const store = inMemoryStore();
    const deps: InboundWebhookDeps = { ...h.deps, deliveries: deliveryMemory(() => [store]) };
    return { ...h, deps, store };
  }

  it("runs a delivery once when the provider sends it twice", async () => {
    const h = withMemory(action());
    const first = await receiveInboundWebhook(h.deps, signed({ "x-github-delivery": "d-1" }));
    const second = await receiveInboundWebhook(h.deps, signed({ "x-github-delivery": "d-1" }));
    expect(first.status).toBe("accepted");
    expect(second.status).toBe("duplicate");
    expect(h.executed).toHaveLength(1);
    expect(h.dispatched).toHaveLength(1);
  });

  it("runs two deliveries with different ids, even with the same body", async () => {
    const h = withMemory(action());
    await receiveInboundWebhook(h.deps, signed({ "x-github-delivery": "d-1" }));
    await receiveInboundWebhook(h.deps, signed({ "x-github-delivery": "d-2" }));
    expect(h.dispatched).toHaveLength(2);
  });

  it("does not drop identical bodies when the provider gives no delivery id", async () => {
    const h = withMemory(action());
    await receiveInboundWebhook(h.deps, signed());
    await receiveInboundWebhook(h.deps, signed());
    expect(h.dispatched).toHaveLength(2);
    expect(h.store.size()).toBe(0);
  });

  it('drops identical bodies when the action says `dedupe: "body"`', async () => {
    const h = withMemory(action({ config: { authType: "hmac", secret: SECRET, dedupe: "body" } }));
    await receiveInboundWebhook(h.deps, signed());
    expect((await receiveInboundWebhook(h.deps, signed())).status).toBe("duplicate");
    expect(h.dispatched).toHaveLength(1);
  });

  it("reads the id from the header the action names", async () => {
    const h = withMemory(
      action({ config: { authType: "hmac", secret: SECRET, deliveryIdHeader: "X-Event-Id" } })
    );
    await receiveInboundWebhook(h.deps, signed({ "x-event-id": "e-1" }));
    expect((await receiveInboundWebhook(h.deps, signed({ "x-event-id": "e-1" }))).status).toBe(
      "duplicate"
    );
  });

  it('keeps every delivery with `dedupe: "off"`', async () => {
    const h = withMemory(action({ config: { authType: "hmac", secret: SECRET, dedupe: "off" } }));
    await receiveInboundWebhook(h.deps, signed({ "x-github-delivery": "d-1" }));
    await receiveInboundWebhook(h.deps, signed({ "x-github-delivery": "d-1" }));
    expect(h.dispatched).toHaveLength(2);
  });

  it("does not remember a delivery from someone without the secret", async () => {
    const h = withMemory(action());
    const forged = input({
      headers: { "x-signature": sign(BODY, "not-the-secret-at-all"), "x-github-delivery": "d-1" },
    });
    expect((await receiveInboundWebhook(h.deps, forged)).status).toBe("unauthorized");
    expect(h.store.size()).toBe(0);
    // The real one, with the same id, still runs.
    const real = await receiveInboundWebhook(h.deps, signed({ "x-github-delivery": "d-1" }));
    expect(real.status).toBe("accepted");
  });

  it("takes the retry of a delivery that could not be recorded", async () => {
    const h = withMemory(action());
    let fail = true;
    const deps: InboundWebhookDeps = {
      ...h.deps,
      execute: async (a, context) =>
        fail
          ? { success: false, error: "database down", durationMs: 0 }
          : h.deps.execute(a, context),
    };
    const first = await receiveInboundWebhook(deps, signed({ "x-github-delivery": "d-1" }));
    expect(first.status).toBe("failed");
    fail = false;
    const retry = await receiveInboundWebhook(deps, signed({ "x-github-delivery": "d-1" }));
    expect(retry.status).toBe("accepted");
  });

  it("answers `in_progress` to a copy that arrives while the first is being recorded", async () => {
    const h = withMemory(action());
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const deps: InboundWebhookDeps = {
      ...h.deps,
      execute: async (a, context) => {
        await gate;
        return h.deps.execute(a, context);
      },
    };
    const first = receiveInboundWebhook(deps, signed({ "x-github-delivery": "d-1" }));
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await receiveInboundWebhook(deps, signed({ "x-github-delivery": "d-1" }));
    expect(second.status).toBe("in_progress");
    release();
    expect((await first).status).toBe("accepted");
  });

  it("processes the delivery when the memory is down", async () => {
    const h = harness(action());
    const warnings: string[] = [];
    const down = {
      name: "down",
      reserve: async () => {
        throw new Error("connection refused");
      },
      complete: async () => {},
      release: async () => {},
    };
    const deps: InboundWebhookDeps = {
      ...h.deps,
      deliveries: deliveryMemory(() => [down]),
      warn: (message) => warnings.push(message),
    };
    const outcome = await receiveInboundWebhook(deps, signed({ "x-github-delivery": "d-1" }));
    expect(outcome.status).toBe("accepted");
    expect(warnings).toHaveLength(1);
  });

  it("keys a delivery by action, so two hooks may share an id", () => {
    const headers = { "webhook-id": "msg_1" };
    const a = deliveryKey({ id: "a1", config: {} }, headers, BODY);
    const b = deliveryKey({ id: "a2", config: {} }, headers, BODY);
    expect(a).not.toBe(b);
    expect(a).not.toContain("msg_1");
  });
});

// ── `webhook:` is the core's ─────────────────────────────────────────────────

describe("the webhook event source is reserved", () => {
  it("names `webhook:<slug>` as reserved, and nothing else", () => {
    expect(isReservedEventName("webhook:stripe")).toBe(true);
    expect(isReservedEventName(inboundWebhookEvent("github"))).toBe(true);
    expect(isReservedEventName("crm:deal.won")).toBe(false);
    expect(isReservedEventName("webhooks:thing.done")).toBe(false);
    expect(isReservedEventName("webhook")).toBe(false);
  });

  it("refuses a kon that declares it emits one", () => {
    expect(
      konEventsProblem({ emits: { "webhook:stripe": { description: "A payment arrived" } } })
    ).toMatch(/reserved for the core/);
  });
});

describe("the automation catalog offers each incoming webhook as an event", () => {
  it("lists the active ones with a valid slug, and only those", () => {
    const hook = (over: Record<string, unknown>) =>
      ({ name: "Stripe", slug: "stripe", type: "webhook_in", status: "active", ...over }) as never;
    const events = inboundWebhookCatalogEvents([
      hook({}),
      hook({ slug: "paused-one", status: "paused" }),
      hook({ slug: "an-action", type: "code" }),
      hook({ slug: "Not A Slug" }),
    ]);
    expect(events.map((event) => event.name)).toEqual(["webhook:stripe"]);
    expect(events[0]!.source).toBe("webhook");
    expect(events[0]!.description).toContain("POST /api/hooks/stripe");
    expect(Object.keys(events[0]!.payload)).toEqual([
      "slug",
      "method",
      "headers",
      "query",
      "body",
      "receivedAt",
    ]);
  });
});
