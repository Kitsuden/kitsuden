/**
 * Which Postgres role a query runs as: the kon whose code is asking
 * ============================================================================
 *
 * Row security separates people; this separates kons (docs/plans/kon-database-isolation.md). A
 * kon that opted in has a role that reaches its own tables and what its kon.json declares. While
 * the KON'S OWN CODE runs (an operation's `handle`, a queue or event handler, a schedule, a
 * worker, a rule step), every query goes out as that role. The core's code in the same request
 * (session, permissions, audit, idempotency) and the services the core hands a kon (`ctx.*`
 * other than `ctx.db`) run as the application's role, as before.
 *
 * Where the role is applied:
 *
 *   · in the request's transaction, per query: `SET LOCAL ROLE` when the asker changes
 *     (rls-request.ts, `LazyConnection`);
 *   · on a connection taken from the pool outside a request (`background`, a queue handler): the
 *     role for as long as the connection is out, reset before it goes back.
 *
 * WHAT IT HOLDS, AND WHAT IT DOES NOT. Measured on Postgres 16: the role stops a query that names
 * a table the kon was not granted, whatever built that query. It does not stop code that means
 * harm: an expression can call `set_config('role', 'none', true)` and the statements after it run
 * as the application again; and a kon is code in this process. It is containment for a kon that
 * is honest and wrong.
 *
 * A kon with no role registered here is not affected at all: nothing below runs for it.
 */
import { AsyncLocalStorage } from "node:async_hooks";

import { sharedState } from "./shared-state";

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;

// Shared with any other copy of the engine in the process (see shared-state.ts).
const roleScope = sharedState("dbRoleScope", () => new AsyncLocalStorage<string | null>());
const roleByKon = sharedState("dbRoleByKon", () => new Map<string, string>());

/** The host says which kons run as a role. Anything but a plain identifier is refused. */
export function setKonDbRole(konId: string, role: string | null): void {
  if (role === null) {
    roleByKon.delete(konId);
    return;
  }
  if (!IDENTIFIER.test(role)) throw new Error(`"${role}" is not a role name`);
  roleByKon.set(konId, role);
}

export function konDbRole(konId: string): string | undefined {
  return roleByKon.get(konId);
}

export function konsWithDbRole(): string[] {
  return [...roleByKon.keys()];
}

/** The role the code that is running now must query as, or `null` for the application's. */
export function currentDbRole(): string | null {
  return roleScope.getStore() ?? null;
}

/** Runs `fn` as the kon's own code: its queries go out as the kon's role, if it has one. */
export function runAsKonDb<T>(konId: string, fn: () => T): T {
  const role = roleByKon.get(konId);
  return role ? roleScope.run(role, fn) : fn();
}

/** Runs `fn` as the core: a service the core hands a kon, called from the kon's code. */
export function withoutDbRole<T>(fn: () => T): T {
  return roleScope.getStore() ? roleScope.run(null, fn) : fn();
}

/**
 * An object's functions, each run as the core. For the services in a kon's context: the kon calls
 * `ctx.storage.put(…)`, and the core's code behind it writes the core's tables.
 */
export function asCoreServices<T>(service: T, depth = 0): T {
  if (typeof service === "function") {
    const fn = service as unknown as (...args: unknown[]) => unknown;
    return function (this: unknown, ...args: unknown[]) {
      return withoutDbRole(() => fn.apply(this, args));
    } as unknown as T;
  }
  if (depth >= 3 || service === null || typeof service !== "object" || Array.isArray(service)) {
    return service;
  }
  const proto = Object.getPrototypeOf(service) as unknown;
  // Plain objects only: an instance (a Hono app, a Date, a class with private fields) is left as is.
  if (proto !== Object.prototype && proto !== null) return service;
  const wrapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(service as Record<string, unknown>)) {
    wrapped[key] = asCoreServices(value, depth + 1);
  }
  return wrapped as T;
}

/** `SET LOCAL ROLE`, or back to the role the connection logged in with. */
export function roleStatement(role: string | null, local: boolean): string {
  if (role !== null && !IDENTIFIER.test(role)) throw new Error(`"${role}" is not a role name`);
  const target = role === null ? "NONE" : `"${role}"`;
  return `SET ${local ? "LOCAL " : ""}ROLE ${target}`;
}
