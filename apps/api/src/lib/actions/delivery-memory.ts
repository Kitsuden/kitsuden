/**
 * The memory of webhook deliveries, over the idempotency stores
 * ============================================================================
 *
 * `lib/actions/inbound-webhook.ts` asks three things of it (claim, keep, forget). They are the
 * reserve, complete and release of the stores that already back the `Idempotency-Key` header
 * (`lib/idempotency.ts`): Valkey, with the Postgres table as the fallback. Nothing new is stored
 * anywhere else, and no migration is needed.
 *
 * The stores are passed in, so this is tested with the in-memory one.
 */
import { newToken, reserveInChain, type IdempotencyStore, type Registry } from "../idempotency";

import type { DeliveryMemory } from "./inbound-webhook";

/**
 * How long a delivery stays "being processed" if the process dies halfway. After it, the
 * provider's retry is taken. Recording a delivery is one insert: a minute is generous.
 */
export const DELIVERY_CLAIM_MS = 60_000;

export function deliveryMemory(stores: () => IdempotencyStore[]): DeliveryMemory {
  // The result goes to the store that took the claim, not to the first one that answers later.
  const claimedIn = new Map<string, IdempotencyStore>();

  return {
    async claim(key) {
      const token = newToken();
      const record: Registry = {
        status: "in-progress",
        token,
        fingerprint: "",
        createdAt: Date.now(),
      };
      const { store, reservation } = await reserveInChain(stores(), key, record, DELIVERY_CLAIM_MS);
      if (reservation.reservedValue) {
        claimedIn.set(token, store);
        return { state: "new", token };
      }
      return { state: reservation.existing.status === "in-progress" ? "busy" : "seen" };
    },

    async keep(key, token, ms) {
      const store = claimedIn.get(token);
      claimedIn.delete(token);
      if (!store) return;
      // No response is kept: a repeat is answered 202 whatever the first one said.
      await store.complete(
        key,
        token,
        {
          status: "no-replay",
          token,
          fingerprint: "",
          createdAt: Date.now(),
          reason: "not-replayable",
        },
        ms
      );
    },

    async forget(key, token) {
      const store = claimedIn.get(token);
      claimedIn.delete(token);
      if (store) await store.release(key, token);
    },
  };
}
