/**
 * Webhook In Action Handler
 *
 * Handles incoming webhook requests.
 * Validates signatures, parses requests, and executes associated actions.
 */

import { createHash, createHmac, timingSafeEqual } from "crypto";

import type { Action, ActionContext, ActionResult } from "../types";

export interface WebhookInRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
  /**
   * The body exactly as it arrived. The HMAC is computed over these bytes: re-serializing a parsed body
   * changes key order, spacing and escapes, so a sender's valid signature failed, and two different
   * bodies could share one serialization.
   */
  rawBody?: string;
}

/**
 * How an `hmac` action's signature is laid out. Providers agree on HMAC-SHA256 and on little else.
 *
 * - `body` (default): the hex HMAC of the raw body in `X-Signature`, `X-Hub-Signature-256` or
 *   `X-Kitsuden-Signature`, with or without a `sha256=` prefix. GitHub and most others.
 * - `stripe`: `Stripe-Signature: t=<unix seconds>,v1=<hex>`; the HMAC covers `<t>.<raw body>`.
 * - `standard-webhooks`: the `webhook-id`, `webhook-timestamp` and `webhook-signature` headers of
 *   standardwebhooks.com (Svix and the services built on it); the HMAC, in base64, covers
 *   `<id>.<timestamp>.<raw body>` and the secret is `whsec_<base64 key>`.
 *
 * The last two sign a timestamp: a delivery older or newer than the tolerance is refused, so a
 * captured request cannot be sent again later.
 */
export const WEBHOOK_SIGNATURE_SCHEMES = ["body", "stripe", "standard-webhooks"] as const;
export type WebhookSignatureScheme = (typeof WEBHOOK_SIGNATURE_SCHEMES)[number];

/** Five minutes, what both timestamped schemes recommend. */
export const WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS = 300;

interface WebhookInConfig {
  authType?: "none" | "hmac" | "bearer";
  secret?: string;
  signatureScheme?: WebhookSignatureScheme;
}

/**
 * `config` of a `webhook_in` action: the authentication is chosen on purpose, and a signature or a token
 * has something to be checked against. Without this an action could be saved that accepts anyone.
 */
export function webhookInConfigProblem(config: unknown): string | null {
  const c = (config ?? {}) as { authType?: unknown; secret?: unknown };
  if (c.authType !== "none" && c.authType !== "hmac" && c.authType !== "bearer") {
    return 'config.authType is required for webhook_in actions: "hmac", "bearer" or "none"';
  }
  if (c.authType !== "none" && (typeof c.secret !== "string" || c.secret.length < 16)) {
    return `config.secret (16 characters or more) is required with authType "${c.authType}"`;
  }
  const scheme = (c as { signatureScheme?: unknown }).signatureScheme;
  if (scheme !== undefined) {
    if (c.authType !== "hmac") return 'config.signatureScheme only applies to authType "hmac"';
    if (!WEBHOOK_SIGNATURE_SCHEMES.includes(scheme as WebhookSignatureScheme)) {
      return `config.signatureScheme must be one of: ${WEBHOOK_SIGNATURE_SCHEMES.join(", ")}`;
    }
  }
  return null;
}

export async function executeWebhookInAction(
  action: Action,
  context: ActionContext,

  _webhookRequest: WebhookInRequest,
  options: { verified?: boolean } = {}
): Promise<ActionResult> {
  const startTime = Date.now();

  const config = action.config as WebhookInConfig;

  // Authentication is not optional by omission: an action without `authType` used to accept any
  // request. Only an explicit `authType: "none"` takes unauthenticated requests.
  if (config.authType !== "none" && config.authType !== "hmac" && config.authType !== "bearer") {
    return {
      success: false,
      error:
        'The webhook has no authentication: set authType to "hmac" or "bearer" (or "none" on purpose)',
      durationMs: Date.now() - startTime,
    };
  }

  // `verified`: the public route (routes/inbound-webhooks.ts) already checked the signature over
  // the raw bytes, and what reaches here no longer carries the credential headers.
  if (!options.verified && config.authType === "hmac") {
    const isValid = validateHmacSignature(_webhookRequest, config);
    if (!isValid) {
      return {
        success: false,
        error: "Invalid signature",
        durationMs: Date.now() - startTime,
      };
    }
  }

  if (!options.verified && config.authType === "bearer") {
    const isValid = validateBearerToken(_webhookRequest, { secret: config.secret });
    if (!isValid) {
      return {
        success: false,
        error: "Invalid authorization",
        durationMs: Date.now() - startTime,
      };
    }
  }

  // For incoming webhooks, we just validate and store the request
  // The actual processing is done by the event system or can trigger other actions
  return {
    success: true,
    result: {
      received: true,
      event: context.event,
      timestamp: new Date().toISOString(),
    },
    durationMs: Date.now() - startTime,
  };
}

/**
 * Whether a request passes the authentication an action's `config` asks for. A config with no
 * (or an unknown) `authType` passes nothing: only an explicit `"none"` takes anyone.
 */
