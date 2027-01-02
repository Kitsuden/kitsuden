/**
 * A remote kon: its operations are declared in kon.json, its code runs elsewhere
 * ============================================================================
 *
 * docs/plans/remote-kons.md. A kon is normally TypeScript loaded into this process. A remote kon
 * is a `kon.json` with `"kitsuden": { "runtime": "remote" }`: it declares its operations as DATA
 * (JSON Schema where a local kon has zod), and the core builds ordinary operations from them.
 * Everything that makes an operation safe stays here and happens before the kon hears of the
 * request: authentication, scopes, denies, the kon's gates, input validation, approval, quotas,
 * idempotency, audit. Only `handle` moves: it becomes one signed POST to the kon's service.
 *
 * WHAT THE KON'S SERVICE CAN REACH. Nothing. It gets the validated input and who is asking; it
 * gets no database connection, no environment and, in this first version, no credential to call
 * the API back (the per-call token of the plan is not built). None of its code is imported: a
 * package that says `runtime: "remote"` and ships an `index.ts` has that file ignored.
 *
 * The call:
 *
 *   POST <remote.url>/operations/<operation id>
 *   X-Kitsuden-Timestamp: <unix seconds>
 *   X-Kitsuden-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<raw body>">
 *   X-Kitsuden-Delivery:  <the caller's Idempotency-Key, or a fresh id>
 *
 *   { "operation", "input": { "params", "query", "body" }, "caller", "requestId" }
 *
 * The service answers 2xx `{ "data": … }`, checked against the declared output schema, or an
 * error `{ "error": { "code": "KITSUDEN_E_…", "message" } }` with one of the statuses a handler
 * may decide (400, 404, 409, 422). Anything else (a timeout, a 5xx, a body that is not that, data
 * that does not match) is a 502: the fault is the service's, and the caller may retry.
 *
 * The secret is not in the manifest: `KITSUDEN_REMOTE_KON_SECRET_<SHORT_ID>` in the API's
 * environment (`kon-invoices` → `KITSUDEN_REMOTE_KON_SECRET_INVOICES`). Without it the kon does
 * not load.
 */
import { createHmac, randomUUID } from "node:crypto";

import { defineOperation, type KonDefinition } from "@kitsuden/shared";
import { z } from "zod";

// Deep imports, not the facade: the facade reaches the loader, which imports this file.
import { AppError } from "../../../../packages/engine/src/errors";
import { operationsRouter, type AnyOperation } from "../../../../packages/engine/src/operations";

export const REMOTE_KON_MAX_TIMEOUT_MS = 30_000;
export const REMOTE_KON_DEFAULT_TIMEOUT_MS = 10_000;
const MAX_OPERATIONS = 200;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

const KON_ID = /^kon-[a-z0-9]+(-[a-z0-9]+)*$/;
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const ACCESS = ["public", "session", "optional"] as const;
/** The statuses a handler may decide. Everything else from the service is the service failing. */
const HANDLER_ERRORS: Record<number, { code: string; make: (message: string) => AppError }> = {
  400: { code: "KITSUDEN_E_BAD_REQUEST", make: (m) => AppError.badRequest(m) },
  404: { code: "KITSUDEN_E_NOT_FOUND", make: (m) => AppError.notFound(m) },
  409: { code: "KITSUDEN_E_CONFLICT", make: (m) => AppError.conflict(m) },
  422: { code: "KITSUDEN_E_VALIDATION", make: (m) => AppError.validation(m) },
};

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export { isRemoteKonManifest } from "./installed-kons";

/** `kon-invoices` → `KITSUDEN_REMOTE_KON_SECRET_INVOICES`. */
export function remoteKonSecretVariable(konId: string): string {
  return `KITSUDEN_REMOTE_KON_SECRET_${konId.replace(/^kon-/, "").replaceAll("-", "_").toUpperCase()}`;
}

/**
 * A declared schema with its `#/schemas/<Name>` references written out. Depth-bounded: a schema
 * that refers to itself is refused rather than followed for ever.
 */
