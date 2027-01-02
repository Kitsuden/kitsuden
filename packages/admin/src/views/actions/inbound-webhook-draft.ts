/**
 * The incoming-webhook dialog's draft, and what it sends
 * ============================================================================
 *
 * An incoming webhook is a stored action of type `webhook_in` (docs/automation.md, "Incoming
 * webhooks"): its slug is its public address, `POST /api/hooks/<slug>`, and the event other
 * actions listen to, `webhook:<slug>`. This file holds what the dialog decides without the
 * network, so it is tested without a browser.
 */

export type InboundAuth = "hmac" | "bearer";
export type InboundScheme = "body" | "stripe" | "standard-webhooks";

export interface InboundWebhookDraft {
  name: string;
  /** Empty: derived from the name. */
  slug: string;
  authType: InboundAuth;
  signatureScheme: InboundScheme;
  secret: string;
}

/** The slugs that have a public address: the API's own rule (lib/actions/inbound-webhook.ts). */
export const INBOUND_SLUG = /^[a-z0-9][a-z0-9-]{0,99}$/;
export const MIN_SECRET_LENGTH = 16;

export function emptyInboundWebhook(secret: string): InboundWebhookDraft {
  return { name: "", slug: "", authType: "hmac", signatureScheme: "body", secret };
}

/** `Billing provider (EU)` → `billing-provider-eu`. */
export function slugFromName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100)
    .replace(/-+$/, "");
}

export function slugOf(draft: InboundWebhookDraft): string {
  return draft.slug.trim() || slugFromName(draft.name);
}

/** 32 random bytes as hex. `fill` is `crypto.getRandomValues` in the panel. */
export function newSecret(fill: (bytes: Uint8Array) => Uint8Array): string {
  return Array.from(fill(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join(
    ""
  );
}

export type InboundProblem = "name" | "slug" | "secret" | "standardSecret";

/** What stops the draft from being saved, or `null`. */
export function inboundProblem(draft: InboundWebhookDraft): InboundProblem | null {
  if (!draft.name.trim()) return "name";
  if (!INBOUND_SLUG.test(slugOf(draft))) return "slug";
  if (draft.secret.length < MIN_SECRET_LENGTH) return "secret";
  // standardwebhooks.com: the key is base64 after the prefix. Anything else signs with other bytes
  // than the provider's, and every delivery would be refused.
  if (
    draft.authType === "hmac" &&
    draft.signatureScheme === "standard-webhooks" &&
    !/^whsec_[A-Za-z0-9+/]+=*$/.test(draft.secret)
  ) {
    return "standardSecret";
  }
  return null;
}

/** The body of `POST /api/actions`. */
export function toInboundAction(draft: InboundWebhookDraft) {
  const config: Record<string, unknown> = { authType: draft.authType, secret: draft.secret };
  if (draft.authType === "hmac" && draft.signatureScheme !== "body") {
    config.signatureScheme = draft.signatureScheme;
  }
  return {
    name: draft.name.trim(),
    slug: slugOf(draft),
    type: "webhook_in" as const,
    trigger: "http" as const,
    status: "active" as const,
    config,
  };
}

/** Where the provider sends: the API's origin, or the panel's when they share one. */
export function inboundAddress(slug: string, apiUrl: string, pageOrigin: string): string {
  const base = (apiUrl || pageOrigin).replace(/\/+$/, "");
  return `${base}/api/hooks/${slug}`;
}

export function inboundEvent(slug: string): string {
  return `webhook:${slug}`;
}
