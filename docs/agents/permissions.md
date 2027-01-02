# Agent permissions, keys and quotas

Every AI agent that talks to Kitsuden has an **identity** (`agent_identities`)
and one or more **API keys** (`kitsuden_agent_*`, in `agent_api_keys`). The key
authenticates every REST request and every MCP session. This page explains what
an agent can do with it, how to give it exactly that, and how to limit how much
it can do per minute and per day.

All of it is editable in the admin panel: **Agents → (an agent) → Permissions /
Keys / Quotas**, in English or Spanish.

## Contents

- [The rule: union, and deny wins](#the-rule-union-and-deny-wins)
- [What a scope can be](#what-a-scope-can-be)
- [Broad scopes and presets](#broad-scopes-and-presets)
- [Fine-grained scopes for kon operations](#fine-grained-scopes-for-kon-operations)
- [Per-dataset scopes](#per-dataset-scopes)
- [Deny](#deny)
- [Where each check happens](#where-each-check-happens)
- [Keys: expiry, rotation, revocation, last use](#keys-expiry-rotation-revocation-last-use)
- [Quotas](#quotas)
- [Run settings](#run-settings)
- [API reference](#api-reference)
- [Upgrading](#upgrading)

## The rule: union, and deny wins

An agent's permissions are a list of scope strings. The list is read with one
rule, implemented once in `@kitsuden/shared` (`agent-permission.ts`) and used
by the API, the engine, the kon SDK, the MCP tools and — translated to SQL —
the database's Row-Level Security:

1. **Grants are a union.** A request is allowed if _any_ granted scope covers
   it. A fine-grained scope never takes anything away from a broad one: an
   agent with `crm:*` and `kon:blog:create-post` keeps the whole CRM _and_
   can create blog posts.
2. **A deny wins over every grant**, `admin` included. `!kon:crm:delete-contact`
   next to `crm:*` means "all of the CRM except deleting contacts".
3. **`admin` (or `admin:*`) covers everything** that is not denied.

Human accounts carry no scopes; they are authorized by role (`admin`,
`editor`, `user`) through each kon's policy. Scopes are for agents.

## What a scope can be

| Form              | Example                                        | Meaning                                                            |
| ----------------- | ---------------------------------------------- | ------------------------------------------------------------------ |
| broad             | `admin`, `mcp:read`, `content:edit`, `crm:*`   | what scopes always meant                                           |
| fine (operation)  | `kon:blog:create-post`                         | one operation of a kon built with the [kon SDK](../kons/README.md) |
| fine (dataset)    | `datasets:clients:read`                        | one action (`read`, `write`, `delete`) on one dataset              |
| trailing wildcard | `kon:blog:*`, `crm:*`                          | everything starting with the prefix (one or more segments)         |
| leading wildcard  | `*:read`                                       | everything ending with `:read`                                     |
| middle wildcard   | `datasets:*:read`                              | exactly one segment in that position                               |
| deny              | `!kon:blog:delete-post`, `!datasets:payroll:*` | removes what the pattern covers                                    |

Validation (the API answers `400`/`422` with the reason; nothing is dropped
silently any more): lowercase letters, digits, `_`, `-`, `.` and `*`, segments
separated by `:`, at most 5 segments and 200 characters, at most 200 scopes per
agent. A pattern made only of `*` (`*`, `*:*`) is rejected — it never granted
anything and still does not. `!admin` is rejected: remove `admin` instead. A
deny needs at least two segments.

## Broad scopes and presets

| Scope                                    | Grants                                                                                                                                                                                                                                                             |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `admin`                                  | Everything (except what a deny removes), apart from what only a person does: managing agents and approvals, writing secrets, and writing dataset definitions (`data_sets`) outside `/api/data-sets`.                                                               |
| `mcp:connect`                            | Open an MCP session. Every MCP client needs it.                                                                                                                                                                                                                    |
| `mcp:read`                               | The core's read-only MCP tools (query datasets and tables, describe, status), and kon tool actions declared `meta.readOnly`.                                                                                                                                       |
| `mcp:write`                              | The core's MCP tools that write records, and kon tool actions (`agent.tool:…`) unless they declare `meta.readOnly`.                                                                                                                                                |
| `mcp:admin`                              | The core's MCP tool that creates datasets. Installing kons, defining actions and enabling sign-in need `admin`.                                                                                                                                                    |
| `content:edit`                           | Pages, blocks and the editorial layer of games (visual page editing).                                                                                                                                                                                              |
| `memory:read`, `memory:write`            | The agent's own memory.                                                                                                                                                                                                                                            |
| `brain:read`, `brain:write`              | The brain (agent memory with an owner): read = search/read/list/export its own and shared notes; write = also write its own notes, connections and claims and import graphify graphs. See [memory.md](memory.md).                                                  |
| `reports:read`, `reports:write`          | Reports: read = run aggregate queries over tables kons declare and over datasets, list and run reports, read and run dashboards; write = also save and delete reports and dashboards. A report counts the rows the agent may see. See [reports.md](../reports.md). |
| `promotion:propose`                      | Submit code drafts for code actions and read its own drafts. Never approves or activates anything: a human approves, or turbo mode activates a draft only when nothing widens permissions. See [promotion.md](promotion.md).                                       |
| `<kon>:*`                                | Everything in that kon, e.g. `crm:*`, `blog:*`: its SDK operations, its legacy routes (the host's route gates let it in, for that kon only) and its data (the kon treats the agent as its administrator, also in Row-Level Security). `kon:<kon>:*` is the same.   |
| `kon:*`                                  | Every operation of every kon built with the SDK. It does **not** open legacy routes or make the agent a kon administrator.                                                                                                                                         |
| `datasets:*:read` / `:write` / `:delete` | That action on every dataset.                                                                                                                                                                                                                                      |
| `mcp-external:<server>:<tool>`           | One approved tool of an external MCP server (`mcp-external:github:*`, `mcp-external:*` for more). Never granted by `admin`: it must be explicit. See [external-mcp.md](external-mcp.md#letting-agents-use-the-tools).                                              |
| `user:on-behalf`                         | Act for the person who asks: run the operations their kon marks `delegable`, allowed to both the agent and that person, on that person's rows. Never granted by `admin` or a wildcard: it must be explicit. See [on-behalf.md](on-behalf.md).                      |

The panel computes, from the mounted kons and the existing datasets, which
operations and dataset permissions each broad scope actually opens
(`GET /api/v1/agent-access/catalog`).

In the panel, **Agents → (an agent) → Permissions** shows this list as a person thinks
of it:

- **What it can do now**, in a sentence, from the saved list.
- **Profile**: the preset it has, marked _Active_, or _Custom_ when it matches none.
  Choosing another replaces what is granted and keeps the denies.
- **Access by area**: site content, data tables, memory and notes, reports, system, and one row per
  installed kon, each with its level. Content (pages, posts, files) and tables (dataset
  records) are separate areas. A level is marked only when it is exactly what the agent has;
  a single table or operation shows as _Custom_. Changing a level touches only that area,
  plus the core MCP tools (`mcp:connect`, `mcp:read`, `mcp:write`) it needs.
- **Detail**: one operation or table at a time, the list as text, and what the API computes
  that the saved list opens.

Nothing is stored until **Save permissions**, and the page lists first what will be added
and removed. Giving `admin` or `mcp:admin`, going from the second to the
first, or lifting a deny from an agent that has either asks for confirmation.

Presets, without the kons that are not mounted in this installation:

| Preset         | Scopes                                                                                 |
| -------------- | -------------------------------------------------------------------------------------- |
| Connect only   | `mcp:connect`                                                                          |
| Table reader   | `mcp:connect`, `mcp:read`, `datasets:*:read`                                           |
| Content editor | `mcp:connect`, `mcp:read`, `content:edit`, `kon:blog:*`, `kon:blocks:*`, `kon:media:*` |
| Table editor   | `mcp:connect`, `mcp:read`, `mcp:write`, `datasets:*:read`, `datasets:*:write`          |
| Full admin     | `admin`                                                                                |

## Fine-grained scopes for kon operations

Each operation declared with the kon SDK has a stable scope
`kon:<kon>:<operation>` (the kon id without `kon-`; the operation id from its
declaration). It also has a stable MCP tool name `<kon>__<operation>`.

An operation is allowed when any of these grants it: its fine scope (or
`kon:<kon>:*`, `kon:*`), the kon-wide `<kon>:*`, a broad scope the operation
declares, `admin`, the kon's policy, or a role it lists — unless a deny covers
it.

**The host's route gates accept fine scopes.** Some prefixes are reserved to
the team (`/api/blog` writes to staff, `/api/v1` to admins, …). When a request
under such a prefix is an SDK operation and the agent's scopes grant _that_
operation, the gate lets it through. Only that operation:

```
agent scopes: ["kon:blog:create-post"]

POST   /api/blog            → allowed (create-post)
PATCH  /api/blog/:id        → 403 (update-post is not granted)
DELETE /api/blog/:id        → 403
```

Routes of kons that are not on the SDK yet ("legacy" routes) keep their gate,
which also accepts the kon-wide scope of **that** kon (`crm:*` or
`kon:crm:*` opens `/api/crm`, never another kon's prefix or a core route).
One exception: `/api/blog/source` returns a row of any table and stays
staff-only. A deny of the whole kon (`!crm:*`, `!kon:crm:*`) wins, `admin`
included.

### Agents inside a kon

Kons decide with their policies and with Row-Level Security, and both used to
ask only for the _human_ role (`admin`, `editor`). An agent arrives with role
`agent`, so an agent with `admin` saw empty lists. The core now gives kons one
rule, in TypeScript and in SQL, compared by a test:

| TypeScript (`@kitsuden/engine`)                 | SQL (core, applied before kon migrations)             | True for                                                          |
| ----------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------- |
| `isEffectiveAdmin(user, "crm")`                 | `kitsuden_effective_admin('crm')`                     | a human `admin`, or an agent with `admin`, `crm:*` or `kon:crm:*` |
| `isEffectiveStaff(user, "crm")`                 | `kitsuden_effective_staff('crm')`                     | the above, or a human `editor`                                    |
| `agentCan(user, "conta:view")`                  | `kitsuden_agent_can('conta:view')`                    | an agent whose scopes grant that scope                            |
| `agentCanInKon(user, "members", "member:view")` | `kitsuden_agent_can_in_kon('members', 'member:view')` | the above, or the whole kon, unless `!members:*` closes it        |

A deny always wins, also over a policy rule that says yes: `can()` refuses
`<resource>:<action>` when the key denies it. When an agent acts for a person
(`user:on-behalf`), its own scopes must grant the operation, by name or by the
`<resource>:<action>` of its policy: a rule that says yes to everybody does not
count for it. The rules are then asked about the person, and the agent's denies
still win. See [on-behalf.md](on-behalf.md).

> An agent is not a user account. Operations that store an author or an owner
> pointing at an account need one: for example a blog post needs `authorId`
> (the account the agent writes for), and a dataset entry created by an agent
> has no owner (`created_by_id` records the agent).

## Per-dataset scopes

`datasets:<slug>:read`, `datasets:<slug>:write` (create and edit entries) and
`datasets:<slug>:delete`, with wildcards (`datasets:*:read`, `datasets:clients:*`).

They are combined with the dataset's own `policyJson` and with the database's
Row-Level Security:

- a **granted** dataset scope opens that dataset to the agent even if its
  `policyJson` does not (`readAccess`/`writeAccess`);
- a **denied** one closes it even if the policy would open it;
- if the scopes say nothing about a dataset, its `policyJson` decides, as
  before; to write that way a key also needs `mcp:write` (a read-only key does
  not write in a `writeAccess: "authenticated"` dataset: it is not a session);
- inside the dataset, `policyJson.rlsRules` still filter the rows the agent
  sees, and Postgres RLS still applies: the API passes the agent's scopes to
  the transaction (`app.agent_scopes`) and the `data_entries_agent_*` policies
  evaluate them with `kitsuden_agent_opens_dataset()`, the same rule in SQL. A
  bug in a handler cannot leak entries of a dataset the scopes do not open;
- when the agent acts for a person, Postgres gives that person's rows, minus the
  datasets whose reading the agent has denied (`app.acting_agent_scopes`, policy
  `data_entries_acting_agent_denied`). Its grants add nothing.

`write` and `delete` also let the agent _reach_ the dataset to write (it does
not need `read` to create an entry), but listing and reading entries needs
`read`.

They apply everywhere datasets are reachable:

| Surface                                               | How                                                                                                                                                                                                                                             |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| REST `/api/datasets/...` (kon-datasets)               | listing, reading, searching, snapshots, change history (read); creating, editing (write) and deleting (delete) entries                                                                                                                          |
| REST `/api/data-sets/...` (lite API)                  | listing, reading (read), creating entries (write)                                                                                                                                                                                               |
| MCP tools generated from kon-datasets (`datasets__*`) | the same pipeline as REST                                                                                                                                                                                                                       |
| Core MCP tools                                        | `kitsuden_list_datasets`, `kitsuden_describe_collection`, `kitsuden_query_collection`, `kitsuden_query_dataset` (read); `kitsuden_create_record`, `kitsuden_insert_record`, `kitsuden_update_record` (write); `kitsuden_delete_record` (delete) |

For the core MCP tools the order is: a deny on that dataset → refused; a
dataset scope → allowed; otherwise the tool's broad scope (`mcp:read` /
`mcp:write`) opens the **tool**, and the dataset's `policyJson` decides, the
same way REST does: reading needs a `readAccess` that lets a session in
(`public`, `authenticated`) or the policy scope `dataset:view`; writing also
needs `writeAccess` (or `dataset-entry:create` / `dataset-entry:delete`); a
dataset without a policy is admin-only, so only `admin` opens it. Listing
hides the datasets the agent cannot read, and `policyJson.rlsRules` filter the
rows returned by `kitsuden_query_collection` / `kitsuden_query_dataset` as
they do over REST. On native tables (not datasets) only the broad scope counts.

> Behavior change: before, `mcp:read`/`mcp:write` read
> and wrote **every** dataset, including admin-only ones. An agent that relied
> on that needs `datasets:<slug>:<action>` for those datasets now.
> Editing or deleting one entry by id follows REST (changed on 2026-10-31): a
> key let in only by `mcp:write` and the dataset's policy touches only its own
> rows; a scope that names the action (`datasets:<slug>:write`,
> `dataset-entry:update`, `admin`) reaches any row `rlsRules` let it see.
> Reading follows REST too: outside `admin`, only published rows and its own.
> An agent never re-points an entry's owner: `kitsuden_update_record` keeps the
> stored `data.ownerId` and refuses a different one unless the key has `admin`.
> On a dataset whose workflow has `requireApproval`, the record tools store new
> entries as `draft` whatever `status` the agent sends, and refuse to publish an
> existing one; a person publishes them, as over REST.

## Deny

A deny is a scope with a leading `!`. It never grants anything; it removes
whatever its pattern covers, and it wins over every grant.

| Deny                       | Effect                                                                                                                                                      |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `!kon:blog:delete-post`    | that operation is refused (REST and MCP), even with `admin`                                                                                                 |
| `!kon:blog:*` or `!blog:*` | every operation of the blog kon is refused — **including public ones**, for this key — and, for kons not on the SDK, every route under the kon's mount path |
| `!datasets:payroll:*`      | the dataset `payroll` is closed for this key (REST, MCP and RLS), export included: `POST /api/datasets/export` naming it answers 403                        |
| `!datasets:*:delete`       | no entry can be deleted in any dataset                                                                                                                      |
| `!user:act`                | the key never counts as a signed-in account, even with `admin` or `user:act`; a route of a kon it holds a scope of still opens                              |
| `!mail:send`               | `kitsuden_dispatch_worker` and `POST /api/mail/test` are refused, even with `admin`                                                                         |
| `!core:secrets:*`          | every legacy core route of that area (here `/api/admin/secrets`) is refused, even with `admin`; see [Core route names](#core-route-names)                   |
| `!core:*:write`            | every write (any method but `GET` and `HEAD`) to a legacy core route is refused; reads and MCP stay open                                                    |

Limits of deny (by design):

- It removes what this **key** can do. Anything public stays public for
  everyone else — a denied agent could still read a public endpoint without
  its key.
- A deny of one _operation_ cannot close a legacy (non-SDK) route of a kon,
  because there is no operation to match; deny the whole kon instead. A legacy
  **core** route has its own name to deny (below).
- A deny of a broad scope that a kon checks literally (for example a policy
  that looks for `content:edit`) does not remove that broad scope: simply
  do not grant it.

### Core route names

Routes of the core that are not SDK operations yet (the list in
`apps/api/src/lib/legacy-routes.ts`) belong to no kon, so neither an operation
deny nor a kon deny reaches them. Each one has a name of the form
`core:<area>:<access>`, where `<access>` is `read` for `GET` and `HEAD` and
`write` for every other method. A deny of that name refuses the route with
`403` for this key, `admin` included:

| Area              | Routes                                                                                    |
| ----------------- | ----------------------------------------------------------------------------------------- |
| `actions`         | `/api/actions`                                                                            |
| `agents`          | `/api/admin/agents`, `/api/v1/agents`, `/api/v1/identities`                               |
| `agent-decisions` | `/api/agent/decisions`                                                                    |
| `agent-memory`    | `/api/agent/memory`                                                                       |
| `auth`            | `/api/auth`                                                                               |
| `brain`           | `/api/brain` (not the SDK operations under it)                                            |
| `code-graph`      | `/api/code-graph`                                                                         |
| `codegen`         | `/api/generate-code`                                                                      |
| `data-sources`    | `/api/admin/data-sources`                                                                 |
| `datasets`        | `/api/data-sets`, `/api/datasets` (the legacy ones)                                       |
| `docs`            | `/api/docs`, `/api/doc`, `/api/docs-legacy`, `/api/swagger`, `/llms.txt`, `/api/llms.txt` |
| `explorer`        | `/api/explorer`                                                                           |
| `functions`       | `/api/functions`                                                                          |
| `graph`           | `/api/graph`                                                                              |
| `graphql`         | `/api/graphql`                                                                            |
| `health`          | `/`, `/health`, `/live`, `/ready`, `/api/health`, `/api/version`                          |
| `items`           | `/api/items`                                                                              |
| `keys`            | `/api/keys`                                                                               |
| `kon-assets`      | `/api/kons/:konId/admin-asset`, `/api/kons/:konId/graphics`                               |
| `mail`            | `/api/mail`                                                                               |
| `map`             | `/api/map`                                                                                |
| `mcp`             | `/api/mcp` (always `core:mcp:connect`, whatever the method)                               |
| `media`           | `/media`, `/api/media` (the legacy ones)                                                  |
| `modules`         | `/api/modules`                                                                            |
| `observability`   | `/admin` (except traces), `/metrics`, `/slo`                                              |
| `rate-limits`     | `/api/admin/rate-limits`                                                                  |
| `registry`        | `/api/admin/registry`                                                                     |
| `relations`       | `/api/relations`                                                                          |
| `runs`            | `/api/runs`                                                                               |
| `schema`          | `/api/schema`                                                                             |
| `search`          | `/api/search`                                                                             |
| `secrets`         | `/api/admin/secrets`                                                                      |
| `settings`        | `/api/settings`                                                                           |
| `system`          | `/api/system`                                                                             |
| `traces`          | `/admin/traces`, `/api/v1/traces`                                                         |
| `users`           | `/api/admin/system`, `/api/users`                                                         |
| `vault`           | `/api/admin/vault`                                                                        |

Examples: `!core:secrets:*` keeps an `admin` key out of the secrets manager;
`!core:keys:write` lets it list `/api/keys` but not mint or delete; `!core:*`
closes every legacy core route, MCP included. The access comes from the HTTP
method, so a `POST` that only reads (`POST /api/items/:collection/query`,
`POST /api/graphql`) counts as `write`.

These names only deny. Granting `core:secrets:read` opens nothing: the route's
own gate (a role, `admin`) still decides who gets in. They close HTTP routes;
an MCP tool that reaches the same data is limited by its own scopes and the
agent's `allowedTools`. A route of a mounted kon keeps the kon rule
(`!<kon>:*`). When a route moves to the SDK it takes an operation name
(`kon:<kon>:<op>`) and leaves this list.

## Where each check happens

| Layer                                               | What it checks                                                                               |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Authentication (`services/agent-auth.ts`)           | key format, hash, **revoked**, **expired**, creator still admin, agent active                |
| Quotas (`lib/agent-quotas.ts`)                      | requests per minute, writes and budget units per day                                         |
| Denies (`middleware/auth-guard.ts`, `agentDenials`) | an SDK operation, a whole legacy kon, or a legacy core route name, denied for this key → 403 |
| Prefix gates (`adminGate`)                          | role or broad scope — or the operation's fine scope                                          |
| The operation (`packages/engine/src/operations.ts`) | deny, then fine/broad/resource scopes ∪ roles ∪ policy                                       |
| Datasets (`packages/core/datasets`)                 | dataset scopes, then `policyJson`                                                            |
| Postgres RLS (`rls-policies.sql`)                   | owner, admin, dataset policy — and the agent's dataset scopes                                |

The MCP server runs SDK tools through the same gates, denies, idempotency and
RLS as REST, plus the agent's `allowedTools` list.

## Keys: expiry, rotation, revocation, last use

|                               |                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Expiry**                    | `expires_at`. Set when creating a key (30, 90, 365 days or none). An expired key answers `401`.                                                                                                                                                                                                                                         |
| **Rotation without downtime** | `POST …/keys/:keyId/rotate` creates a new key and shortens the old one to `now + graceHours` (default 24 h, at most 30 days; `0` = it stops now). Both keys work during the grace period, so you deploy the new key and let the old one expire. The new key records `rotated_from`. A revoked or expired key cannot be rotated (`409`). |
| **Revocation**                | `POST …/keys/:keyId/revoke` sets `revoked_at` and `revoked_by`. Authentication reads the database on every request, so the next request with that key answers `401` (`KEY_REVOKED`), including inside an open MCP session. The row stays for auditing.                                                                                  |
| **Last use**                  | `last_used_at`, updated on each successful authentication.                                                                                                                                                                                                                                                                              |

The secret is returned **once**, when the key is created or rotated, and is
stored only as an Argon2id hash.

### Who minted a key

Every static key records the person who minted it in `created_by` (migration
`0094`): `POST /api/admin/agents`, `POST /api/admin/agents/:id/keys`,
`POST /api/v1/agents`, `POST /api/v1/agents/:id/token`, `POST /api/keys`, and
the key and rotation routes under `/api/v1/agents/:id/keys`. Only an admin can
mint a static key, and only an admin keeps one alive:

- When a person loses the `admin` role through
  `PATCH /api/admin/system/users/:id/role`, every live static key they minted
  is revoked at once: `revoked_at` is set, `revoked_by` is `system:demotion`,
  and each key gets an audit entry (`config_change`, `reason: creator_demoted`,
  with who made the change). The response says how many (`revokedKeys`).
- When an administrator deletes the account through
  `DELETE /api/admin/accounts/:id`, its live static keys are revoked the same
  way before the deletion (`reason: creator_deleted`).
- If the role changes any other way (the data explorer, `psql`) or the account
  is deleted, authentication notices on the key's next use: the request
  answers `401` (`KEY_REVOKED`) and all of that person's live static keys are
  revoked the same way (`reason: creator_demoted` or `creator_deleted`). Their
  short-lived tokens (`kitsuden_ast_*`) and approved proposals stop as well.
  Kitsuden has no ban today; a ban added later must call
  `revokeKeysOfFormerAdmin(userId, "banned")`.
- Promoting the person back does not bring the keys back: mint new ones.
- OAuth connections are not touched here: their grant is checked against the
  person's role on every request already. `created_by` on an OAuth row only
  records who consented.

Keys minted before `0094` have no `created_by` and **keep working**: nobody
knows who minted them. To bind one to a person, rotate it.

Every change of scopes, keys or quotas is written to the agent audit log
(`agent_audit_logs`, action `config_change`) with who made it.

## Quotas

The same screen also shows the **tokens the auto format saved** for the agent
and its **MCP settings** (default toolset, wrapping of untrusted content): see
[toolsets.md](toolsets.md) and [untrusted-content.md](untrusted-content.md).

| Limit                      | Column                 | Default | Counts                                                  |
| -------------------------- | ---------------------- | ------- | ------------------------------------------------------- |
| Requests per minute        | `rate_limit`           | 60      | every request with the key                              |
| Writes per day (UTC)       | `writes_per_day`       | none    | `POST`/`PUT`/`PATCH`/`DELETE`, and MCP tools that write |
| Budget units per day (UTC) | `budget_units_per_day` | none    | 1 per operation, or the operation's declared `cost`     |

When a limit is exceeded the API answers **429** `application/problem+json`
with `retry_after` (and a `Retry-After` header):

- `KITSUDEN_E_RATE_LIMITED` — the per-minute limit; `retry_after` = seconds to
  the next minute;
- `KITSUDEN_E_QUOTA_EXCEEDED` — a daily limit; `quota` says which
  (`writes_per_day` or `budget_units_per_day`), `limit` the configured value,
  and `retry_after` the seconds until 00:00 UTC.

What the agent's runs spend on **model calls** (tokens and US dollars, per day and month) has
its own four caps, on the same screen and the same route, answered with the same
`KITSUDEN_E_QUOTA_EXCEEDED`: see [spend.md](spend.md).

Over MCP, the HTTP request that carries the JSON-RPC message counts for the
per-minute limit, and each `tools/call` spends its own write and units; a tool
call over quota returns a tool error with the same problem.
A tool call made by an agent run in the engine (chat, actions, rules, kons'
`ctx.agents.run`) spends the same write and unit, and over quota the tool is
not run: the model gets the quota error as the tool's result.

Counters live in **Valkey** (shared by every API replica). If Valkey is
unavailable, the per-minute counter falls back to process memory and the daily
counters to the `agent_quota_usage` table in Postgres (only when the agent has
a daily limit). If neither can count: an agent with a daily limit is refused
(`KITSUDEN_E_QUOTA_EXCEEDED`, `retry_after` 60), so that an outage does not lift
its quota; one without a daily limit is let through, with a warning in the log.

Requests rejected by a permission still count: an agent that keeps hammering a
`403` is slowed down too. A request rejected by a daily quota is not charged.

**Replays are free.** A request that the [idempotency layer](../install/errors-and-retries.md#idempotency-key)
answers with the stored response (`Idempotent-Replayed: true`) executes
nothing and charges nothing: no request, write or unit. Before charging, the
API looks the `Idempotency-Key` up in the idempotency store; if a stored
response for the same request is there, the quota is skipped. As a safety net,
anything charged on entry is refunded when the response turns out to be a
replay. The same holds over MCP for kon SDK tools called again with the same
`idempotency_key`.

## Run settings

The model and the limits of the runs Kitsuden makes for the agent: a kon's `ctx.agents.run`, an
action of type `agent`, the playground. They do not touch what the agent does with its own key over
MCP or REST. Panel: **Agents → (an agent) → Limits & approval → Runs**.

| Field             | Default           | Range                                         | Server cap                        |
| ----------------- | ----------------- | --------------------------------------------- | --------------------------------- |
| `maxSteps`        | 5                 | 1 to 50 model turns                           | `AGENT_MAX_STEPS` (25)            |
| `maxOutputTokens` | 2048              | 256 to 32000 tokens per model answer          | `AGENT_MAX_OUTPUT_TOKENS` (16000) |
| `temperature`     | 0.7               | 0 to 2                                        |                                   |
| `provider`        | the server's      | `openai`, `anthropic`, `deepseek`, `ollama`   | needs its key on the server       |
| `model`           | the provider's    | up to 100 characters; not checked when saved  |                                   |
| `toolset`         | no kon operations | `kon:<id>`, `kon:<id>/<set>`, comma-separated |                                   |

- An agent without settings runs as before they existed.
- **The lower of the agent's value and the server's cap applies.** Saving a value over the cap is
  allowed, and the panel shows the one in use; a value out of range, or a provider without its key
  on the server, is a `422`. A run may ask for less (`limits`, [kons](../kons/README.md#limits)), never for more.
- A run still calling tools at its last step ends saying so, without an answer.
- **Ollama is always accepted**: it needs no key, so it is listed on every server and saving it is never
  refused. If no Ollama answers at `OLLAMA_BASE_URL` (`http://localhost:11434`), the agent's runs fail.
- **An agent whose provider lost its key fails its runs** with an error that names the provider. It is
  never answered by another model. Its other settings can still be saved.
- **With Anthropic, an answer length below 16,000 does not shorten anything**: the model's reasoning
  shares that budget, so the core never asks for less. An `AGENT_MAX_OUTPUT_TOKENS` below
  16,000 has no effect there either. What limits spending there is the agent's [spend caps](spend.md), the `token-limit` filter and, for tool calls, the agent's daily units. The temperature is not sent: current Claude models refuse it.
- More steps take longer. A run's credential still expires after `AGENT_RUN_CREDENTIAL_TTL` seconds
  (600), and its tools are then refused with an error that names the variable
  ([run credentials](dpop-and-short-tokens.md#run-credentials)).
- They are part of the agent's definition, so they are [versioned and restored](versions.md) with it,
  and every change is audited. An agent cannot change them, not even its own.

`toolset` is explained in [toolsets.md](toolsets.md#runs-inside-kitsuden).

## API reference

All under `/api/v1`, admin only:

| Method | Path                             |                                                                                                                                                  |
| ------ | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET`  | `/agent-access/catalog`          | presets, broad scopes (and what each opens), SDK operations by kon, datasets                                                                     |
| `GET`  | `/agents/:id/access`             | the merged view: every operation and dataset action with its state (`granted`, `denied`, `open`, `policy`, `none`) and the scope that decided it |
| `PUT`  | `/agents/:id/scopes`             | `{ "scopes": [...] }` replaces the list (validated)                                                                                              |
| `GET`  | `/agents/:id/keys`               | keys without secrets, with `status` (`active`, `expiring`, `expired`, `revoked`)                                                                 |
| `POST` | `/agents/:id/keys`               | `{ "name"?, "expiresInDays"? }` → `{ key, apiKey }`                                                                                              |
| `POST` | `/agents/:id/keys/:keyId/rotate` | `{ "graceHours"?, "expiresInDays"?, "name"? }` → `{ key, apiKey, previous }`                                                                     |
| `POST` | `/agents/:id/keys/:keyId/revoke` | → `{ key }`                                                                                                                                      |
| `GET`  | `/agents/:id/quotas`             | `{ limits, usage }`                                                                                                                              |
| `PUT`  | `/agents/:id/quotas`             | `{ "requestsPerMinute"?, "writesPerDay"?, "budgetUnitsPerDay"? }` (`null` = no daily limit)                                                      |
| `GET`  | `/agents/:id/run-settings`       | `{ settings, effective, caps, providers }`: what is set, what a run gets, the server caps, the providers it can use                              |
| `PUT`  | `/agents/:id/run-settings`       | the fields of [Run settings](#run-settings); only the ones sent change, `null` removes one                                                       |

**Keys expire by default.** A key created without `expiresInDays` (here, in
`POST /api/admin/agents`, `POST /api/admin/agents/:id/keys`, a rotation, or
`createAgent()`) expires after `AGENT_KEY_DEFAULT_EXPIRY_DAYS` days (90 unless
set; `0` restores keys that never expire). `"expiresInDays": null` asks for a
key that never expires; do that only for a key you will rotate by hand. Keys
issued before 2026-11-04 keep the expiry they had (often none): list them with
`GET /agents/:id/keys` and rotate the ones that matter. OAuth connections are
unaffected: their tokens already expire and rotate.

Example: an agent that can create blog posts and read one dataset, and nothing
else, with 500 writes a day:

```bash
curl -X PUT "$API/api/v1/agents/$AGENT/scopes" -H "Authorization: Bearer $ADMIN_KEY" \
  -H "Content-Type: application/json" \
  -d '{"scopes":["mcp:connect","kon:blog:create-post","datasets:clients:read"]}'

curl -X PUT "$API/api/v1/agents/$AGENT/quotas" -H "Authorization: Bearer $ADMIN_KEY" \
  -H "Content-Type: application/json" -d '{"writesPerDay":500}'
```

## Upgrading

- Migration `0047_agent_permissions_and_quotas.sql` adds the key columns
  (`name`, `revoked_at`, `revoked_by`, `rotated_from`), the quota columns and
  the `agent_quota_usage` table, with grants to `kitsuden_app`. It is
  idempotent.
- The RLS script (`rls-policies.sql`, applied by `migrate.ts` after the
  migrations, or by `apply-rls.ts`) adds `kitsuden_pattern_covers()`,
  `kitsuden_agent_opens_dataset()` and the `data_entries_agent_*` policies.
- Existing scopes keep their meaning. Before, saving scopes through
  `/api/admin/agents` silently dropped anything not matching `word:word`; now
  fine scopes are kept and invalid ones are rejected with the reason.
- Revoking a key through the old `DELETE /api/admin/agents/:id/keys/:keyId`
  now marks it revoked instead of deleting the row.
- Migration `0094_agent_api_keys_created_by.sql` adds `created_by` (no foreign
  key) and a partial index. It is idempotent. Existing keys keep `NULL` and
  keep working; rotate the ones that matter so they are tied to an admin. From
  then on, demoting or deleting that admin revokes them (see
  [Who minted a key](#who-minted-a-key)).
- Legacy core routes now have deny names (`core:<area>:<access>`, see
  [Core route names](#core-route-names)). No existing key changes unless it
  already carries a deny with a leading wildcard, such as `!*:write` or
  `!*:read`: that deny now also covers the matching legacy core routes, as it
  reads.
- Migration `0105_agent_run_settings.sql` adds `agent_identities.run_settings` (`{}` for every
  agent) and `0106_acting_agent_dataset_denials.sql` the policy that keeps an agent's dataset
  denials when it acts for a person. Both are idempotent. No existing agent has
  `user:on-behalf`, `admin` ones included.
- The per-minute limit used to answer `401` and was counted twice per MCP
  message; it now answers `429` and is counted once.