export function webhookInAuthorized(
  config: unknown,
  request: WebhookInRequest,
  now: number = Date.now()
): boolean {
  const c = (config ?? {}) as WebhookInConfig;
  if (c.authType === "none") return true;
  if (c.authType === "hmac") return validateHmacSignature(request, c, now);
  if (c.authType === "bearer") return validateBearerToken(request, { secret: c.secret });
  return false;
}

/** The bytes that were signed, never a re-serialization of the parsed body (see `rawBody`). */
function signedBody(request: WebhookInRequest): string | null {
  if (typeof request.rawBody === "string") return request.rawBody;
  return typeof request.body === "string" ? request.body : null;
}

/** Constant time, and `false` for anything that is not the same number of bytes. */
function sameBytes(provided: Buffer, expected: Buffer): boolean {
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

/** Unix seconds within the tolerance of `now`. Only digits: `Number("1e9")` is not a timestamp. */
function freshTimestamp(value: string | undefined, now: number): boolean {
  if (!value || !/^\d{1,12}$/.test(value)) return false;
  return Math.abs(now / 1000 - Number(value)) <= WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS;
}

function validateHmacSignature(
  request: WebhookInRequest,
  config: { secret?: string; signatureScheme?: WebhookSignatureScheme },
  now: number = Date.now()
): boolean {
  // `authType: "hmac"` with no secret used to accept any request: an action
  // that asks for a signature and has nothing to check it against refuses
  // (security review 2026-11-03).
  if (!config.secret) return false;

  const body = signedBody(request);
  if (body === null) return false;

  if (config.signatureScheme === "stripe") {
    return validStripeSignature(request.headers["stripe-signature"], body, config.secret, now);
  }
  if (config.signatureScheme === "standard-webhooks") {
    return validStandardSignature(request.headers, body, config.secret, now);
  }
  // An unknown scheme is not the default one: a typo must not quietly weaken the check.
  if (config.signatureScheme !== undefined && config.signatureScheme !== "body") return false;

  const signatureHeader =
    request.headers["x-signature"] ||
    request.headers["x-hub-signature-256"] ||
    request.headers["x-kitsuden-signature"];

  if (!signatureHeader) return false;

  const expected = createHmac("sha256", config.secret).update(body).digest();

  // Extract signature from header (format: "sha256=abc123" or just "abc123")
  const provided = signatureHeader.includes("=") ? signatureHeader.split("=")[1] : signatureHeader;

  return sameBytes(Buffer.from(provided ?? "", "hex"), expected);
}

/** `t=1700000000,v1=<hex>[,v1=<hex>…]`: several `v1` while the provider rotates a secret. */
function validStripeSignature(
  header: string | undefined,
  body: string,
  secret: string,
  now: number
): boolean {
  if (!header) return false;
  let timestamp: string | undefined;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const at = part.indexOf("=");
    if (at < 0) continue;
    const name = part.slice(0, at).trim();
    const value = part.slice(at + 1).trim();
    if (name === "t") timestamp = value;
    else if (name === "v1") signatures.push(value);
  }
  if (!freshTimestamp(timestamp, now)) return false;

  const expected = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest();
  // Every candidate is compared: stopping at the first match would time the position.
  let valid = false;
  for (const signature of signatures) {
    if (sameBytes(Buffer.from(signature, "hex"), expected)) valid = true;
  }
  return valid;
}

/** standardwebhooks.com: `webhook-signature: v1,<base64>[ v1,<base64>…]`. */
function validStandardSignature(
  headers: Record<string, string>,
  body: string,
  secret: string,
  now: number
): boolean {
  const id = headers["webhook-id"];
  const timestamp = headers["webhook-timestamp"];
  const header = headers["webhook-signature"];
  if (!id || !header || !freshTimestamp(timestamp, now)) return false;

  // The key is the base64 after `whsec_`. A secret without the prefix is used as written.
  const key = secret.startsWith("whsec_")
    ? Buffer.from(secret.slice("whsec_".length), "base64")
    : Buffer.from(secret, "utf8");
  if (key.length === 0) return false;

  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest();
  let valid = false;
  for (const candidate of header.split(" ")) {
    const [version, signature] = candidate.split(",");
    if (version !== "v1" || !signature) continue;
    if (sameBytes(Buffer.from(signature, "base64"), expected)) valid = true;
  }
  return valid;
}

export function validateBearerToken(
  request: WebhookInRequest,
  config: { secret?: string }
): boolean {
  // No secret to compare against: refused, like an HMAC action without one (it used to accept anyone).
  if (!config.secret) return false;

  const authHeader = request.headers["authorization"] || "";
  const token = authHeader.replace("Bearer ", "").trim();

  // In constant time, like the HMAC signature above: `===` stops at the
  // first differing character and the response time gives away the prefix.
  // The HASHES are compared so that the length does not leak either.
  const a = createHash("sha256").update(token).digest();
  const b = createHash("sha256").update(config.secret).digest();
  return timingSafeEqual(a, b);
}