function inlined(schema: unknown, schemas: Json, depth = 0): unknown {
  if (depth > 24) throw new Error("schemas refer to each other too deeply (a cycle?)");
  if (Array.isArray(schema)) return schema.map((item) => inlined(item, schemas, depth + 1));
  if (!isObject(schema)) return schema;
  if (typeof schema.$ref === "string") {
    const name = /^#\/schemas\/([A-Za-z0-9_.-]+)$/.exec(schema.$ref)?.[1];
    if (!name || !(name in schemas)) throw new Error(`unknown schema reference "${schema.$ref}"`);
    return inlined(schemas[name], schemas, depth + 1);
  }
  const out: Json = {};
  for (const [key, value] of Object.entries(schema)) out[key] = inlined(value, schemas, depth + 1);
  return out;
}

function zodFrom(schema: unknown, schemas: Json, where: string): z.ZodType {
  try {
    return z.fromJSONSchema(inlined(schema, schemas) as never) as z.ZodType;
  } catch (error) {
    throw new Error(`${where}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Why a manifest cannot be mounted as a remote kon, or `null`. Nothing is built on a problem. */
export function remoteKonProblem(manifest: unknown): string | null {
  if (!isObject(manifest)) return "kon.json is not an object";
  if (typeof manifest.id !== "string" || !KON_ID.test(manifest.id)) return "id is not a kon id";
  const remote = manifest.remote;
  if (!isObject(remote)) return '"remote" is required: { "url": "https://…" }';
  let url: URL;
  try {
    url = new URL(String(remote.url));
  } catch {
    return "remote.url is not a URL";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "remote.url must be http(s)";
  if (url.username || url.password) return "remote.url must not carry credentials";
  if (url.search || url.hash) return "remote.url must not carry a query or a fragment";
  if (remote.timeoutMs !== undefined) {
    const t = remote.timeoutMs;
    if (typeof t !== "number" || !Number.isInteger(t) || t < 100 || t > REMOTE_KON_MAX_TIMEOUT_MS) {
      return `remote.timeoutMs must be a whole number from 100 to ${REMOTE_KON_MAX_TIMEOUT_MS}`;
    }
  }
  const operations = manifest.operations;
  if (!Array.isArray(operations) || operations.length === 0) {
    return '"operations" must list at least one operation';
  }
  if (operations.length > MAX_OPERATIONS) return `at most ${MAX_OPERATIONS} operations`;
  const schemas = manifest.schemas ?? {};
  if (!isObject(schemas)) return '"schemas" must be an object';
  const seen = new Set<string>();
  for (const op of operations) {
    if (!isObject(op) || typeof op.id !== "string") return "every operation needs an id";
    const where = `operation '${op.id}'`;
    if (seen.has(op.id)) return `${where}: declared twice`;
    seen.add(op.id);
    if (!METHODS.includes(op.method as never))
      return `${where}: method must be ${METHODS.join(", ")}`;
    if (typeof op.route !== "string" || !op.route.startsWith("/")) {
      return `${where}: route starts with "/"`;
    }
    if (!ACCESS.includes(op.access as never))
      return `${where}: access must be ${ACCESS.join(", ")}`;
    // A policy is code, and a remote kon's code is elsewhere: scopes and roles decide here.
    if (isObject(op.permission) && "policy" in op.permission) {
      return `${where}: a remote kon has no policy; use permission.scopes or permission.roles`;
    }
    if (isObject(op.output) && op.output.flow) return `${where}: streaming output is not supported`;
    if (isObject(op.input) && op.input.format === "multipart") {
      return `${where}: uploads are not supported`;
    }
    if (!isObject(op.output) || op.output.schema === undefined) {
      return `${where}: output.schema is required (what the service answers is checked against it)`;
    }
    try {
      zodFrom(op.output.schema, schemas, `${where}: output.schema`);
      for (const part of ["params", "query", "body"] as const) {
        const declared = isObject(op.input) ? op.input[part] : undefined;
        if (declared !== undefined) zodFrom(declared, schemas, `${where}: input.${part}`);
      }
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }
  return null;
}

export interface RemoteCaller {
  kind: "user" | "agent" | "anonymous";
  id: string | null;
  role: string | null;
  scopes: string[];
}

export interface RemoteCall {
  url: string;
  secret: string;
  timeoutMs: number;
  operation: string;
  input: { params: unknown; query: unknown; body: unknown };
  caller: RemoteCaller;
  requestId: string | null;
  /** The caller's `Idempotency-Key`, so the service can tell a retry. */
  delivery: string | null;
}

export type RemoteFetch = (
  url: string,
  init: { method: "POST"; headers: Record<string, string>; body: string; timeoutMs: number }
) => Promise<{ status: number; text(): Promise<string> }>;

export function remoteSignature(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

/**
 * The service failed, not the caller and not this server. Answered as a 502 with its own code by
 * `handle` below: an `AppError` has no code for it, and its `INTERNAL` would be published as a 500's.
 */
export class RemoteKonFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RemoteKonFailure";
  }
}
const badGateway = (message: string) => new RemoteKonFailure(message);

function badGatewayResponse(message: string): Response {
  return new Response(JSON.stringify({ error: message, code: "KITSUDEN_E_BAD_GATEWAY", message }), {
    status: 502,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

/**
 * One signed call. Returns the service's `data`, unvalidated (the caller checks it against the
 * operation's schema). Throws the handler's own error when the service answered one it may
 * decide, and a 502 for everything else.
 */
export async function callRemoteKon(
  call: RemoteCall,
  fetchImpl: RemoteFetch,
  now: () => number = Date.now
): Promise<unknown> {
  const body = JSON.stringify({
    operation: call.operation,
    input: call.input,
    caller: call.caller,
    requestId: call.requestId,
  });
  const timestamp = String(Math.floor(now() / 1000));
  let status: number;
  let text: string;
  try {
    const response = await fetchImpl(
      `${call.url.replace(/\/+$/, "")}/operations/${encodeURIComponent(call.operation)}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "x-kitsuden-timestamp": timestamp,
          "x-kitsuden-signature": remoteSignature(call.secret, timestamp, body),
          "x-kitsuden-delivery": call.delivery ?? randomUUID(),
        },
        body,
        timeoutMs: call.timeoutMs,
      }
    );
    status = response.status;
    text = await response.text();
  } catch {
    // The reason stays in the log of whoever wraps this: it may name an internal address.
    throw badGateway("The kon's service did not answer");
  }
  if (Buffer.byteLength(text, "utf8") > MAX_RESPONSE_BYTES) {
    throw badGateway("The kon's service answered more than it may");
  }
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    throw badGateway("The kon's service did not answer JSON");
  }
  if (status >= 200 && status < 300) {
    if (!isObject(parsed) || !("data" in parsed)) {
      throw badGateway('The kon\'s service answered without "data"');
    }
    return parsed.data;
  }
  const decided = HANDLER_ERRORS[status];
  const error = isObject(parsed) && isObject(parsed.error) ? parsed.error : null;
  if (decided && error && error.code === decided.code && typeof error.message === "string") {
    throw decided.make(error.message.slice(0, 500));
  }
  throw badGateway(`The kon's service failed (${status})`);
}

