# Installing a kon from the panel in one click

Status: **approved by the owner on 2026-12-24 ("approve as written") and
implemented.** The four questions the proposal asked were answered with its
recommendations; they are recorded under [decisions](#decisions).

An administrator can switch on, from the panel, a kon whose code is already on
disk (or baked into the Docker image). With this feature they can also install a
kon that is **not** on disk: from a signed registry, from the panel, with one
click after reviewing what it asks for. Nothing here names a kon: the core reads
what each kon declares in its signed `kon.json`.

## Contents

- [What "one click" means here](#what-one-click-means-here)
- [The flow](#the-flow)
- [Where the downloaded code lives](#where-the-downloaded-code-lives)
- [The kon's npm dependencies](#the-kons-npm-dependencies)
- [Mounting without a restart](#mounting-without-a-restart)
- [The registry client on the server](#the-registry-client-on-the-server)
- [The human approval step](#the-human-approval-step)
- [Rollback when migrations fail](#rollback-when-migrations-fail)
- [Removing a kon installed from the panel](#removing-a-kon-installed-from-the-panel)
- [Running someone else's code in the API process](#running-someone-elses-code-in-the-api-process)
- [Configuration](#configuration)
- [Out of scope for this version](#out-of-scope-for-this-version)
- [Decisions](#decisions)
- [Where it is in the code, and its tests](#where-it-is-in-the-code-and-its-tests)

## What "one click" means here

The administrator opens **Kons → Catalog**, picks a kon, sees one review screen
(what it declares, who signed it, what else it pulls in), and presses
**Install**. After that the kon is verified, migrated, mounted and switched on,
on every replica, with no restart and no image rebuild.

The click comes after a review screen, never before one. An agent never gets
the one click: it gets a proposal that a human approves.

Before this, getting new kon code in took the CLI (`kitsuden kon add`) and,
under Docker, an image rebuild. That path is unchanged and is still the way to
update a kon, or to install one this flow refuses.

## The flow

```
Panel: Catalog ──► GET  /api/kon-registry/kons            search the signed index
                   GET  /api/kon-registry/kons/:id        versions, signer, advisories
Panel: Review  ──► POST /api/kon-registry/plans           resolve + download + verify + check
                   ◄── plan: exact versions, sha256, permission diff, checks, warnings
Panel: Install ──► POST /api/kon-registry/plans/:id/install   (sensitive, admin, human only)
                   ├─ verify every stored package again, unpack into staging
                   ├─ reserve the install records (off)
                   ├─ ONE transaction: every migration + its history rows + the declared-table check
                   ├─ finish the records, move the folders into place, mount through the dispatcher
                   ├─ switch on (the `modules` row) only what mounted
                   └─ NOTIFY the other replicas
```

1. **Plan** (`POST /api/kon-registry/plans`, body `{ kon, range? }`). The server
   loads and verifies the index, resolves the kon and its kon dependencies,
   downloads and verifies every package, extracts each into a staging folder and
   runs the checks below. It stores the verified packages and the plan in the
   database (the plan for 15 minutes), so any replica can carry out the install,
   and deletes the staging folder. Nothing is installed and no kon code runs.
2. **Review.** The panel shows the plan: for each kon, its id, exact version,
   license, publisher name and key id, package hash, mount, tables, migration
   files, npm packages, and the permission diff as the CLI prints it, plus any
   warnings (advisories, a pre-release). A kon that can't be installed in one
   click shows why, and the button is disabled.
3. **Install** (`POST /api/kon-registry/plans/:id/install`, body
   `{ accept: { "<id>@<version>": "<sha256>" } }`). The body repeats the exact
   hashes the person saw. The server refuses if the plan expired, was used, or
   the hashes differ in any way. A plan installs once.

**Refusals at the plan step** (each with its reason):

- the kon is already installed another way (config file, `KITSUDEN_KONS`, the
  core), or already installed from the registry: updating is the CLI's job for
  now (`kitsuden kon update`);
- a third-party npm dependency is not in the image at a version that fits (see
  [dependencies](#the-kons-npm-dependencies), and how to build an image that has it);
- a migration has a statement that can't run inside a transaction
  (`CONCURRENTLY`, `VACUUM`, `ALTER SYSTEM`, `CREATE`/`DROP DATABASE`,
  `TABLESPACE`, a top-level `BEGIN`/`COMMIT`/`ROLLBACK`/`SAVEPOINT`), or a
  migration file name without its 4-digit prefix;
- a migration changes a function, type or table that exists and belongs to another
  database account: a panel install migrates with the limited DDL role, which owns
  only what it creates (a `DO` block is not read; if it fails, the install rolls back);
- its mount is not a valid kon mount (`konMountPathProblem`) or overlaps a route
  the core, a loaded kon or a hot-installed kon already serves;
- the API runs under Node and the kon ships no `index.js` (Bun loads the
  TypeScript source; Node does not);
- the package is unsigned, or signed by a key outside
  `KITSUDEN_KON_TRUSTED_PUBLISHERS` when that list is set; any verification
  failure (index signature, serial older than one already seen, expired index,
  size, SHA-256, publisher signature, content hash, manifest) answers `502` and
  stores nothing.

Each refusal is in `problems` in words and in `issues` for a program: `kon`,
`code` (`npm_missing`, `migration_not_transactional`, `migration_not_owner`, `runtime_needs_bun`,
`mount_taken`, `removed_until_restart`, `unsigned`), `remedy` (`image`: build an image that has it;
`cli`: `kitsuden kon add`; `restart`: restart the API; `none`) and, where it names things, `detail`.

**Not a refusal: a kon that waits for a restart.** A kon that claims names
settled across all kons at startup (event namespaces, queue
`formerNames`/`coreQueues`, `contracts`, `formerIds`) installs like any other:
verified, migrated and switched on. It is not imported or mounted until the API
next starts, because its claims would be missing until then; nor is a kon that
needs it. The plan says so (`activation: "restart"`, `restartReason`,
`requiresRestart`), and until the restart its paths answer `503` with
`reason: "kon_waits_for_restart"`.

**Before the plan**, the catalog already tells what to expect (`panel.status`:
`now`, `restart`, `needs_image`, `unknown`), from the `listing` the signed index
carries for each version: name, category, maturity, icon, keywords, npm packages
and claimed names. It is an early answer; the plan checks the package itself.

Errors use the shared catalog codes (`KITSUDEN_E_CONFLICT`,
`KITSUDEN_E_UNAVAILABLE`, `KITSUDEN_E_BAD_GATEWAY`, `KITSUDEN_E_NOT_FOUND`…)
with a finer `reason` (`plan_expired`, `plan_mismatch`, `not_installable`,
`migration_failed`, `verification_failed`, `already_installed`…) and, where
there is one, a `hint`.

## Where the downloaded code lives

**The database holds the truth, the disk is a cache.**

- The verified package (`.tgz` and its minisign signature, at most 20 MiB by the
  registry's own limit) is stored, content-addressed, in `kon_packages(sha256
PK, kon_id, version, tgz bytea, signature, key_id, public_key, content_hash,
created_at)`. It is written at the plan step; a package no install record and
  no valid plan refers to is swept after an hour.
- `installed_kons` has the source value `registry` and the columns that make a
  row a lockfile entry: `registry`, `sha256`, `content_hash`, `key_id`,
  `requested_range`. Its `manifest` column holds the normalized manifest, the
  baseline for the permission diff of a later version.
- `kon_install_plans` holds what an administrator reviewed, for 15 minutes.
- `kon_registry_state(registry PK, url, key_id, serial, checked_at, revoked)`
  holds the highest index `serial` seen (the server's equivalent of the floor the
  CLI keeps in `kitsuden.kons.lock`) and the last revocation check.

All four are system-only under RLS (`rls-system-only.sql`): the API reads and
writes them after its own admin check. Migration `0104_kon_registry_install.sql`.

Every replica materializes the code into `apps/api/.kitsuden/kons/<id>/`, once
at startup (before the loader lists installed kons) and when it hears of a new
install. Before writing, it **verifies again** from what the database holds:
SHA-256, the publisher signature against the stored public key, the key's
ownership in a minimal index built from the stored values, and the content hash
after extraction. A folder whose files already match is reused; one that does
not is replaced. A kon that fails verification on a replica is left out there
and reported, never loaded.

The folder is named by id, not by version, because the history rows of a kon's
migrations are named from its folder (`<id>/<file>`): a versioned folder would
make the next version re-run them. Updates are out of scope, so one folder per
kon is enough.

Why the database and not the alternatives:

- **A shared volume** works only where the platform offers one that every
  replica can mount, and becomes one more thing to back up and keep in step with
  the database.
- **Object storage** (S3/R2) is optional in an install; a kon install should not
  depend on it, and it would need a second consistency rule.
- **The database** is already shared by every replica and already backed up. A
  restore brings back the kons and their tables in the same state.

Why `apps/api/.kitsuden/kons/`: it is writable in the image (it is created and
owned by `bun` in `docker/Dockerfile.prod`), and module resolution walks up from
the kon's folder through `apps/api/node_modules` and `/app/node_modules`, so the
kon finds the packages the image already has. `KITSUDEN_KON_REGISTRY_DIR` moves
it.

A kon that needs another imports it by package name (`@kitsuden/kon-formulas`), so
each installed kon whose package is named after its id gets a link in
`kons/node_modules/` to its own folder (`linkKons` in `materialize.ts`).

The image stays immutable. A redeployed container starts with an empty cache
and rebuilds it from the database at startup.

## The kon's npm dependencies

The API never runs `npm` or `pnpm`. Installing packages at runtime would run
their lifecycle scripts inside the API container, reach the npm registry at
install time, and give each replica its own result.

Each dependency in the kon's `package.json` (and `optionalDependencies`) must
already be provided:

- `@kitsuden/*` packages are the host's (the engine is shared through
  `lib/kon-engine-alias.ts`).
- Any other package must resolve from the kon's folder to a copy already in the
  image, at a version that satisfies the kon's range. The plan step checks this
  with `createRequire` from the kon's folder (its `package.json`, else its entry
  point, walking up to the nearest `package.json`) and the registry's semver
  code.

A kon that needs a package the image does not have is refused with the list of
what is missing and the way out: `kitsuden kon add` and an image rebuild. On the
kons of `Kitsuden/kitsuden-kons` today, the third-party packages are mostly
`@paralleldrive/cuid2` and `@hono/zod-validator`, which the image has; a few
(`exceljs`, `pdfkit`, `decimal.js`, `dayjs`, `date-fns`, `re2js`) are not in the
core, so the kons that use them need an image built with them.

### An image with the packages a kon needs

Name them when building the API image:

```bash
docker build -f docker/Dockerfile.prod --target api \
  --build-arg KITSUDEN_KON_PACKAGES="exceljs@^4.4.0 pdfkit@^0.14.0" .
```

They are installed at build time, with no lifecycle scripts, into
`/app/apps/node_modules`, which a kon's folder reaches after the core's own
packages: one the core already has always wins. The review screen gives the exact
argument for the kon being reviewed. Empty by default, so the public image does
not change.

## Mounting without a restart

**One generic catch-all, registered as the last route** (`lib/hot-kons.ts`).

In `apps/api/src/index.ts`, after every other route (core, kons, the docs and the
agent guide) and right before the server starts, the core registers
`app.all("/api/*", dispatchHotKon)`. Hono runs handlers in the order they were
registered, so it reaches this one only for a request that no earlier route
answered, and a route registered after it would never be reached:
`tests/unit/hot-kon-dispatcher-is-last.test.ts` fails if one is. The dispatcher
looks the path up in its table of hot-installed kons (longest mount wins):

- no match → `c.notFound()`: the same 404, with the same suggestions, as before;
- a kon that is installed but could not be mounted on this replica → `503` with
  the reason, instead of a 404 that looks like a missing route;
- a kon that is switched off in `modules` → `404 Kon not activated`;
- otherwise the request goes to that kon, inside `runAsKon`, with the identity the
  API already resolved (`envForTheKon`).

Each hot-installed kon runs inside a small Hono **shell** built when it is
mounted. The shell is a new app, so middleware can still be added to it:

- `withHostContext`, then the same RLS transaction (`withTransactionalRLS`) as a
  kon mounted at startup;
- its declared rate limits, with `applyRateLimitRules`: unlike a deferred kon, a
  kon installed from the panel **has its rate limits from the first request**;
- the kon's router at its full mount path, with the kon error translator;
- its gates and own body limits go in through `registerKonHttp`, which the
  pipeline reads on every request;
- its operations are registered for MCP and the API docs, and its router in the
  route registry, by the same `buildKonRouter` that `deferred-kons.ts` uses (the
  load path is shared, not copied).

The mount path follows the loader's order: the code's `mountPath`, then the
manifest's `mount.path`, then `/api/custom/<id>`. The plan checks the manifest's
path. The code's path can only be read by importing the kon, which runs its code,
so that happens after the human approved and the migrations committed; if it
disagrees with the manifest, the mount is refused before the kon is announced and
the kon stays installed and off, with the reason. After a restart the normal
loader mounts the kon itself, at the same path, because registry kons join
`listInstalledKons()` with source `registry`.

**Other replicas** learn of an install through `NOTIFY kitsuden_kons` (the
existing `lib/postgres-listen.ts` connection) and, if that is down, through a
30-second poll. Each one materializes, verifies and mounts on its own, and takes
out what was removed.

**Fallback: a restart.** With `KITSUDEN_KON_HOT_MOUNT=false` the install still
commits, the kon is switched on, and the panel says a restart is needed: a
rolling restart (with the drain of `docs/install/replicas.md`, Kitsuden/kitsuden#120)
brings every replica up with the kon loaded normally.

Two limits that stay:

- Bun cannot unload a module. Removing a kon takes its routes out at once, but
  its code stays in memory until a restart.
- The catch-all is one `ALL /api/*` route at the end of the table, which the
  authorization matrix already ignores. `lib/legacy-routes.ts` gets no entry: the
  dispatcher only forwards to kon routes that carry their own operation metadata.

## The registry client on the server

The server reuses the CLI's verification code, not a copy of it.
`packages/cli/src/registry/` imports only `node:` built-ins and its own files.
The API imports it through one file, `lib/kon-registry/registry-code.ts`, and
`docker/Dockerfile.prod` copies that folder into the runtime image. A guard test
(`tests/unit/kon-registry-code-imports.test.ts`) fails if a file there starts
importing anything else, or if another API file reaches into it directly.

`prepareInstall()` took a project root because the CLI keeps its staging, cache
and lockfile there. It now also takes the chosen registry, the lockfile view and
the folders as options, with the CLI's previous values as defaults, and returns
each package's bytes and signature. The CLI's commands are unchanged.

On the server:

- staging and cache are under `apps/api/.kitsuden/` (`registry-staging/`,
  `kons-cache/`);
- the "lockfile" is read from the `installed_kons` registry rows, and the serial
  floor from `kon_registry_state`;
- unsigned packages are never accepted; there is no switch for it;
- downloads follow the CLI's rules: `https` only (plain `http` only to this
  machine), no credentials in the URL, no redirects, a 30-second timeout, size
  limits, and package paths that must stay inside the registry. `file://` is
  accepted, for a registry folder on the server (development and tests).

The endpoints are SDK operations of the core (`kon-registry`, `defineOperation`

- `registerCoreOperations`), all with `permission: { roles: ["admin"] }`, behind
  the admin gate on `/api/kon-registry`:

| Operation                      | Method and route                           | Notes                                                     |
| ------------------------------ | ------------------------------------------ | --------------------------------------------------------- |
| `get-kon-registry`             | `GET /api/kon-registry`                    | configured or not, which registry, the last revocations   |
| `list-registry-kons`           | `GET /api/kon-registry/kons?q=`            | verifies the index on every call                          |
| `get-registry-kon`             | `GET /api/kon-registry/kons/:id`           | versions with yanked and revoked marks, advisories        |
| `plan-kon-install`             | `POST /api/kon-registry/plans`             | downloads and verifies, installs nothing                  |
| `get-kon-install-plan`         | `GET /api/kon-registry/plans/:id`          | with `used` and `expired`                                 |
| `install-kon-plan`             | `POST /api/kon-registry/plans/:id/install` | **sensitive**; an agent always gets a proposal            |
| `list-installed-registry-kons` | `GET /api/kon-registry/installed`          | with whether each is mounted on this replica, and why not |
| `check-kon-revocations`        | `POST /api/kon-registry/revocations/check` | alerts only                                               |
| `remove-registry-kon`          | `DELETE /api/kon-registry/installed/:id`   | **sensitive**; an agent always gets a proposal            |

Installs, failed installs and removals are written to the audit log
(`kon_installed`, `kon_install_failed`, `kon_removed`) with the kon, version,
SHA-256, publisher key id, the person, and the agent when it was an approved
proposal.

## The human approval step

**In the panel.** The review screen is the approval. The Install button sends
the hashes the screen showed, so what installs is exactly what was reviewed.
With `KITSUDEN_ADMIN_MFA=required` the admin session already went through a
second factor. There is no per-action MFA check in the core, and this feature
does not add one.

**When an agent asks.** `install-kon-plan` and `remove-registry-kon` always need
a human, whatever the approvals settings say. The handler checks it itself,
because `approvalGate()` lets everything through when approvals are switched
off:

- if the caller is an agent and the request is not the replay of an approved
  proposal (`internalExecutionOf(c)`), the handler stores a proposal
  (`createProposal`, reason `sensitive`) whose body pins the plan and its
  `id@version → sha256` map, with the plan's kons, publishers and permission
  diff as what the reviewer sees, and answers `202` with
  `KITSUDEN_E_APPROVAL_REQUIRED`;
- a request that could not be installed anyway (no such plan, expired, other
  hashes, `installable: false`) is refused at once: nobody is asked to approve it;
- when a human approves, the request is replayed and checked like any install.
  An approval may come days later (proposals wait 7 days by default), so an
  expired plan is made again for the same versions: the index and every package
  are verified anew, a version yanked or revoked meanwhile is refused, and the
  install goes on only if every hash is the approved one (`planForApproval`).
  Expired plans are kept 31 days for this.

The agent reads the result in its proposal (`GET /api/proposals/:id`). Each kon
there, as in the panel's answer, has `next`: where its part of the agent guide is,
the scopes its operations use (a key gets them only when a person grants them),
and its settings.

An agent with an admin key can search the catalog and make a plan, which only
downloads and verifies. Only a human can approve the proposal, under the existing
rules of `reasonNotToApprove` (for example, the human who sponsors the agent
can't approve its proposals).

## Rollback when migrations fail

Kon migrations run on the DDL connection when `DATABASE_DDL_URL` is set, a
limited role that can create tables but cannot write the core's tables. So the
install records and the migrations can't share one transaction. The install
wraps the migrations instead (`lib/kon-registry/install.ts`):

1. every package is verified again from the database and unpacked into a staging
   folder; the plan is taken (a plan installs once);
2. **reserve**: the `installed_kons` rows go in with `enabled = false`, in one
   transaction on the app's connection. The unique index on `kon_id` stops two
   installs of the same kon, on any replica;
3. **migrate**: every migration of every kon in the plan, with its
   `kitsuden_migrations` history rows and the check that each table the kon
   declares now exists, in **one transaction** on the DDL connection
   (`applyMigrationsAtomically`);
4. **finish**: the rows become `enabled = true` and the kons get their `modules`
   row, switched off;
5. the staged folders move into place, the kons are mounted, and only a kon that
   mounted is switched on.

PostgreSQL DDL is transactional: if any statement of step 3 fails, nothing of
it stays, and the rows of step 2 are deleted. The panel shows the database's
message with the file and statement (`withDiagnosis`). No table, no history row,
no install record, nothing mounted: the database is as it was before the click.
Only the verified package stays in `kon_packages` until it is swept.

The statements that can't run inside a transaction are refused at the plan step,
so they never get here.

**Failures after the commit** (the import throws, `onStartup` throws, the code
declares a different mount): the tables and the install record stay, the kon is
**not** switched on, and the result says why. Committed DDL is not undone
automatically; the administrator removes the kon (below).

## Removing a kon installed from the panel

`DELETE /api/kon-registry/installed/:id` (the **Remove** button) switches the
kon off, deletes its install record and its folder, takes its routes out of the
dispatcher at once and tells the other replicas. It refuses while an installed
kon depends on it. Its **tables stay** with their data, and the answer names them
(`tablesKept`, which the panel shows): installing the kon again finds them, and
its migrations are not run twice. **Kons** does not list them for purging: that
flow only knows kons whose files are on disk. Drop them by hand if you want them
gone.

Its code stays in memory until a restart. A kon that was loaded at startup keeps
its routes until then, behind a 404 that says it was removed (`Kon not
installed`), on every replica; the API refuses to switch it back on.

## Running someone else's code in the API process

A kon runs inside the API process with the API's privileges. Kitsuden does not
sandbox kon code. One-click install makes that easier to reach, so it is
guarded:

- **Off by default.** It works only when the operator sets a registry URL and
  its public key in the environment. The root of trust lives in the deployment's
  environment, not in the database, so a stolen admin session can't point the
  server at another registry.
- **Signed publishers only.** There is no unsigned path on the server. The
  operator can narrow trust further with `KITSUDEN_KON_TRUSTED_PUBLISHERS`.
- **Admins only, a human always.** Agents get a proposal.
- **Verified again on every replica**, at every materialization, from the bytes
  in the database.
- **Revocations are checked again later.** Once a day (and on
  **Check revocations** in the catalog) the server reloads the index. An
  installed version that is now revoked, or signed by a revoked key, is shown in
  the catalog and logged. It is **not** switched off automatically (the owner's
  decision): it keeps running until an administrator removes it.

**What a valid signature does not protect against:**

- **Malicious or careless code from a legitimate publisher.** The signature says
  who published the bytes, not that they are safe. Once loaded, a kon can read
  every environment variable (database URL, auth secret, the secrets key), open
  its own database connection outside RLS, read and write the writable folders,
  call any host, and patch the engine's functions in memory. The declared
  `permissions` are a signed consent record, not a runtime limit.
- **A stolen publisher key**, until the registry revokes it. Anything it signed
  before the revocation and that is already installed keeps running until
  someone acts on the alert.
- **A stolen registry key.** It can add publisher keys and sign any index. The
  operator rotates it out of band by changing the environment.
- **The npm packages the kon uses.** The signature covers the kon's own files.
  Its third-party packages are the ones the image already has, so they are as
  trusted as the image, no more.
- **Old but valid versions.** `serial` and `expires` stop a host from serving an
  old index for long, but they don't stop an admin from installing an old version
  that is still listed and not yanked.
- **Mistakes in the review.** The diff shows what the kon declares. If the admin
  approves a kon that asks for too much, the system does what it was told.

The only real boundary for untrusted code would be a separate process or sandbox
per kon. That is a larger project and not part of this feature. Until then the
rule stays the one in [registry.md](registry.md): review the code of a kon you
don't trust.

## Configuration

| Variable                          | Meaning                                                                                         |
| --------------------------------- | ----------------------------------------------------------------------------------------------- |
| `KITSUDEN_KON_REGISTRY`           | `official`: the official registry's URL, by name. An explicit URL wins.                         |
| `KITSUDEN_KON_REGISTRY_URL`       | `https://…/index.json` (or `file://…` for a folder on the server). Unset: the catalog is off.   |
| `KITSUDEN_KON_REGISTRY_KEY`       | The registry's public key: the path of its `.pub` file, its text, or its base64 line. Required. |
| `KITSUDEN_KON_REGISTRY_NAME`      | Name used in the records. Default `default`.                                                    |
| `KITSUDEN_KON_TRUSTED_PUBLISHERS` | Optional comma-separated publisher key ids (16 hex); anything else is refused.                  |
| `KITSUDEN_KON_HOT_MOUNT`          | `true` (default), or `false` to mount at the next (rolling) restart instead.                    |
| `KITSUDEN_KON_REGISTRY_DIR`       | Where the cache, staging and kon folders go. Default `apps/api/.kitsuden`.                      |

With `KITSUDEN_KON_REGISTRY=official`, `KITSUDEN_KON_REGISTRY_KEY` is not needed:
the official registry's public key (key id `EAB2AEC68F688986`) is built into the
core, and a key given here never replaces it.

## Out of scope for this version

- **Updating** a kon from the panel. Bun keeps the old code in memory, so an
  update needs a restart. It will reuse the same plan and diff, plus the widening
  rule the CLI has (`--accept-wider` becomes a second confirmation).
- Installing npm packages at runtime (they go into the image, see above), kons
  that need a build step, or (under Node) TypeScript sources only.
- Git or folder sources from the panel. Those stay CLI-only.
- Hosting a public registry, and publishing. Both stay the owner's.
- Applying declared rate limits to today's deferred kons hot. The shell makes
  that possible later, as a separate change.

## Decisions

The owner approved the proposal as written on 2026-12-24, which settles its four
questions with the recommended answers:

1. **Package bytes in the database**, not object storage.
2. **Revoked after install: alert only.** No automatic switch-off in this
   version.
3. **Agents may plan and propose installs**, always behind human approval.
4. **Removing** a panel-installed kon is part of this version.

## Where it is in the code, and its tests

- `apps/api/src/db/migrations/0104_kon_registry_install.sql`, `schema-core.ts`,
  `rls-system-only.sql`
- `packages/cli/src/registry/client.ts`: the options above
- `apps/api/src/lib/kon-registry/`: `config.ts` (environment), `plan.ts`,
  `checks.ts`, `store.ts`, `materialize.ts`, `install.ts` (install and remove),
  `catalog.ts` (catalog, revocations, daily sweep), `places.ts`,
  `registry-code.ts`
- `apps/api/src/lib/hot-kons.ts`: dispatcher, shells, replica sync;
  `lib/deferred-kons.ts` shares `buildKonRouter`; `lib/installed-kons.ts` lists
  registry kons for the loader
- `apps/api/src/routes/kon-registry.ts`; the SDK clients in `packages/sdk` and
  `packages/sdk-python`
- `packages/admin/src/views/KonCatalog.svelte`: Kons → Catalog

`tests/unit/kon-one-click-install.test.ts` builds a signed registry in a temp
folder with the CLI's own `publish` and runs on PGlite:

- the plan verifies and describes the kon, stores its package, installs nothing;
- refused: an npm package the image lacks, a `CONCURRENTLY` migration, a taken
  mount, an index signed by another key;
- install: other hashes refused; tables created; the kon answers through the
  catch-all on an app that already served requests; an unknown path gets the same
  404; its rate limit returns 429 from the first requests; a plan installs once;
- a migration that fails at its second statement leaves no table, no record and
  no mount;
- tampered package bytes are refused by the replica's verification;
- remove takes the routes out at once and keeps the tables;
- an agent gets `202 KITSUDEN_E_APPROVAL_REQUIRED` with approvals switched off;
- an id that is not a plan's gets 404, not 500.

- a kon with names settled at startup installs, waits (503 with its reason), and so
  does the kon that needs it; every refusal has its code and remedy;
- the catalog says what installs from here before any download;
- an approval after the plan's 15 minutes is verified again and refused if the
  version was yanked; an agent's request that could not be installed makes no
  proposal.

Not covered by an automated test yet: the approved replay of an agent's proposal
through HTTP, a second process materializing from an empty cache at startup, the
normal loader mounting the kon after a restart, a stale serial, a yanked version,
`KITSUDEN_KON_TRUSTED_PUBLISHERS`, and the kon's gate.
