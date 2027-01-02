# Plan: a kon reaches only its own tables

Status: step 0 and step 1 built (report, grants, and opt-in enforcement in the API; off by default). Written 2027-01-01 against core `8fa04bb` and kons `5da9bc7`.

## The gap

Row security separates **people**: a request runs in one transaction with the caller's id and
role, and the policies decide which rows that caller sees. Nothing separates **kons**. Every kon
runs its queries through the same Postgres role, so:

- inside a request, a kon can read any table the caller may read, whoever owns the table;
- with `ctx.db.asSystem(fn)` or `ctx.db.background(fn)` it runs as the system, which the policies
  of the system-only tables (`api_keys`, `agent_api_keys`, `kitsuden_secrets`, `actions`,
  `auth_users`…) accept. 20 of the 37 kons on main call `asSystem`.

A kon that builds one query badly, or a rule-driven step that takes a table name from input, has
the whole database behind it. The registry's signature says who published a kon, not what its
code reaches.

## What this plan does and does not give

It gives **containment for a kon that is honest and wrong**: a bug, an injection in one of its
queries, a query broader than intended. It stops at the kon's own tables.

It does **not** stop a hostile kon. A kon is code in the API's process: it can read
`process.env`, import a database driver and open its own connection. Nothing inside one process
fixes that. The boundary for code you do not trust is another process, which is the
[remote kon](remote-kons.md). This plan and that one are meant to be read together: roles for the
kons you run in-process, a remote kon for the ones you would not.

## Design: one Postgres role per kon

A role, not another `set_config` value of our own: the policies would have to read it, and every
table would need a policy per kon. A role is checked by Postgres itself, before any policy.

### What SET ROLE does not hold

The first draft of this plan said an injected expression cannot switch roles, because `SET ROLE`
is a statement of its own. **That is wrong, and step 0 found it** (Postgres 16,
`apps/api/src/tests/kon-roles-postgres.test.ts`): `role` is a setting, so
`SELECT set_config('role', 'none', true)` takes the transaction back to the role the connection
logged in with. What was measured:

| An injected expression…                                      | Result                                                     |
| ------------------------------------------------------------ | ---------------------------------------------------------- |
| lifts the role and reads another table in the SAME statement | refused: permissions are checked when the statement starts |
| lifts the role, and a LATER statement of the request reads   | that statement runs as the application's role              |

So `SET LOCAL ROLE` holds a query that names the wrong table, a query broader than meant, and an
injection that gets one statement. It does not hold an injection that gets two statements in one
request (the same injectable query run twice is enough). Only the role a connection **logged in
with** cannot be lifted from inside it. That gives two levels, and the plan keeps both:

- **Level 1, this plan**: `SET LOCAL ROLE` inside the request's transaction. Cheap, keeps the
  single transaction, stops mistakes. To be described as that and nothing more.
- **Level 2, for a kon that asks for it**: the kon's queries go through a connection that logged
  in as the kon's role (a small pool per such kon). Nothing inside it can leave the role. The
  cost is the shared transaction: the kon's writes and the core's no longer commit together, the
  same trade as the [remote kon](remote-kons.md), without leaving the process.

1. **A role per installed kon**: `kitsuden_kon_<short id>`, `NOLOGIN`, created by the installer
   (which already runs with the admin connection) when the kon is installed or migrated. The
   application role is made a member of it, so it may `SET ROLE` to it and nothing else changes
   for the core.

2. **Grants from the manifest.** `kon.json` already lists a kon's `tables`; the installer grants
   the role `SELECT, INSERT, UPDATE, DELETE` on those and `USAGE` on their sequences. Then, only
   what the manifest declares:

   | Declared in kon.json                           | Grant                                     |
   | ---------------------------------------------- | ----------------------------------------- |
   | `tables`                                       | full on its own tables                    |
   | a foreign key to another table                 | none: see below                           |
   | new `database.reads: ["auth_users(id, name)"]` | `SELECT` on those columns of a core table |
   | nothing                                        | no access                                 |

   A foreign key needs no grant. Postgres checks a reference as the owner of the referenced
   table, so a kon whose rows point at `auth_users` inserts them without reading `auth_users`
   (tested on Postgres 16, `apps/api/src/tests/kon-roles-postgres.test.ts`). Granting a read for
   every reference would hand four kons the whole user table. Reading what it points to is a
   separate wish, declared in `database.reads`.

   `EXECUTE` on the core's row-security helpers (`kitsuden_effective_staff`,
   `kitsuden_agent_can_in_kon`…) goes to every kon role: the policies call them.

3. **The role is set where the kon scope already is.** `runAsKon(konId, …)`
   (`lib/queue-kon-access.ts`) already wraps a kon's routes, its queue handlers and its workers so
   that queue and event access is checked per kon. The request transaction
   (`packages/engine/src/rls-request.ts`) reads `currentKon()` when it sends its deferred `BEGIN`
   and adds `SET LOCAL ROLE` to that same first round trip, next to the two `set_config` calls.
   `asSystem` keeps the role and only empties the user context: the kon acts for everyone, on its
   own tables. `background` and workers take a connection, `SET ROLE` for the length of the work
   and `RESET ROLE` before it goes back to the pool (the pool wrapper that makes transactions lazy
   is the place).

4. **The core's services keep the core's role.** `ctx.storage`, `ctx.secrets`, `ctx.connections`,
   `ctx.site`, mail and the queue are called by a kon but run the core's code. They leave the kon
   scope for the length of the call (`outsideKonScope`, which the queue worker already uses) and,
   where they write, use the global connection rather than the request transaction. Each of them
   needs a look: one that today writes inside the request transaction would be refused.

