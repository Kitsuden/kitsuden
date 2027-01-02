/**
 * A remote kon (apps/api/src/lib/remote-kon.ts, docs/plans/remote-kons.md): operations declared in
 * kon.json, served through the REAL operations router, with the kon's service behind a signed call.
 *
 *   - the manifest is refused for what the core could not hold to (a policy, streaming, uploads,
 *     no output schema, an unknown schema reference, credentials in the URL);
 *   - the core's checks run BEFORE the service hears of the request: no session, a missing scope
 *     or an invalid body never reach it;
 *   - the call is signed over the timestamp and the exact bytes sent;
 *   - what the service answers is checked against the declared output; anything else is a 502;
 *   - the service may decide 400/404/409/422 and nothing more.
 */
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import type { KonContext } from "@kitsuden/shared";
import { Hono, type Context, type Next } from "hono";
import { describe, expect, it, vi } from "vitest";

import {
  isRemoteKonManifest,
  remoteKonDefinition,
  remoteKonFetch,
  remoteKonProblem,
  remoteKonSecretVariable,
  remoteSignature,
  type RemoteFetch,
} from "../../apps/api/src/lib/remote-kon";
import { pinnedFetch } from "../../apps/api/src/lib/safe-fetch";

const SECRET = "s".repeat(40);
const NOW = 1_800_000_000_000;

const manifest = () => ({
  id: "kon-invoices",
  name: "Invoices",
  version: "1.0.0",
  kitsuden: { type: "kon", runtime: "remote" },
  remote: { url: "https://invoices.example.test/kitsuden/", timeoutMs: 5000 },
  mount: { path: "/api/invoices" },
  operations: [
    {
      id: "create-invoice",
      method: "POST",
      route: "/",
      summary: "Create an invoice",
      description: "Creates a draft invoice for a client. Returns it with its number.",
      access: "session",
      permission: { scopes: ["billing:write"] },
      input: { body: { $ref: "#/schemas/NewInvoice" } },
      output: { status: 201, schema: { $ref: "#/schemas/Invoice" } },
    },
    {
      id: "get-rate",
      method: "GET",
      route: "/rates/:currency",
      summary: "Exchange rate",
      description: "The rate the service uses today for a currency.",
      access: "public",
      input: {
        params: {
          type: "object",
          properties: { currency: { type: "string", minLength: 3, maxLength: 3 } },
          required: ["currency"],
        },
      },
      output: {
        schema: {
          type: "object",
          properties: { rate: { type: "number" } },
          required: ["rate"],
          additionalProperties: false,
        },
      },
    },
  ],
  schemas: {
    NewInvoice: {
      type: "object",
      properties: { clientId: { type: "string", minLength: 1 }, total: { type: "number" } },
      required: ["clientId", "total"],
      additionalProperties: false,
    },
    Invoice: {
      type: "object",
      properties: { number: { type: "string" }, total: { type: "number" } },
      required: ["number", "total"],
      additionalProperties: false,
    },
  },
});

type Sent = { url: string; headers: Record<string, string>; body: string; timeoutMs: number };

function service(answer: { status: number; body: unknown } | Error) {
  const sent: Sent[] = [];
  const fetch: RemoteFetch = async (url, init) => {
    sent.push({ url, headers: init.headers, body: init.body, timeoutMs: init.timeoutMs });
    if (answer instanceof Error) throw answer;
    return {
      status: answer.status,
      text: async () =>
        typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body),
    };
  };
  return { sent, fetch };
}

function appWith(fetch: RemoteFetch, user: unknown = null) {
  const def = remoteKonDefinition(manifest(), { secret: SECRET, fetch, now: () => NOW });
  const ctx = {
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
    // What the core's guards do: a session or a 401; the user is already on the context.
    auth: {
      requireAuth: async (c: Context, next: Next) =>
        (c.get as (k: string) => unknown)("user")
          ? next()
          : c.json({ error: "Session required", code: "KITSUDEN_E_UNAUTHENTICATED" }, 401),
      optionalAuth: async (_c: Context, next: Next) => next(),
    },
  } as unknown as KonContext;
  const app = new Hono();
  app.use("*", async (c, next) => {
    if (user) (c.set as (k: string, v: unknown) => void)("user", user);
    await next();
  });
  app.route("/", def.createRouter(ctx) as never);
  return app;
}

const person = { id: "u1", role: "editor" };
const agent = (scopes: string[]) => ({ id: "a1", role: "agent", type: "agent", scopes });
const post = (body: unknown, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});

