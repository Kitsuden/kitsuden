/**
 * @kitsuden/kon-sdk/zod — the types of `zod.js` (the host's Zod, or this package's own).
 *
 * Pure: importing it starts nothing and needs no host, so a kon's schema files and
 * its pure-logic tests can use it.
 */
export { z } from "zod";
export type { ZodError, ZodType } from "zod";
