/**
 * Hono's own context variables, loaded before ours
 * ============================================================================
 *
 * Six of Hono's middlewares add variables to `ContextVariableMap` (timing,
 * secure-headers, request-id, jwt, jwk, language). Since hono 5.0.4 they
 * augment the module that declares the interface (`hono/dist/context.js`),
 * while this app augments it through the package entry (`declare module
 * "hono"`), which only re-exports it.
 *
 * TypeScript merges both, but only in one order: if a file that augments
 * `"hono"` comes before one of those middlewares in the program, our variables
 * are lost, and every `c.get("user")`, `c.set("mcpAuth", …)` on an untyped
 * `new Hono()` stops compiling ("No overload matches this call"). Whether it
 * breaks depended on which file happened to import a middleware first.
 *
 * So every file here that augments `"hono"` imports this one first: TypeScript
 * puts a file's imports before the file itself, and Hono's six augmentations
 * are then always merged before ours. A new file with `declare module "hono"`
 * must do the same (`import type {} from "…/types/hono-own-variables"`).
 */

export type { TimingVariables } from "hono/timing";
export type { SecureHeadersVariables } from "hono/secure-headers";
export type { RequestIdVariables } from "hono/request-id";
export type { JwtVariables } from "hono/jwt";
export type { LanguageVariables } from "hono/language";
// hono/jwk exports no type, but it augments the map as well (with jwtPayload).
export type { jwk as JwkMiddleware } from "hono/jwk";
