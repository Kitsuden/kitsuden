# Plan: remote kons (a kon in another process, in any language)

Status: first version built (manifest, loader, signed call; see "As built"). The rest is design. Written 2027-01-01 against core `8fa04bb`.

## Why

Two limits of a kon today have the same cause, which is that a kon is TypeScript loaded into the
API's process:

- **One stack.** A team that works in Python, Go or PHP cannot write a kon.
- **No boundary.** A kon shares the process: its memory, its environment, its database
  connection. [Roles per kon](kon-database-isolation.md) contain an honest kon that is wrong;
  nothing in-process contains one that is hostile.

Code actions already show the other model works here: user code runs in a separate process and
reaches Kitsuden only through the API, as an identity with declared scopes
([sandbox](../agents/sandbox.md)). A remote kon is that model for a whole module.

## What stays the same, on purpose

Everything that makes an operation safe is decided **before** the kon's code runs, and all of it
stays in the core:

| Done by the core, unchanged                               | Where it lives today             |
| --------------------------------------------------------- | -------------------------------- |
| Authentication, scopes, denies, the kon's gates           | `operationsRouter`, `auth-guard` |
| Input validation against the declared schema (422)        | `operationsRouter`               |
| Human approval of sensitive operations                    | `lib/approvals`                  |
| Quotas and the agent's daily budget (`cost`)              | agent RBAC                       |
| `Idempotency-Key`                                         | `lib/idempotency`                |
| The OpenAPI operation, the MCP tool, the typed SDK method | generated from the declaration   |
| Output validation against the declared schema             | `operationsRouter`               |
| Audit of who called what                                  | audit chain                      |

So an agent can do no more through a remote kon than through a local one, and MCP still cannot
do what REST cannot. Only `handle` moves.

## The shape

### The manifest

`kon.json` gains a `runtime` and carries the operations as data. Today they are TypeScript
(`defineOperation` with zod); a remote kon has no TypeScript for the core to import, so the
schemas are JSON Schema, which is what the core already turns zod into for OpenAPI and MCP.

```json
{
  "id": "kon-invoices",
  "version": "1.0.0",
  "kitsuden": { "type": "kon", "runtime": "remote" },
  "remote": {
    "url": "https://invoices.internal.example/kitsuden",
    "timeoutMs": 10000,
    "scopes": ["media:read", "datasets:clients:read"]
  },
  "mount": { "path": "/api/invoices" },
  "operations": [
    {
      "id": "create-invoice",
      "method": "POST",
      "route": "/",
      "summary": "Create an invoice",
      "description": "Creates a draft invoice for a client. Returns it with its number.",
      "access": "session",
      "permission": { "scopes": ["billing:write"] },
      "input": { "body": { "$ref": "#/schemas/NewInvoice" } },
      "output": { "status": 201, "schema": { "$ref": "#/schemas/Invoice" } }
    }
  ],
  "schemas": { "NewInvoice": {}, "Invoice": {} }
}
```

`access`, `permission`, `sensitive`, `idempotent`, `cost`, `errors` and `mcp` mean what they mean
in `defineOperation`. There is no `policy` function: a policy is code, and a remote kon's code is
elsewhere. Scopes and roles decide; a per-row decision is the kon's own, inside its handler.

### The call

For each request that passed every check, the core sends one signed POST to the kon:

```
POST <remote.url>/operations/create-invoice
X-Kitsuden-Signature: sha256=<HMAC of the raw body with the kon's secret>
X-Kitsuden-Timestamp: <unix seconds>            (inside the signed bytes; 5 minutes of tolerance)
X-Kitsuden-Delivery: <uuid>                     (the idempotency key the kon should honour)

{
  "operation": "create-invoice",
  "input": { "params": {}, "query": {}, "body": { "clientId": "…", "lines": [] } },
  "caller": { "kind": "user | agent | anonymous", "id": "…", "role": "editor", "scopes": [] },
  "token": "<a short-lived key: the caller's own access, narrowed to remote.scopes>",
  "requestId": "…", "traceparent": "…"
}
```

The kon answers `{ "data": … }` or a problem+json error with a `KITSUDEN_E_*` code. The core
validates `data` against the declared output schema and serves it; an answer that does not match,
a timeout or a network error is a `502 KITSUDEN_E_BAD_GATEWAY`, exactly what `upstream` already
means on a local operation.

### What the remote kon can reach

Nothing, except the API, with `token`:

- It is minted per call and expires in minutes.
- Its scopes are the **intersection** of what the caller has and what `remote.scopes` declares.
  The kon cannot do more than the person or agent it is serving, nor more than an administrator
  accepted when installing it. Denies still win.
- It has no database connection. Its own data lives either in its own store (its business), or
  in Kitsuden datasets and models it reaches through the API like any client.

That last point is the real cost. See "What you give up".

