/**
 * Receiving a webhook from an outside service
 * ============================================================================
 *
 * A `webhook_in` action used to be reachable only through `POST /api/actions/:id/execute`: an
 * administrator's route, where the caller wrote the "request" inside its own JSON. A provider
 * (a payment service, a repository host) could never call it. This is what the public route
 * (`routes/inbound-webhooks.ts`, `POST /api/hooks/:slug`) does with a real request.
 *
 * The order is the point:
 *
 *   1. The action is looked up by slug. Unknown, not `webhook_in` or not active: "not found",
 *      the same answer for all three, so the route does not say which hooks exist.
 *   2. The body is bounded BEFORE anything is computed over it.
 *   3. The signature (or the bearer token) is checked over the raw bytes. A request that fails
 *      leaves NO execution and does not count as an error of the action: otherwise ten unsigned
 *      requests from anyone would auto-disable a hook (the engine pauses an action after ten
 *      failures in a row) and fill its history.
 *   4. A delivery the provider already made is answered and dropped (see "Repeated deliveries").
 *   5. Only then is the delivery recorded, WITHOUT the credential headers, and the actions that
 *      listen to `webhook:<slug>` run.
 *
 * Repeated deliveries
 * -------------------
 * A provider sends a delivery again when it did not get a 2xx in time, and the first one may have
 * arrived all the same. Each delivery is remembered by the id the provider gives it
 * (`webhook-id`, `X-GitHub-Delivery`… or the header named in `config.deliveryIdHeader`); the
 * second one is answered 202 and nothing runs. Without an id there is nothing to tell a repeat
 * from a second event that happens to have the same body, so nothing is dropped unless the
 * action says `config.dedupe: "body"`. A delivery that fails is forgotten: its retry must run.
 *
 * Those actions are reached with `dispatchEvent` directly, not through the event bus: the bus is
 * heard by every kon, and a provider's payload is for the actions an administrator wrote.
 *
 * No database or HTTP here: the route passes them in, so this is tested without either.
 */
import { createHash } from "crypto";

import { webhookInAuthorized } from "./handlers/webhook-in-handler";
import type { Action, ActionContext, ActionResult } from "./types";

/** 1 MB, the same bound the payment webhooks use. */
export const MAX_INBOUND_WEBHOOK_BYTES = 1_048_576;

/**
 * The slugs the public route answers for. Stricter than what an action may be saved with: the
 * slug becomes part of an event name, and a path segment an outsider types.
 */
export const INBOUND_WEBHOOK_SLUG = /^[a-z0-9][a-z0-9-]{0,99}$/;

/** Three days: the longest a common provider keeps retrying one delivery. */
export const DELIVERY_MEMORY_MS = 3 * 24 * 60 * 60 * 1000;

/** The headers providers put a delivery's own id in, first match wins. */
const DELIVERY_ID_HEADERS = [
  "webhook-id",
  "svix-id",
  "x-github-delivery",
  "x-gitlab-event-uuid",
  "x-shopify-webhook-id",
  "x-kitsuden-delivery",
];

/**
 * What a delivery is remembered by, or `null` when repeats of it cannot be told apart. Hashed:
 * the id is the sender's text, and the body may be anything.
 */
export function deliveryKey(
  action: Pick<Action, "id" | "config">,
  headers: Record<string, string>,
  rawBody: string
): string | null {
  const config = (action.config ?? {}) as { dedupe?: unknown; deliveryIdHeader?: unknown };
  if (config.dedupe === "off") return null;

  const names =
    typeof config.deliveryIdHeader === "string" && config.deliveryIdHeader.trim()
      ? [config.deliveryIdHeader.trim().toLowerCase()]
      : DELIVERY_ID_HEADERS;
  const id = names.map((name) => headers[name]).find((value) => value);

  const material = id ? `id:${id}` : config.dedupe === "body" ? `body:${rawBody}` : null;
  if (material === null) return null;
  return `hook:${action.id}:${createHash("sha256").update(material).digest("hex")}`;
}

/**
 * The events the rule editor offers for the webhooks that exist: one per active `webhook_in`
 * action whose slug has a public address. The shape of the automation catalog's events.
 */
export function inboundWebhookCatalogEvents(
  hooks: Pick<Action, "name" | "slug" | "type" | "status">[]
): {
  name: string;
  source: string;
  description: string;
  payload: Record<string, string>;
  listeners: string[];
}[] {
  return hooks
    .filter(
      (hook) =>
        hook.type === "webhook_in" &&
        hook.status === "active" &&
        INBOUND_WEBHOOK_SLUG.test(hook.slug)
    )
    .map((hook) => ({
      name: inboundWebhookEvent(hook.slug),
      source: "webhook",
      description: `A delivery arrived at POST /api/hooks/${hook.slug} (${hook.name}) and passed its signature or token check.`,
      payload: {
        slug: "The webhook's slug",
        method: "The HTTP method",
        headers: "The request headers, without the signature, token or cookies",
        query: "The query string, as an object",
        body: "The parsed JSON, or the text as it came",
        receivedAt: "ISO date of the delivery",
      },
      listeners: [],
    }));
}

/** The event the actions listen to: `triggerConfig.eventName` of a code, rule or agent action. */
export function inboundWebhookEvent(slug: string): string {
  return `webhook:${slug}`;
}

/**
 * Headers that authenticate the sender or the session. They are needed to check the request and
 * must not be stored in the execution history nor handed to a rule's placeholders or to code.
 */