export interface RemoteKonDeps {
  secret: string;
  fetch: RemoteFetch;
  now?: () => number;
}

function callerOf(user: unknown): RemoteCaller {
  if (!isObject(user) || user.id === undefined || user.id === null || user.id === "") {
    return { kind: "anonymous", id: null, role: null, scopes: [] };
  }
  const scopes = Array.isArray(user.scopes)
    ? user.scopes.filter((scope): scope is string => typeof scope === "string")
    : [];
  return {
    kind: Array.isArray(user.scopes) || user.type === "agent" ? "agent" : "user",
    id: String(user.id),
    role: typeof user.role === "string" ? user.role : null,
    scopes,
  };
}

/** The operations of a remote kon, each with a `handle` that forwards. */
export function remoteKonOperations(manifest: Json, deps: RemoteKonDeps): AnyOperation[] {
  const problem = remoteKonProblem(manifest);
  if (problem) throw new Error(`${String(manifest.id)}: ${problem}`);
  const remote = manifest.remote as Json;
  const schemas = (manifest.schemas ?? {}) as Json;
  const timeoutMs =
    typeof remote.timeoutMs === "number" ? remote.timeoutMs : REMOTE_KON_DEFAULT_TIMEOUT_MS;

  return (manifest.operations as Json[]).map((declared) => {
    const id = declared.id as string;
    const where = `operation '${id}'`;
    const declaredInput = (isObject(declared.input) ? declared.input : {}) as Json;
    const input: Json = {};
    for (const part of ["params", "query", "body"] as const) {
      if (declaredInput[part] !== undefined) {
        input[part] = zodFrom(declaredInput[part], schemas, `${where}: input.${part}`);
      }
    }
    const declaredOutput = declared.output as Json;
    const outputSchema = zodFrom(declaredOutput.schema, schemas, `${where}: output.schema`);

    return defineOperation({
      // What an operation may declare without code. `handle` and the schemas are the core's.
      id,
      method: declared.method,
      route: declared.route,
      summary: declared.summary,
      description: declared.description,
      access: declared.access,
      ...(declared.permission !== undefined ? { permission: declared.permission } : {}),
      ...(declared.sensitive !== undefined ? { sensitive: declared.sensitive } : {}),
      ...(declared.idempotent !== undefined ? { idempotent: declared.idempotent } : {}),
      ...(declared.cost !== undefined ? { cost: declared.cost } : {}),
      ...(declared.readOnly !== undefined ? { readOnly: declared.readOnly } : {}),
      ...(declared.tags !== undefined ? { tags: declared.tags } : {}),
      ...(declared.mcp !== undefined ? { mcp: declared.mcp } : {}),
      errors: Array.isArray(declared.errors) ? declared.errors : [],
      // The service is another system: its failures are a 502 the caller may retry.
      upstream: "remote-kon",
      input,
      output: {
        ...(typeof declaredOutput.status === "number" ? { status: declaredOutput.status } : {}),
        schema: outputSchema,
      },
      handle: async (validated: unknown, h: { c: unknown; user: unknown }) => {
        const v = (validated ?? {}) as Json;
        const c = h.c as {
          req: { header(name: string): string | undefined };
          get(key: string): unknown;
        };
        let data: unknown;
        try {
          data = await callRemoteKon(
            {
              url: remote.url as string,
              secret: deps.secret,
              timeoutMs,
              operation: id,
              input: { params: v.params ?? {}, query: v.query ?? {}, body: v.body ?? null },
              caller: callerOf(h.user),
              requestId: (c.get("requestId") as string | undefined) ?? null,
              delivery: c.req.header("idempotency-key") ?? null,
            },
            deps.fetch,
            deps.now
          );
        } catch (error) {
          if (error instanceof RemoteKonFailure) return badGatewayResponse(error.message);
          throw error;
        }
        const checked = outputSchema.safeParse(data);
        if (!checked.success) {
          return badGatewayResponse(
            "The kon's service answered data that does not match its declared output"
          );
        }
        return checked.data;
      },
    } as never) as AnyOperation;
  });
}

