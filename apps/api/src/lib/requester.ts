/**
 * The person behind a live, signed-in request
 * ============================================================================
 *
 * A handle lets its holder act as that person, so it is a credential:
 *
 *   · one is issued only inside a request whose person the core itself
 *     authenticated (the Better-Auth session branch in index.ts marks it, and
 *     unmarks it when the request ends);
 *   · the mark is kept here, keyed by the request-scope object: `useRequest()`,
 *     `runInRequestScope` and `inRlsTransaction`, which kons can call, neither
 *     read nor set it, and a copied scope does not have it;
 *   · the handle carries nothing. Who it stands for is kept here, in memory, so
 *     one that was built, copied or serialised is refused;
 *   · it serves one kon, for 15 minutes.
 *
 * It covers a kon's mistake, not a malicious kon (see lib/kon-setup.ts).
 * Core only: never exported from `@kitsuden/engine` nor put in `KonContext`.
 */

import { AsyncLocalStorage } from "node:async_hooks";

import type { KonRequester } from "@kitsuden/shared";

import { AppError } from "../../../../packages/engine/src/errors";
import { useRequest, type RequestScope } from "../../../../packages/engine/src/request-scope";

export const REQUESTER_TTL_MS = 15 * 60_000;

/** The person of each live request. */
const live = new WeakMap<RequestScope, string>();
/** What each issued handle stands for. */
const issued = new WeakMap<object, { userId: string; konId: string; expiresAt: number }>();
/** Set in code that runs inside a request without being it. */
const notTheRequest = new AsyncLocalStorage<true>();

/** Marks the current request as `userId`'s. Only for the core's authentication. */
export function markLiveRequest(userId: string): void {
  const scope = useRequest();
  if (scope) live.set(scope, userId);
}

/** Ends the mark, so that work the request left behind cannot issue a handle. */
export function endLiveRequest(): void {
  const scope = useRequest();
  if (scope) live.delete(scope);
}

/**
 * Runs `fn` as something other than the request it runs in: an event listener, an
 * agent's call, a kon's startup. The request-scope (user, transaction) is the same.
 */
export function withoutLiveRequest<T>(fn: () => T): T {
  return notTheRequest.run(true, fn);
}

/** A handle to the person of the current request, for one kon. Throws without one. */
export function issueRequester(konId: string): KonRequester {
  const scope = notTheRequest.getStore() ? undefined : useRequest();
  const userId = scope && live.get(scope);
  if (!userId) {
    // A 401 when the kon lets it reach the client: there is no session to act for.
    throw AppError.unauthenticated(
      "KITSUDEN: no live request from a person. Call ctx.agents.requester() in the handler of a signed-in request, before returning or opening a stream, and keep the handle. A job, a cron, an event, a timer or an agent's call has no such request."
    );
  }
  const handle: KonRequester = Object.freeze({ kind: "requester" });
  issued.set(handle, { userId, konId, expiresAt: Date.now() + REQUESTER_TTL_MS });
  return handle;
}

/** The person a handle stands for. Throws unless this core issued it to this kon and it is still valid. */
export function resolveRequester(handle: unknown, konId: string): { userId: string } {
  const grant = typeof handle === "object" && handle !== null ? issued.get(handle) : undefined;
  if (!grant) {
    throw new Error(
      "KITSUDEN: unknown requester handle. Pass the object ctx.agents.requester() returned, as it is: it cannot be built, copied or stored."
    );
  }
  if (grant.konId !== konId) {
    throw new Error(
      "KITSUDEN: this requester handle belongs to another kon. Ask ctx.agents.requester() for your own."
    );
  }
  if (Date.now() >= grant.expiresAt) {
    throw new Error(
      "KITSUDEN: this requester handle expired. Call ctx.agents.requester() again in a new request."
    );
  }
  return { userId: grant.userId };
}
