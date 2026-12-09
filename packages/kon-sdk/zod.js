/**
 * @kitsuden/kon-sdk/zod — the Zod a kon validates with.
 *
 * Inside a Kitsuden server it is the server's own `z` (registered with the host), so
 * a kon's schemas and the server's are the same Zod. Without a host (a kon's schema
 * file loaded by a script, a pure-logic test) it is the `zod` installed next to this
 * package. It never throws for want of a host.
 */
const host = globalThis[Symbol.for("kitsuden.kon-sdk.host")];

export const z = host?.exports?.z ?? (await import("zod")).z;