/** What the loader mounts: a kon definition with no code of the kon's in it. */
export function remoteKonDefinition(manifest: Json, deps: RemoteKonDeps): KonDefinition {
  const operations = remoteKonOperations(manifest, deps);
  const mount = isObject(manifest.mount) ? manifest.mount.path : undefined;
  return {
    id: manifest.id as string,
    name: typeof manifest.name === "string" ? manifest.name : (manifest.id as string),
    version: typeof manifest.version === "string" ? manifest.version : "0.0.0",
    ...(typeof mount === "string" ? { mountPath: mount } : {}),
    operations,
    createRouter: (ctx: never) => operationsRouter(manifest.id as string, operations, ctx),
  } as unknown as KonDefinition;
}

/**
 * The real transport: the same target check as an outgoing webhook. A public address, unless the
 * host is in `KITSUDEN_WEBHOOK_ALLOW_INTERNAL`; the connection goes only to the checked addresses.
 */
export function remoteKonFetch(
  pinnedFetch: (
    url: string,
    init: {
      method: string;
      headers: Record<string, string>;
      body: string;
      timeoutMs: number;
      allowInternal: boolean;
    }
  ) => Promise<Response>,
  mayReachInternal: (hostname: string) => boolean
): RemoteFetch {
  return (url, init) =>
    pinnedFetch(url, { ...init, allowInternal: mayReachInternal(new URL(url).hostname) });
}
