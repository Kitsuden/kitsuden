/**
 * The public address of a `webhook_in` action (docs/automation.md, "Incoming webhooks")
 * ============================================================================
 *
 *   POST /api/hooks/:slug
 *
 * An outside service calls it; the action's own `authType` (an HMAC signature over the raw body,
 * or a bearer token) is the authentication, so the operation is public. What happens, and in
 * which order, is in `lib/actions/inbound-webhook.ts`.
 *
 * It answers 202 as soon as the delivery is recorded. The actions that listen to
 * `webhook:<slug>` run afterwards: a provider waits a few seconds at most and retries on
 * anything but a 2xx, and a retry of work already started would run it twice.
 */
import { defineOperation } from "@kitsuden/shared";
import { z } from "zod";

// Deep imports, not the facade: the facade reaches the loader, which reaches the routes.
import { AppError } from "../../../../packages/engine/src/errors";
import { operationsRouter, type AnyOperation } from "../../../../packages/engine/src/operations";
import { dispatchEvent, executeAction, getActionBySlug } from "../lib/actions";
import { deliveryMemory } from "../lib/actions/delivery-memory";
import { MAX_INBOUND_WEBHOOK_BYTES, receiveInboundWebhook } from "../lib/actions/inbound-webhook";
import { registerCoreOperations } from "../lib/core-operations";
import { defaultStores } from "../lib/idempotency-stores";
import { logger } from "../lib/logger";
import { requireAuth, optionalAuth } from "../middleware/auth";

export const INBOUND_WEBHOOKS_KON = "kon-hooks";
export const INBOUND_WEBHOOKS_ROUTE = "/api/hooks";

const deliveries = deliveryMemory(defaultStores);

const inboundWebhookOperations: AnyOperation[] = [
  defineOperation({
    id: "receive-webhook",
    method: "POST",
    route: "/:slug",
    summary: "Receive a webhook from an outside service",
    description:
      "The public address of a `webhook_in` action, named by its slug. The action's own authentication (an HMAC-SHA256 signature over the raw body, or a bearer token) is checked first; a request that fails it is refused with 401 and leaves no trace on the action. Then the delivery is recorded without its credential headers and every action that listens to the event `webhook:<slug>` runs. A delivery the provider repeats (same delivery id header) is answered 202 with `duplicate: true` and runs nothing; 409 while the first copy is still being recorded. 404 for a slug that is not an active `webhook_in` action, 413 above 1 MB.",
    access: "public",
    // WITHOUT `body`: the signature covers the exact bytes the sender wrote, and the SDK must not
    // read or re-serialize them first.
    input: { params: z.object({ slug: z.string() }) },
    output: {
      status: 202,
      schema: z.object({ received: z.literal(true), duplicate: z.boolean().optional() }),
    },
    errors: [
      "KITSUDEN_E_NOT_FOUND",
      "KITSUDEN_E_UNAUTHENTICATED",
      "KITSUDEN_E_PAYLOAD_TOO_LARGE",
      "KITSUDEN_E_CONFLICT",
    ],
    mcp: { exclude: "Called by an outside service with a signed raw body, never by an agent" },
    handle: async ({ params }, { c }) => {
      const slug = (params as { slug: string }).slug;

      const declared = Number(c.req.header("content-length") ?? "0");
      if (declared > MAX_INBOUND_WEBHOOK_BYTES) return c.json({ error: "Payload too large" }, 413);

      const rawBody = await c.req.text();
      const headers: Record<string, string> = {};
      c.req.raw.headers.forEach((value, name) => (headers[name.toLowerCase()] = value));

      const query: Record<string, string> = {};
      for (const [name, value] of Object.entries(c.req.query())) {
        if (typeof value === "string") query[name] = value;
      }

      const outcome = await receiveInboundWebhook(
        {
          findBySlug: getActionBySlug,
          execute: executeAction,
          dispatch: dispatchEvent,
          deliveries,
          warn: (message, detail) => logger.warn(detail, message),
        },
        {
          slug,
          method: c.req.method,
          path: c.req.path,
          headers,
          query,
          rawBody,
        }
      );

      switch (outcome.status) {
        case "accepted":
          return { received: true as const };
        case "duplicate":
          return { received: true as const, duplicate: true };
        case "in_progress":
          // Not a 2xx on purpose: if the first copy fails, the provider must send it again.
          throw AppError.conflict("This delivery is being processed");
        case "too_large":
          return c.json({ error: "Payload too large" }, 413);
        case "unauthorized":
          // Logged: a run of these is someone guessing, or a provider with an old secret.
          logger.warn({ slug }, "[Hooks] incoming webhook refused: signature or token not valid");
          throw AppError.unauthenticated("The signature or token is not valid");
        case "failed":
          logger.error({ slug, error: outcome.error }, "[Hooks] incoming webhook not recorded");
          throw AppError.internal("The webhook could not be recorded");
        default:
          throw AppError.notFound("Webhook not found");
      }
    },
  }),
];

export const inboundWebhooksKon = {
  id: INBOUND_WEBHOOKS_KON,
  name: "Incoming webhooks",
  version: "1.0.0",
  mountPath: INBOUND_WEBHOOKS_ROUTE,
  operations: inboundWebhookOperations,
};

registerCoreOperations({
  konId: INBOUND_WEBHOOKS_KON,
  mountPath: INBOUND_WEBHOOKS_ROUTE,
  description:
    "The public address where an outside service delivers a webhook to a `webhook_in` action.",
  operations: inboundWebhookOperations,
});

const context = { auth: { requireAuth, optionalAuth } } as never;
export const inboundWebhookRoutes = operationsRouter(
  INBOUND_WEBHOOKS_KON,
  inboundWebhookOperations,
  context
);
