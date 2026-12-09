/**
 * @kitsuden/engine/kon-sdk-host — the server's side of `@kitsuden/kon-sdk`
 * ============================================================================
 *
 * `@kitsuden/kon-sdk` holds no implementation: its runtime reads every name from
 * `globalThis[Symbol.for("kitsuden.kon-sdk.host")]`. The server (apps/api) fills
 * that slot with ITS engine before importing any kon (lib/kon-engine-alias.ts), so a
 * kon gets the very classes and functions the server runs:
 *
 *   · `instanceof AppError` in the server holds for an error a kon throws;
 *   · a kon's `queue.handle()` lands in the queue the worker reads;
 *   · `asSystem()` and `withSavepoint()` see the request's RLS transaction.
 *
 * It also settles the "two engine copies" of the bundled API (PR #60) for kons on the
 * SDK: there is nothing to resolve, the slot holds the bundle's own engine. And it
 * works under Node too, where Bun's runtime plugins do not exist.
 *
 * Pure on purpose: this module imports nothing, so a kon's tests can register a
 * host (the real engine namespace, or a partial one) without starting a database.
 */

/** The global slot. `Symbol.for`: every realm and every copy of the SDK sees the same key. */
export const KON_SDK_HOST_KEY: unique symbol = Symbol.for("kitsuden.kon-sdk.host") as never;

/** Bumped only if the shape of the slot changes. */
export const KON_SDK_HOST_PROTOCOL = 1;

export interface KonSdkHost {
  protocol: number;
  /** The server's version, for the SDK's messages. */
  version: string;
  /** What the SDK reads its names from (the engine namespace). */
  exports: Readonly<Record<string, unknown>>;
}

type Slot = { [KON_SDK_HOST_KEY]?: KonSdkHost };

/** The registered host, if any. */
export function konSdkHost(): KonSdkHost | undefined {
  return (globalThis as Slot)[KON_SDK_HOST_KEY];
}

/**
 * Registers `exports` (normally `{ ...engine }`) as the host of `@kitsuden/kon-sdk`.
 *
 * The first registration wins: a kon imported earlier already holds the values it
 * read, so swapping the engine later would leave two engines in one process — the
 * very bug this exists to prevent. `replace` is for tests that need a fresh host.
 */
export function registerKonSdkHost(
  exports: Record<string, unknown>,
  version: string,
  options: { replace?: boolean } = {}
): KonSdkHost {
  const slot = globalThis as Slot;
  const current = slot[KON_SDK_HOST_KEY];
  if (current && !options.replace) return current;
  const host: KonSdkHost = Object.freeze({
    protocol: KON_SDK_HOST_PROTOCOL,
    version,
    // A snapshot: the engine's exports are functions, classes and constants
    // (no `export let`), so it is the same as the live bindings.
    exports: Object.freeze({ ...exports }),
  });
  Object.defineProperty(slot, KON_SDK_HOST_KEY, {
    value: host,
    configurable: true,
    enumerable: false,
    writable: false,
  });
  return host;
}

/** For tests: forget the host. */
export function forgetKonSdkHost(): void {
  delete (globalThis as Slot)[KON_SDK_HOST_KEY];
}
