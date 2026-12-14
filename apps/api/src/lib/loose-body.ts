/**
 * A JSON request body that a route checks by hand, field by field.
 *
 * hono 4 typed `c.req.json()` as `any`; hono 5 types it as `unknown`. The older routes read the
 * body's fields directly and validate each one themselves, so they ask for this type:
 * `await c.req.json<LooseBody>()`. It is the typing they always had, under a name that can be
 * found. A new route validates its input with a schema (`c.req.valid()` or an SDK operation's
 * `input`) instead.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the point of this type
export type LooseBody = Record<string, any>;