5. **Row security is unchanged.** The role decides which tables; the policies still decide which
   rows, for the same caller. A kon role is not a superuser and does not bypass them.

## What it would break today

Measured on kons main, not guessed:

- 8 kons name a core table in their TypeScript (`auth_users` mostly: display names for authors,
  students, members). They need `database.reads`, or the core helper that returns a display name
  for an id, which is the better answer.
- 4 kons have a foreign key to `auth_users` in their migrations. Nothing to do: the installer
  creates the key with its own connection, and the check at run time is the table owner's.
- 4 kons already declare `dependencies.references` to another kon's tables (cardsim, collection,
  conta, dms): references, so no grant either.
- 18 kons read `process.env`. Not a database matter, but it is the same question (what does this
  kon reach) and the reviewer of a registry release should see the list.

## Rollout

| Step | What                                                                                                                                         | Risk                     |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| 0    | **Report only.** Roles and grants are created; the kons' own test suite runs once as the kon role in CI and lists every `permission denied`. | None in production       |
| 1    | Fix what step 0 lists: declare reads, move core writes behind core services.                                                                 | Kon by kon               |
| 2    | `"database": { "isolation": "role" }` in kon.json turns it on for that kon. The generator (`kitsuden make kon`) writes it for new kons.      | Opt-in                   |
| 3    | The registry shows it, and a kon published by someone other than the project needs it to be installed without an explicit override.          | Third-party kons only    |
| 4    | On by default; `"isolation": "shared"` is the written exception, and the panel shows which kons have it.                                     | After the 37 pass step 0 |

## Step 0, as built (2027-01-01)

- `apps/api/src/lib/kon-roles.ts`: the role name, the grants from a manifest, the statements.
- `apps/api/scripts/kon-roles.ts report <kons dir>`: no database; per kon, the tables its code
  names outside its grants. On kons `5da9bc7`: 37 kons, 20 reach only their own tables, 17 name
  29 tables of the core (`media`, `auth_users`, `data_sets`, `data_entries`) or of another kon
  (blog → games, members, comments; koe → crm, ecommerce; lore → wiki, maps; wordpress → blog).
  A static reading: a word after FROM in a comment counts, a table name built at run time does
  not.
- `apps/api/scripts/kon-roles.ts apply <kons dir>`: creates the roles and grants on a database
  whose name contains "test". Nothing in the API switches to them.

## Step 1, as built (2027-01-01): the API runs a kon's own code as its role

Off unless two switches are on: `KITSUDEN_KON_ROLES=enforce` in the API's environment, and
`"database": { "isolation": "role" }` in the kon's kon.json. With either missing the kon runs as
before and none of the code below does anything for it.

- `packages/engine/src/db-role.ts`: which role the code that is running must query as
  (`runAsKonDb`, `withoutDbRole`), and the kons that have one.
- **Where the role applies.** Around the kon's own code only: an operation's `handle`, its event
  handlers, rule steps, schedules, workers and queue handlers. The rest of the same request
  (session, permission checks, audit, idempotency, the commit) stays the application's, and so do
  the services the core hands the kon (`ctx.*` other than `ctx.db`, and `h.can` / `h.authorize`).
- **How.** The request's transaction is one connection, so the role is changed per query:
  `LazyConnection` reads who is asking when the query is queued and sends `SET LOCAL ROLE` when
  that differs from the role the transaction is in. After a `ROLLBACK TO SAVEPOINT` the role is
  stated again, because the rollback undoes a `SET LOCAL ROLE` made inside the savepoint and the
  kon's next query would otherwise run as the application. Outside a request (`background`, a
  queue job) a pooled connection is set to the role while it is out and reset before it goes back;
  if the reset fails the connection is destroyed.
- Proven on Postgres 16 in `apps/api/src/tests/kon-role-enforced.test.ts`: own tables reached and
  `api_keys` refused inside the request's transaction; the core's queries before, after and
  between stay the application's, also when launched together; the role survives a rolled-back
  savepoint and `asSystem`; background work keeps it and the pool gets the connection back clean.

What it does not cover, today:

- A kon's legacy `createRouter` routes (not operations) run as the application.
- Engine functions a kon imports and calls directly (not through `ctx`) run as the kon: if they
  read a core table the kon did not declare, they are refused. Opt in kon by kon, with its tests.
- PGlite (lite mode) has no roles: the switch is ignored there.
- No kon in the kons repository has opted in, and none has had its tests run as its role.
- `scripts/kon-roles.ts apply` still refuses a database whose name lacks "test": creating the
  roles on a real installation is not built as a command.
- The limit in "What SET ROLE does not hold" stands: this contains a kon that is wrong, not one
  that means harm.

## Open questions

- **PGlite** (lite mode and the kons' tests): it supports roles and `SET ROLE`, but one
  connection serves everything. To check before step 0, not assumed.
- **Pool and prepared statements**: a statement prepared as one role and run as another. The
  drivers name prepared statements per connection; to test with two kons on one connection.
- **The cost of a third statement per request.** It rides in the same round trip as `BEGIN`, so
  the expected cost is none measurable; to confirm with the existing request benchmark.
- **A kon that is disabled and re-enabled, or renamed** (`formerIds`): the role follows the id,
  and grants are recomputed from the manifest at each install or migrate.
