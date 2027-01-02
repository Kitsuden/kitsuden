/**
 * The incoming-webhook dialog: what it sends is what POST /api/actions accepts for a `webhook_in`
 * action, and the address it shows is the one the API answers at.
 */
import { describe, expect, it } from "vitest";

import {
  emptyInboundWebhook,
  inboundAddress,
  inboundEvent,
  inboundProblem,
  newSecret,
  slugFromName,
  slugOf,
  toInboundAction,
} from "./inbound-webhook-draft";

const SECRET = "0123456789abcdef0123456789abcdef";
const draft = (over = {}) => ({
  ...emptyInboundWebhook(SECRET),
  name: "Billing provider",
  ...over,
});

describe("the incoming webhook draft", () => {
  it("derives the slug from the name, and keeps one that was typed", () => {
    expect(slugFromName("Pagos — Café (EU)")).toBe("pagos-cafe-eu");
    expect(slugOf(draft())).toBe("billing-provider");
    expect(slugOf(draft({ slug: "stripe" }))).toBe("stripe");
  });

  it("generates a secret of 64 hex characters from the bytes it is given", () => {
    const secret = newSecret((bytes) => bytes.fill(171));
    expect(secret).toBe("ab".repeat(32));
  });

  it("says what is missing", () => {
    expect(inboundProblem(draft())).toBeNull();
    expect(inboundProblem(draft({ name: " " }))).toBe("name");
    expect(inboundProblem(draft({ slug: "Not A Slug" }))).toBe("slug");
    expect(inboundProblem(draft({ name: "!!!" }))).toBe("slug");
    expect(inboundProblem(draft({ secret: "short" }))).toBe("secret");
  });

  it("asks for a whsec_ secret with Standard Webhooks", () => {
    expect(inboundProblem(draft({ signatureScheme: "standard-webhooks" }))).toBe("standardSecret");
    expect(
      inboundProblem(
        draft({
          signatureScheme: "standard-webhooks",
          secret: "whsec_YS1zdGFuZGFyZC13ZWJob29rcw==",
        })
      )
    ).toBeNull();
    // A bearer token is not a signature: the scheme does not apply.
    expect(
      inboundProblem(draft({ authType: "bearer", signatureScheme: "standard-webhooks" }))
    ).toBeNull();
  });

  it("sends a webhook_in action with its authentication", () => {
    expect(toInboundAction(draft())).toEqual({
      name: "Billing provider",
      slug: "billing-provider",
      type: "webhook_in",
      trigger: "http",
      status: "active",
      config: { authType: "hmac", secret: SECRET },
    });
    expect(toInboundAction(draft({ signatureScheme: "stripe" })).config).toEqual({
      authType: "hmac",
      secret: SECRET,
      signatureScheme: "stripe",
    });
    // The API refuses a scheme on a bearer webhook.
    expect(
      toInboundAction(draft({ authType: "bearer", signatureScheme: "stripe" })).config
    ).toEqual({ authType: "bearer", secret: SECRET });
  });

  it("shows the address on the API's origin, or the panel's when they share one", () => {
    expect(inboundAddress("billing", "https://api.example.com/", "https://panel.example.com")).toBe(
      "https://api.example.com/api/hooks/billing"
    );
    expect(inboundAddress("billing", "", "https://example.com")).toBe(
      "https://example.com/api/hooks/billing"
    );
    expect(inboundEvent("billing")).toBe("webhook:billing");
  });
});