### Installing

`kitsuden kon add` already shows a plan and can hold an install for approval. For a remote kon
the plan lists what an administrator is accepting: the host that will be called, the scopes in
`remote.scopes`, and each operation with its access. The core generates the signing secret and
shows it once; it is stored with `ctx.secrets`-grade sealing, never in the manifest. The kon's URL
passes the same target check as a `webhook_out` (public addresses only, unless an allow-list for
an internal network is configured) and the same customer-data guard as agent egress: fields
marked as customer data are redacted or the call refused unless the host is declared for them.

## What you give up

| Local kon                                                     | Remote kon                                                                                 |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Handler and queries in ONE transaction, with the caller's RLS | No shared transaction: each API call the kon makes commits on its own                      |
| SQL, joins, its own tables with row security                  | Datasets and models through the API, or a store of its own                                 |
| Events, queues, workers, schedules, rule steps through `ctx`  | First version: operations only. Events arrive as signed webhooks (already built for rules) |
| Admin views as Web Components served by the core              | Unchanged: assets are static files in the package                                          |
| Microseconds to call                                          | A network hop per operation                                                                |

So it is not a replacement. A kon that owns relational data and needs consistency stays local
(with a database role). A remote kon fits integrations, computation, anything a team already has
as a service, and any kon whose author you would not run in your process.

## Build order

1. **Manifest and loader.** `runtime: "remote"` in `packages/schemas/kon-schema.json`; the loader
   builds `defineOperation` objects from the JSON (schemas through the existing JSON Schema
   validator) with a `handle` that forwards. Everything downstream (router, OpenAPI, MCP, SDK
   generation) already works from operation objects, so it should need no change. To verify.
2. **The signed call**, reusing the signing and target check of `webhook_out` and the per-call
   token of the code sandbox's `kitsuden.api` identity (`lib/sandbox/identity.ts`).
3. **Install plan and secret.**
4. **A reference server** in one other language (Python, with the generated Python SDK) and a
   contract test: the same Schemathesis run the local operations get.
5. Later, only if asked for: events delivered to the kon, and queue jobs.

## As built (2027-01-01)

`apps/api/src/lib/remote-kon.ts`, mounted by the loader when kon.json says
`"kitsuden": { "runtime": "remote" }`. Nothing of the package runs in the API: not its entry file
(at startup or when it is switched on from the panel), nor its Drizzle schema, nor its SQL
migrations. `apps/api/src/tests/remote-kon-package.test.ts` sets a trap in each.

- Operations come from `operations` and `schemas` in kon.json (JSON Schema, read with zod's own
  `fromJSONSchema`) and go through the same `operationsRouter` as a local kon's, so OpenAPI, MCP
  and the checks before `handle` are the existing ones. A manifest with a `policy`, streaming
  output, an upload or no output schema does not mount.
- The call is `POST <remote.url>/operations/<id>` with `X-Kitsuden-Timestamp`,
  `X-Kitsuden-Signature: sha256=<HMAC of "<timestamp>.<body>">` and `X-Kitsuden-Delivery` (the
  caller's `Idempotency-Key`, or a fresh id). The target passes the check of an outgoing webhook.
- The answer's `data` is validated against the declared output. The service may decide 400, 404,
  409 and 422 (with the matching `KITSUDEN_E_*` code); everything else is a
  `502 KITSUDEN_E_BAD_GATEWAY` that does not repeat what the service said.
- The secret is `KITSUDEN_REMOTE_KON_SECRET_<SHORT_ID>` in the API's environment, 32 characters
  or more. Without it the kon does not load.

Different from the design above, and not built:

- **No per-call token.** The service receives the input and who is asking, and has no way to
  call the API back as that caller. `remote.scopes` is not read.
- **The secret is an environment variable**, not generated at install and sealed.
- **No install plan** listing the host and the operations for an administrator to accept.
- **No reference server** in another language and no Schemathesis run.
- The customer-data guard of agent egress is not applied to what is sent.
- **It cannot be published in a registry.** The registry reads `kitsuden` in kon.json as a version
  range, and here it is an object. A remote kon is installed from a folder (`kitsuden.kons.json`).
- **Its admin views, if it ships any, still run in the panel**, in the administrator's browser and
  with their session. Do not accept them from an author you would not run in your process.

## Open questions

- **Streaming operations** (`output.flow`): forward as SSE from the kon, or leave out of the first
  version. Leaning to leave out.
- **Uploads** (`format: "multipart"`): the core should store the file and pass a media id, not
  proxy bytes. To decide against the upload limits media already has.
- **The per-call token when the caller is anonymous** (a public operation): a token with only
  `remote.scopes` that are safe for anyone, or none. Leaning to none.
- **Latency budget and retries.** The core must not retry a non-idempotent operation; the
  delivery id lets the kon deduplicate when the caller does.