const CREDENTIAL_HEADER =
  /^(authorization|proxy-authorization|cookie|set-cookie)$|signature|token|secret|api[-_]?key|password/i;

export function withoutCredentialHeaders(headers: Record<string, string>): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (!CREDENTIAL_HEADER.test(name)) kept[name.toLowerCase()] = value;
  }
  return kept;
}

/** JSON when the sender says so and it parses; otherwise the text as it came. */
function parsedBody(rawBody: string, contentType: string | undefined): unknown {
  if (!rawBody) return null;
  if (contentType && /json/i.test(contentType)) {
    try {
      return JSON.parse(rawBody) as unknown;
    } catch {
      return rawBody;
    }
  }
  return rawBody;
}

export interface InboundWebhookInput {
  slug: string;
  method: string;
  path: string;
  /** As received, lower-case names. */
  headers: Record<string, string>;
  query: Record<string, string>;
  /** The exact bytes, decoded once as UTF-8. */
  rawBody: string;
}

/**
 * The memory of deliveries already taken. `claim` is atomic: of two copies arriving together,
 * one gets `new`. A store that is down THROWS, and the delivery is then processed: running a
 * repeat twice is the lesser harm next to refusing a provider until the store is back.
 */
export interface DeliveryMemory {
  claim(
    key: string,
    ms: number
  ): Promise<{ state: "new"; token: string } | { state: "seen" | "busy" }>;
  /** The delivery was processed: keep it for `ms`. */
  keep(key: string, token: string, ms: number): Promise<void>;
  /** The delivery failed: its retry must be taken. */
  forget(key: string, token: string): Promise<void>;
}

export interface InboundWebhookDeps {
  findBySlug(slug: string): Promise<Action | null>;
  execute(action: Action, context: Partial<ActionContext>): Promise<ActionResult>;
  dispatch(eventName: string, data: Record<string, unknown>): Promise<void>;
  /** Absent: every delivery is processed. */
  deliveries?: DeliveryMemory;
  /** Milliseconds; the clock the signed timestamps are checked against. */
  now?: () => number;
  warn?: (message: string, detail: Record<string, unknown>) => void;
}

export type InboundWebhookOutcome =
  | { status: "accepted" }
  /** Already processed: the provider is told it arrived, and nothing runs again. */
  | { status: "duplicate" }
  /** The same delivery is being processed right now: the provider should retry later. */
  | { status: "in_progress" }
  | { status: "not_found" }
  | { status: "too_large" }
  | { status: "unauthorized" }
  /** Authenticated, but the delivery could not be recorded: the sender should retry. */
  | { status: "failed"; error: string };

export async function receiveInboundWebhook(
  deps: InboundWebhookDeps,
  input: InboundWebhookInput
): Promise<InboundWebhookOutcome> {
  if (!INBOUND_WEBHOOK_SLUG.test(input.slug)) return { status: "not_found" };

  const action = await deps.findBySlug(input.slug);
  if (!action || action.type !== "webhook_in" || action.status !== "active") {
    return { status: "not_found" };
  }

  if (Buffer.byteLength(input.rawBody, "utf8") > MAX_INBOUND_WEBHOOK_BYTES) {
    return { status: "too_large" };
  }

  const body = parsedBody(input.rawBody, input.headers["content-type"]);

  const authorized = webhookInAuthorized(
    action.config,
    {
      method: input.method,
      path: input.path,
      headers: input.headers,
      body,
      rawBody: input.rawBody,
    },
    deps.now?.()
  );
  if (!authorized) return { status: "unauthorized" };

  // After the signature: someone without the secret must not be able to fill the memory, nor to
  // make a real delivery look like a repeat.
  const key = deps.deliveries ? deliveryKey(action, input.headers, input.rawBody) : null;
  let claimed: { key: string; token: string } | null = null;
  if (key && deps.deliveries) {
    try {
      const claim = await deps.deliveries.claim(key, DELIVERY_MEMORY_MS);
      if (claim.state === "seen") return { status: "duplicate" };
      if (claim.state !== "new") return { status: "in_progress" };
      claimed = { key, token: claim.token };
    } catch (error) {
      deps.warn?.("[Hooks] delivery memory unavailable: the delivery is processed unchecked", {
        slug: input.slug,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const settle = async (processed: boolean) => {
    if (!claimed || !deps.deliveries) return;
    try {
      if (processed) await deps.deliveries.keep(claimed.key, claimed.token, DELIVERY_MEMORY_MS);
      else await deps.deliveries.forget(claimed.key, claimed.token);
    } catch (error) {
      deps.warn?.("[Hooks] delivery memory not updated", {
        slug: input.slug,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const headers = withoutCredentialHeaders(input.headers);
  let result: ActionResult;
  try {
    result = await deps.execute(action, {
      trigger: "http",
      requestVerified: true,
      request: { method: input.method, path: input.path, headers, body, query: input.query },
    });
  } catch (error) {
    await settle(false);
    throw error;
  }
  if (!result.success) {
    await settle(false);
    return { status: "failed", error: result.error ?? "unknown" };
  }
  // Recorded: from here a retry would run the listening actions a second time.
  await settle(true);

  await deps.dispatch(inboundWebhookEvent(input.slug), {
    slug: input.slug,
    method: input.method,
    headers,
    query: input.query,
    body,
    receivedAt: new Date().toISOString(),
  });

  return { status: "accepted" };
}