describe("remote kon: the manifest", () => {
  it("is recognised by its runtime, and names its secret's variable", () => {
    expect(isRemoteKonManifest(manifest())).toBe(true);
    expect(isRemoteKonManifest({ id: "kon-x", kitsuden: { type: "kon" } })).toBe(false);
    expect(remoteKonSecretVariable("kon-field-service")).toBe(
      "KITSUDEN_REMOTE_KON_SECRET_FIELD_SERVICE"
    );
    expect(remoteKonProblem(manifest())).toBeNull();
  });

  it("refuses what the core could not hold the service to", () => {
    const with_ = (change: (m: ReturnType<typeof manifest>) => void) => {
      const m = manifest();
      change(m);
      return remoteKonProblem(m);
    };
    const op = (m: ReturnType<typeof manifest>) => m.operations[0] as Record<string, unknown>;
    expect(with_((m) => (m.remote.url = "ftp://x.test"))).toMatch(/http/);
    expect(with_((m) => (m.remote.url = "https://u:p@x.test"))).toMatch(/credentials/);
    expect(with_((m) => (m.remote.url = "https://x.test/?k=1"))).toMatch(/query/);
    expect(with_((m) => (m.remote.timeoutMs = 120_000))).toMatch(/timeoutMs/);
    expect(with_((m) => (m.operations = []))).toMatch(/at least one/);
    expect(with_((m) => (op(m).permission = { policy: { resource: "x", action: "y" } }))).toMatch(
      /no policy/
    );
    expect(with_((m) => (op(m).output = { flow: "sse", schema: {} }))).toMatch(/streaming/);
    expect(with_((m) => (op(m).input = { format: "multipart" }))).toMatch(/uploads/);
    expect(with_((m) => (op(m).output = { status: 201 }))).toMatch(/output\.schema is required/);
    expect(with_((m) => (op(m).output = { schema: { $ref: "#/schemas/Nope" } }))).toMatch(
      /unknown schema reference/
    );
    expect(with_((m) => (op(m).access = "admin"))).toMatch(/access/);
    expect(with_((m) => m.operations.push({ ...m.operations[0]! }))).toMatch(/declared twice/);
    expect(
      with_((m) => ((m.schemas as Record<string, unknown>).Invoice = { $ref: "#/schemas/Invoice" }))
    ).toMatch(/too deeply/);
  });
});

describe("remote kon: the core decides before the service hears of it", () => {
  it("does not call the service without a session, without the scope, or with a bad body", async () => {
    const { sent, fetch } = service({ status: 200, body: { data: { number: "1", total: 1 } } });
    const good = { clientId: "c1", total: 10 };

    expect((await appWith(fetch).request("/", post(good))).status).toBe(401);
    expect((await appWith(fetch, agent(["media:read"])).request("/", post(good))).status).toBe(403);
    expect(
      (
        await appWith(fetch, agent(["billing:write", "!invoices:create-invoice"])).request(
          "/",
          post(good)
        )
      ).status
    ).toBe(403);

    const invalid = await appWith(fetch, agent(["billing:write"])).request(
      "/",
      post({ clientId: "", total: "ten", extra: true })
    );
    expect(invalid.status).toBe(422);
    const badParam = await appWith(fetch).request("/rates/EURO");
    expect(badParam.status).toBe(422);

    expect(sent).toEqual([]);
  });
});

describe("remote kon: the call", () => {
  it("signs the timestamp and the exact bytes, and says who is asking", async () => {
    const { sent, fetch } = service({ status: 200, body: { data: { number: "A-1", total: 10 } } });
    const res = await appWith(fetch, agent(["billing:write"])).request(
      "/",
      post({ clientId: "c1", total: 10 }, { "idempotency-key": "key-123" })
    );
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ number: "A-1", total: 10 });

    expect(sent).toHaveLength(1);
    const call = sent[0]!;
    expect(call.url).toBe("https://invoices.example.test/kitsuden/operations/create-invoice");
    expect(call.timeoutMs).toBe(5000);
    const timestamp = String(NOW / 1000);
    expect(call.headers["x-kitsuden-timestamp"]).toBe(timestamp);
    expect(call.headers["x-kitsuden-signature"]).toBe(
      `sha256=${createHmac("sha256", SECRET).update(`${timestamp}.${call.body}`).digest("hex")}`
    );
    expect(call.headers["x-kitsuden-signature"]).toBe(
      remoteSignature(SECRET, timestamp, call.body)
    );
    expect(call.headers["x-kitsuden-delivery"]).toBe("key-123");
    expect(JSON.parse(call.body)).toEqual({
      operation: "create-invoice",
      input: { params: {}, query: {}, body: { clientId: "c1", total: 10 } },
      caller: { kind: "agent", id: "a1", role: "agent", scopes: ["billing:write"] },
      requestId: null,
    });
    // Nothing of the caller's credentials travels.
    expect(call.body).not.toMatch(/cookie|authorization|token/i);
  });

  it("serves a public operation to anyone, as anonymous, with a fresh delivery id", async () => {
    const { sent, fetch } = service({ status: 200, body: { data: { rate: 1.1 } } });
    const res = await appWith(fetch).request("/rates/EUR");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ rate: 1.1 });
    const body = JSON.parse(sent[0]!.body);
    expect(body.caller).toEqual({ kind: "anonymous", id: null, role: null, scopes: [] });
    expect(body.input.params).toEqual({ currency: "EUR" });
    expect(sent[0]!.headers["x-kitsuden-delivery"]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("says a person is a user", async () => {
    const { sent, fetch } = service({ status: 200, body: { data: { rate: 2 } } });
    await appWith(fetch, person).request("/rates/USD");
    expect(JSON.parse(sent[0]!.body).caller).toEqual({
      kind: "user",
      id: "u1",
      role: "editor",
      scopes: [],
    });
  });
});

describe("remote kon: what the service answers", () => {
  const ask = async (answer: { status: number; body: unknown } | Error) => {
    const res = await appWith(service(answer).fetch).request("/rates/EUR");
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  it("is a 502 when it does not match the declared output", async () => {
    for (const data of [{ rate: "high" }, { rate: 1, secret: "leak" }, null, []]) {
      const { status, body } = await ask({ status: 200, body: { data } });
      expect(status).toBe(502);
      expect(JSON.stringify(body)).toContain("KITSUDEN_E_BAD_GATEWAY");
      expect(JSON.stringify(body)).not.toContain("leak");
    }
  });

  it("is a 502 for no data, no JSON, a 5xx, a redirect, a timeout", async () => {
    expect((await ask({ status: 200, body: { rate: 1 } })).status).toBe(502);
    expect((await ask({ status: 200, body: "<html>" })).status).toBe(502);
    expect(
      (await ask({ status: 500, body: { error: { code: "X", message: "boom" } } })).status
    ).toBe(502);
    expect((await ask({ status: 302, body: "" })).status).toBe(502);
    const down = await ask(new Error("connect ECONNREFUSED 10.0.0.7:8443"));
    expect(down.status).toBe(502);
    // Where the service lives is not the caller's to know.
    expect(JSON.stringify(down.body)).not.toContain("10.0.0.7");
  });

  it("lets the service decide 400, 404, 409 and 422, and nothing else", async () => {
    const notFound = await ask({
      status: 404,
      body: { error: { code: "KITSUDEN_E_NOT_FOUND", message: "No such currency" } },
    });
    expect(notFound.status).toBe(404);
    expect(JSON.stringify(notFound.body)).toContain("No such currency");

    for (const [status, code] of [
      [401, "KITSUDEN_E_UNAUTHENTICATED"],
      [403, "KITSUDEN_E_FORBIDDEN"],
      [429, "KITSUDEN_E_RATE_LIMITED"],
      // A status with another status' code.
      [404, "KITSUDEN_E_FORBIDDEN"],
    ] as const) {
      expect((await ask({ status, body: { error: { code, message: "x" } } })).status).toBe(502);
    }
  });
});

describe("remote kon: the transport", () => {
  it("asks for an internal target only when the host is allowed", async () => {
    const pinned = vi.fn(async () => new Response("{}"));
    const fetch = remoteKonFetch(pinned as never, (host) => host === "kon.internal.test");
    const init = { method: "POST" as const, headers: {}, body: "{}", timeoutMs: 1000 };
    await fetch("https://kon.internal.test/operations/x", init);
    await fetch("https://elsewhere.example.test/operations/x", init);
    expect(pinned.mock.calls.map((call) => (call as unknown[])[1])).toEqual([
      { ...init, allowInternal: true },
      { ...init, allowInternal: false },
    ]);
  });
});

const passes = async (_c: Context, next: Next) => next();

describe("remote kon: against a real HTTP service", () => {
  it("the service verifies the signature over the bytes it received, and the answer is served", async () => {
    const seen: { path?: string; valid?: boolean } = {};
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        const timestamp = String(req.headers["x-kitsuden-timestamp"]);
        seen.path = req.url;
        seen.valid =
          req.headers["x-kitsuden-signature"] === remoteSignature(SECRET, timestamp, raw) &&
          Math.abs(Date.now() / 1000 - Number(timestamp)) < 300;
        res.writeHead(seen.valid ? 200 : 401, { "content-type": "application/json" });
        res.end(JSON.stringify(seen.valid ? { data: { rate: 1.25 } } : { error: "bad signature" }));
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const port = (server.address() as AddressInfo).port;
      const m = manifest();
      m.remote.url = `http://127.0.0.1:${port}/kitsuden`;
      const build = (mayReachInternal: boolean, secret = SECRET) => {
        const def = remoteKonDefinition(m, {
          secret,
          fetch: remoteKonFetch(pinnedFetch as never, () => mayReachInternal),
        });
        const app = new Hono();
        app.route(
          "/",
          def.createRouter({
            logger: console,
            auth: { requireAuth: passes, optionalAuth: passes },
          } as unknown as KonContext) as never
        );
        return app;
      };

      const ok = await build(true).request("/rates/EUR");
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({ rate: 1.25 });
      expect(seen).toEqual({ path: "/kitsuden/operations/get-rate", valid: true });

      // Another secret: the service refuses, and that is a 502, not the service's 401.
      expect((await build(true, "x".repeat(40)).request("/rates/EUR")).status).toBe(502);

      // An internal address that nobody allowed: the call is not made at all.
      seen.path = undefined;
      expect((await build(false).request("/rates/EUR")).status).toBe(502);
      expect(seen.path).toBeUndefined();
    } finally {
      await new Promise((done) => server.close(done));
    }
  });
});
