# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

> **Before updating a server with kon-assistant bots:** a bot with a tool group (`toolset`) starts using
> it, and may write as well as read. See the first item of "Changed".

### Security

- **Saving an agent's settings no longer brings back its old permissions.** The settings tab sent the
  whole agent as it was when the page opened, scopes included: after changing its permissions in the
  same visit, saving its name or description restored the earlier ones. It now sends only its fields.
- **Presence rooms are authorized.** Any signed-in account, readers included, could enter any
  presence room and see who was there. A kon's room (`kon:<short>:<rest>`) now follows that
  kon's channel authorizer, any other room is for admins and editors, the session is re-read
  before entering, and the minute sweep takes a socket out of a room it may no longer be in.
- **A tool action with the name of a kon operation is held for approval as itself.** In a run of
  the engine that was not offered the operation, approval was decided for the operation: the
  action ran without waiting for a person when the operation needed no approval (a read, for
  example), was closed to the agent or did not take those arguments. Otherwise the proposal
  described the operation, and approving it ran the operation. The proposal is now the action's,
  only an admin approves it, and approving runs what was held. Proposals already pending keep what
  they describe: if you have a tool action and an operation of the same name, review them.

### Added

- **Incoming webhooks in the panel.** Actions → New webhook → Incoming creates one (name, slug,
  HMAC or bearer, signature scheme, a generated secret) and shows its address, its secret once and
  its event, `webhook:<slug>`. From there or from the row's menu, "Create a rule for it" opens the
  rule editor on that event; `GET /api/automation/catalog` lists each active webhook's event.
- **A kon's own code can run as its Postgres role** (opt-in, off by default:
  `KITSUDEN_KON_ROLES=enforce` and `"database": { "isolation": "role" }` in kon.json). The role
  applies to the kon's handlers, not to the core's work in the same request. What it covers and
  what it does not: `docs/plans/kon-database-isolation.md`.
- **Remote kons, first version.** A kon.json with `"kitsuden": { "runtime": "remote" }` declares
  its operations as data and the core forwards each validated call, signed, to the kon's service.
  No code of the package is loaded. The per-call API token and the install plan are not built:
  `docs/plans/remote-kons.md`.
- **Incoming webhooks have a public address.** A `webhook_in` action could only be run by an
  administrator, who wrote the "request" inside the call: no provider could reach it. Now
  `POST /api/hooks/<slug>` receives the real request, checks the action's HMAC signature or bearer
  token over the raw bytes, and runs every action that listens to the event `webhook:<slug>` (a
  rule, a `code` action, an agent). A request that fails the check leaves nothing on the action, so
  unsigned requests cannot pause it; what is recorded never carries the signature, the token or a
  cookie. A delivery the provider sends twice (same delivery id header) runs once.
  `config.signatureScheme` takes `stripe` and `standard-webhooks` besides the plain body
  signature; both refuse a delivery more than five minutes old. The event source `webhook:` is
  reserved: a kon cannot emit it. See [automation](docs/automation.md#incoming-webhooks).

- **A Postgres role per kon: report and grants.**
  `apps/api/scripts/kon-roles.ts report <kons dir>` lists, per kon, the tables its code names
  outside its own and outside `database.reads` in its kon.json; `apply` creates
  `kitsuden_kon_<short id>` with exactly those grants on a database whose name contains "test".
  The API uses them only for a kon that opted in (above). See the
  [plan](docs/plans/kon-database-isolation.md), which also records what a role set with
  `SET LOCAL ROLE` does not hold.

- **A kon can ship its own pages for a website.** A template project's `setup` lays each
  kon's `site/` folder over the project's `site/`, keeping any file the project already has.
  The worlds template no longer carries kon-lore's client nor its entity and timeline pages:
  kon-lore 0.2 ships them (with the family, the graph and the era bands), so a change to them
  needs no core release. `/world?q=` searches the lore. Merge order: the kons change first.
- **A step per model call in a run's trace.** Every call a run makes to a model is an `llm_call`
  step of its own with its tokens, latency, cost (`cost_micro_usd`), model and finish reason, and a
  trace's totals are the sum of its steps. Before, a run wrote one step with its totals. The panel
  shows the cost of a trace and of each call. See [docs/agents/spend.md](docs/agents/spend.md).
- **Spend caps per agent.** Tokens and US dollars per UTC day and month on what an agent's runs
  spend on model calls, set with its other quotas (`PUT /api/v1/agents/:id/quotas`: `modelTokensPerDay`,
  `modelTokensPerMonth`, `modelSpendUsdPerDay`, `modelSpendUsdPerMonth`), answered with
  `KITSUDEN_E_QUOTA_EXCEEDED`. A cap stops the next model call: the one that crosses it is paid.
  Migration `0108`.
- **`KITSUDEN_MODEL_PRICES`**: your own price per model (US dollars per million tokens), used for the
  cost on traces and for the dollar caps. A model without a price has an unknown cost, not zero,
  and is refused to an agent with a dollar cap.
- **`kitsuden kon eval <kon>`: evals for the author of a kon.** A kon ships cases in
  `evals/<name>.eval.json`: a request in plain words, the calls of a right solution and checks on
  what it leaves. The command runs them in a disposable lite instance, over MCP, as an agent with the
  tool group and scopes of the case. Two free runs validate the cases: the solution must pass and an
  agent that does nothing must fail; otherwise it exits 1. `--model --yes` with `--max-usd` or
  `--max-tokens` also runs the instance's Agent Engine and reports tokens and cost; it spends
  money. `--harness internal` runs the same files in a kons repository's own harness, which also
  takes SQL. See [docs/kons/evals.md](docs/kons/evals.md).
- **One command to a panel in the browser.** `npm create kitsuden@latest my-app`, in a terminal,
  now writes the project, runs `bun install` and `bun run dev`, and the admin panel opens in the
  browser once the server answers: its first screen creates the first administrator. `--yes`,
  the new `--no-start` and a run with no terminal only write the files, as before.
  - `@kitsuden/server` ships the admin panel and serves it on the API's own address (`/` is the
    panel, `/api/…` the API), with the same `Content-Security-Policy` and security headers as the
    Docker install's proxies. The API's root routes (`/api/`, `/llms.txt`, `/media/`,
    `/.well-known/`, `/live`, `/ready`, `/health`, `/metrics`, `/slo`) are never answered by the
    panel, and an unknown `/api/…` route keeps its JSON 404. `ADMIN_URL` defaults to the server's
    address; `kitsuden-server start --no-panel` serves the API only.
  - `kitsuden dev` opens the panel once per run (not on each restart), only at a terminal,
    without `CI`, when the server listens on this machine's own names (not on another `HOST`),
    and not with the new `--no-open`.
  - A new app project's `.env` carries `ADMIN_URL=http://localhost:<port>`.
  - `install.sh` and `install.ps1` print a link that opens the panel's first screen with the
    setup token filled in (`…/#setup-token=…`, in the fragment, so it reaches no server log), and
    open it in the browser on a desktop; `--no-open` / `-NoOpen` skips that, and so do CI and SSH
    sessions.
- **Agents run by Kitsuden can use the kons' operations.** A run of the engine (`ctx.agents.run`, an
  action of type `agent`, the playground) gets the operations of the toolset it names, or of the one
  in its agent's run settings: `kon:<id>` or `kon:<id>/<set>`, through the same authorization, quota,
  approval and wrapping as over MCP. With both, only what is in both; with neither, none, as before.
  Results over 100,000 characters are cut with a note. See "Changed" before updating: they
  write too ([docs/agents/toolsets.md](docs/agents/toolsets.md#runs-inside-kitsuden)).
- **Agents acting for the person who asks.** With `ctx.agents.requester()` and `asRequester`, a run
  reads that person's rows, with the operations allowed to both the agent and the person. It needs
  the new scope `user:on-behalf`, which `admin` and wildcards do not give, and works only with `GET`
  operations their kon marks `delegable: true`. The agent's denials keep winning, on dataset rows
  too. Traces and audit keep which tools ran and for whom, not what was read. No operation is
  delegable until its kon says so
  ([docs/agents/on-behalf.md](docs/agents/on-behalf.md)).
- **Model and limits per agent.** Agents → (an agent) → Limits & approval → Runs, or
  `GET`/`PUT /api/v1/agents/:id/run-settings`: steps, answer length, temperature, provider, model and
  kon tools. They are versioned and restored with the agent. `AGENT_MAX_STEPS` (25) and
  `AGENT_MAX_OUTPUT_TOKENS` (16000) are the server's caps; a kon can lower them for one run with
  `limits`. An agent without settings keeps the values there were: 5 steps, 2048 tokens, 0.7
  ([docs/agents/permissions.md](docs/agents/permissions.md#run-settings)).
- **Runs that return validated data.** `output: { name, schema }` in `ctx.agents.run`: after using its
  tools, the agent answers as JSON for a Zod schema, with up to 3 attempts, and the kon gets `data`,
  or `outputError` or `blocked` with the reason
  ([docs/kons/README.md](docs/kons/README.md#an-answer-as-data-output)).
- **`ctx.agents.supports`** tells a kon which of these the core has. A kon that uses `asRequester`
  must check it: an older core ignores the field and runs as the agent.
- Migrations `0105_agent_run_settings.sql` (the `run_settings` column, part of each version) and
  `0106_acting_agent_dataset_denials.sql` (a policy on `data_entries` for runs on behalf of a person;
  it changes nothing for anybody else).
- **More kons install from the panel, and the catalog says which.** Kons → Catalog shows each
  kon's name, category and maturity, filters by them, and tells before any download whether it
  installs here, waits for a restart or needs npm packages the image lacks. A kon that claims names
  settled at startup is no longer refused: it installs and starts answering after the next restart.
  `KITSUDEN_KON_PACKAGES` builds an API image with the npm packages kons need. After an install the
  panel keeps on screen what is left to do.
- **The official kon registry, by name.** Set `KITSUDEN_KON_REGISTRY=official` in the API, or
  pass `--registry official` to the CLI. Its public key is built in (key id EAB2AEC68F688986), so
  the name is enough; `KITSUDEN_KON_REGISTRY_KEY` never replaces it.
- **Agents install kons end to end.** The agent guide has the recipe; a plan's refusals carry a
  `code` and a `remedy`; an approval works after the plan's 15 minutes (everything is verified
  again, for the same hashes); a request that could not be installed is refused instead of proposed;
  and the result says where the new kon's guide is and which scopes it uses.
- **Agents look for an existing kon before building one.** `kitsuden kon search <words>`, with no
  registry configured, searches the kon catalog that a kons repository publishes (`catalog.json`,
  and `catalog/<id>.json` for each kon's operations): a local kons repository first, else the
  official one on GitHub, or `--catalog` / `KITSUDEN_KON_CATALOG`. It ranks the kons by the words
  they mention in their id, name, keywords, features, tables, description and operations, and
  works outside a Kitsuden project. `kitsuden make kon <name>` warns, without stopping, when the
  catalog has a kon with that name or one that looks close. The `kitsuden` skill, `AGENTS.md` and
  the "Building something new" section of `llms.txt` now say to search first and to propose
  installing or extending a kon before building a new one. Guide: `docs/kons/installing.md`
  ("Finding a kon").

- **The fields of each block type, declared once, in `@kitsuden/shared`** (`block-fields.ts`,
  `BLOCK_SPECS` and `blockSpec()`). For each type: the keys of its data (the 0.9 English contract),
  how each one is filled in (`text`, `textarea`, `url`, `select`, `number`, `boolean`, `json`,
  `image`, `gallery`, `remote-select` with the API list its options come from), its label and help
  in English and Spanish, and what a new block starts with. 30 types: the 26 the admin offers plus
  the article blocks `spoiler`, `bracket`, `build` and `paywall`.
  - The admin builds its `BLOCK_REGISTRY` from it and keeps only each type's icon and colour; the
    forms it paints are the same as before, field by field.
  - `GET /api/page-builder/block-types` adds `label` and `fields` to every type that has a
    declaration, so `richtext`, `tier-list`, `callout` and the other types that answered
    `schema: {}` and `described: false` are now described. `schema` is unchanged, for older
    clients; for `hero` it still describes the first page builder's shape, and `fields` is what the
    admin writes and the shared renderer reads.
  - Any other editor (KTG Web CMS, an agent filling a block) can paint a block's form from this
    list instead of guessing its keys.
- **Content releases** (`/api/releases`, migration 0103, [docs/releases.md](docs/releases.md)).
  Changes of several kons, staged together, published at one time in one transaction, or
  reverted together from each change's snapshot. A release is labelled with the `game` and
  `patch` it ships with. Kons register what a release can carry with `ctx.releases.kind(...)`;
  the core's own is `blocks:page`. Scheduled releases publish on the minute tick (one replica
  per tick). Publishing and reverting are sensitive operations: an agent needs approval.
- **Public feed of the page builder**, `kon:blocks:pages`: anyone (a site, no account) hears
  `page:changed` for a public page that changed and `page:gone` for one that left the public
  site. `page:updated` and `page:deleted` now carry `public` and `everPublished`.

- **What a kon shares with others, declared in its kon.json.** Names that are not a kon's by its
  id are now claimed by the kon instead of listed by the core (`lib/kon-declarations.ts`, read
  from every installed kon at once before any loads):
  - `"events": { "namespaces": ["shop"] }`: event namespaces beyond its short id.
  - `"queues": { "formerNames": ["koe-*"], "coreQueues": ["kitsuden-embeddings"] }`: queue names
    it used before the namespace rule, and the core queues it sends on among those the core opens
    to kons.
  - `"contracts": { "games": 2 }`: HTTP contracts `GET /api/version` announces while it is mounted.
  - `"formerIds": ["kon-chat"]`: ids it had before a rename, so a kons file that still names the
    old id loads it.
  - `"schema": { "merge": false }`: its tables stay out of the core's merged schema.

  A name two kons claim goes to neither, and no kon can claim the core's names or another
  installed kon's id. `packages/schemas/kon-schema.json` documents each key.

- **`GET /api/team/kons`** (administrators and editors): the installed kons that answer now and
  declare `"admin": { "team": true }`, with their name, icon, jump key (`admin.jump`) and home page
  count (`admin.count`, a GET under the kon's own mount). The panel's menu and home page read it,
  so an editor sees those kons without reading `/api/modules`.

- **`ctx.site.social()` for kons.** The site's social links as saved in the panel (network →
  handle or address, as stored), read live with the same 30 s cache as `ctx.site.publicUrl()`.
  The core gives the links no meaning; a kon that knows a network reads its key.

- **Block fallback links and three more block types in the shared renderer.** A block may carry
  `data.fallback = { label, url | null }`: a type the renderer does not draw now renders it as
  `<p class="ks-fallback">` with a link (http(s) or relative only; the label alone otherwise)
  instead of nothing, and is still reported in `unknownAll`. `spoiler` renders as
  `<details class="ks-spoiler">` (escaped plain text, one paragraph per line); `bracket` and
  `build` render as their fallback link (or their `title`/`url`) until components exist; `paywall`
  is a cut marker and renders nothing.

- **Focal point on the media item.** `PATCH /api/media/:id` accepts `focalPoint: { x, y }` (0-1)
  or `null` to clear it, with the same permission as `altText`; `GET /api/media` and
  `GET /api/media/:id` return `focalPoint` (or `null`). It is stored where
  `POST /api/media/focal-point/:id` already stored it (`metadata.focalPoint`), which the transform
  uses when the URL has no `fp`; an explicit `fp` still wins.

- **Readers sign up by magic link: `KITSUDEN_SIGNUP=readers`.** A third sign-up mode for a
  publication. A reader creates an account with a magic link (the address is proven by the click),
  with the role `user`; password sign-up and the first social sign-in stay closed, so the team's
  accounts are still made by an administrator. With kon-members the account is the reader's one
  identity: membership, paywall, kon-payments and comments.

- **`auth:user.created`**, the event kons hear when an account is created, however it was:
  `{ userId, email, name, emailVerified }`, after the creation committed (docs/kons/events.md).

- **Automation rules branch and wait.** A step may have an `id`; `core:branch` checks conditions
  on the event and on earlier steps' results (`steps.<id>.<path>`) and jumps forward to `then` or
  `else` (or `end`), and `core:wait` parks the rest of the rule on the new system queue
  `kitsuden-rule-resume` for up to 30 days (`minutes`, `hours`, `days`, or `until` a date). Branches
  only jump forward, so a stored rule never loops; a waiting rule re-reads itself and does not go on
  if it was paused, deleted or edited meanwhile. The dry run follows the path the sample takes and
  marks the steps off it (`docs/automation.md`).

- **`kitsuden createadmin`**, like Django's `createsuperuser`: an administrator from the shell, with
  the name, email and password asked for (the password hidden, twice) or given as `--name`,
  `--email` and `KITSUDEN_ADMIN_PASSWORD` with `--no-input`. It runs the API's new
  `scripts/create-admin.ts` with Bun, in a checkout or in a project with `@kitsuden/server`. The
  password is never taken from the command line, and an email that already has an account is
  refused rather than promoted (as `db/seed-user.ts` does).

- **Kons from npm: `@kitsuden/kon-sdk`.** A kon imports `@kitsuden/kon-sdk` (and
  `@kitsuden/kon-sdk/zod` in its schema files) instead of the core's private `@kitsuden/engine`.
  The package holds no implementation: its values are the running server's, which the API
  registers before it loads any kon, so a kon's `AppError` is still the server's `AppError`.
- **`@kitsuden/server`**: the API as an npm package, run by Bun. `kitsuden-server start
[--migrate] [--lite]`, `kitsuden-server migrate` and `kitsuden-server createadmin`. It loads the
  kons of the project's `kitsuden.kons.json` from `node_modules` (`@kitsuden/<id>`, or the entry's
  `package`). The admin panel is not part of it yet.
- **`npm create kitsuden` makes a project, not a clone.** The new default mode, `app`, writes a
  `package.json` with `@kitsuden/server` and the CLI, a `.env` in lite mode with its own secrets
  (0600), `kitsuden.kons.json` and a README. `--mode docker` and `--mode local` are as before. It
  warns when Bun is missing.
- **`kitsuden install <kon>`** installs kons from npm (or a folder, or a tarball): the package
  manager, the `sdk` check, the kons it needs, `kitsuden.kons.json`, the migrations; `--enable`,
  `--no-migrate`.
- **`kitsuden dev`** runs in lite mode when no database is configured, and runs the server
  package in a project made by `npm create kitsuden`.
- **Lite mode is one process at a time.** The API takes `<data dir>.lock` before it opens the
  embedded database, and a second process (a `createadmin` while `kitsuden dev` runs) stops with
  the reason, instead of writing to a copy the server never sees and overwriting its pages. A lock
  whose process is gone is taken over.
- **[The first five minutes](docs/first-five-minutes.md)**: from `npm create kitsuden` to an
  administrator, a kon from npm and an agent, with the Django equivalent of each step.
- `DELETE /api/admin/accounts/:id?confirm=<id>`: an administrator deletes a person's account.
  Humans only; not one's own account, not the last administrator. It revokes the agent keys the
  person minted and deletes through better-auth.
- `auth:user.deleted` with `{ userId }`, emitted once an account is deleted, so kons erase what
  they keep about the person (docs/kons/events.md).

- **Several API replicas, made explicit** ([docs/install/replicas.md](docs/install/replicas.md)).
  - `KITSUDEN_CLOUD=true` refuses to start without Valkey, with local storage, or with an
    unknown `DEFAULT_STORAGE_PROVIDER`. Production without it starts and prints what only works on
    one replica.
  - `KITSUDEN_MIGRATE=auto|only|skip` in the container: `only` prepares the database and exits (a
    migration job), `skip` goes straight to the API (the replicas).
  - SIGTERM drains: `/ready` answers 503 for `KITSUDEN_DRAIN_MS` (5 s with `KITSUDEN_CLOUD`), the
    HTTP server stops accepting connections and finishes the requests in flight, then the timers,
    workers and queue stop. `KITSUDEN_SHUTDOWN_TIMEOUT_MS` (30 s) is the hard limit. Under Node,
    SIGTERM used to exit at once.
  - `KITSUDEN_SETUP_TOKEN`: one first-run setup token every replica accepts.
  - `DATABASE_LOCK_URL`: where session advisory locks are taken, for PgBouncer in transaction
    mode.

### Removed

- **The rules the core held for kons that declared none** (`lib/kon-legacy-declarations.ts`): the
  gates and own body limits of thirteen kons, the event grants of five and kon-members' old
  sign-in limit, applied when a kon's kon.json said nothing. Every kon declares its own since
  Kitsuden/kitsuden-kons#35 (2026-12-09). **Breaking with older kons:** a kon from before that
  release gets no gate and shares no event; update the kons with the core. kon-academy-lms, which
  dropped its own body limit, now gets the API-wide one, as its kon.json says.
- **`COMMENTABLE_SUBJECTS`, `SUBJECT_TYPES`, `isSubjectType` and `commentableSubject` from
  `@kitsuden/shared`.** What can be commented on is kon-comments' own vocabulary and lives in the
  kon (`comments.subjects.ts`). **Breaking** for a kon-comments that still imports it from the core.
- **`games` and `games-editorial` from `CONTRACTS` in `@kitsuden/shared`.** kon-games announces
  them in its kon.json; `GET /api/version` answers the same as before while kon-games is mounted.

- **The game-database and video clients in the core.** `services/igdb.ts`, `services/youtube.ts`
  and the routes `POST /api/sync/igdb/search`, `POST /api/sync/igdb/import/:igdbId` (it only
  answered 501) and `POST /api/sync/twitch/status` are removed, and with them the `sync` area of
  agent permissions. Nothing in the core, the panel, the SDKs or the official kons called them.
- **`GET /api/settings/social-live` and the Twitch client (`services/twitch.ts`).** Whether the
  site's channel is live is answered by kon-streamers, at `GET /api/streamers/site-live`, with the
  same body. **Breaking for a site that reads the old address:** point it at the new one and enable
  kon-streamers; `TWITCH_CLIENT_ID` / `TWITCH_CLIENT_SECRET` and the channel saved in General
  settings stay as they are.

### Changed

- **The permissions of an agent, by area.** The tab says what the agent can do, marks the profile it
  has and gives a level to each area and installed kon, with site content and data tables apart.
  Before saving, it lists what will be added and removed; giving control of the system asks for
  confirmation. Operation by operation and as text are still there, in the detail. "Read only" and
  "Data editor" are now called "Table reader" and "Table editor"; the scopes are the same
  ([docs/agents/permissions.md](docs/agents/permissions.md)). `GET /api/v1/agent-access/catalog` leaves out
  of the presets the kons that are not mounted and adds `scopes` to each operation.
- **Check before updating: a kon-assistant bot that already has a tool group starts using it, to read
  and to write.** Until now the engine did not find the kons' operations, so a team or channel bot with a
  `toolset` answered without tools. After this update it reads and, if the group has writing operations
  and its agent's permissions allow them, **writes**, whoever asks.
  `kon:crm/sales`, for one, creates, changes and moves deals. kon-assistant does not check whether a group
  only reads. **Nobody is asked first unless human approval is on, and it is off by default**; once on, an
  agent left in `inherit` still writes without asking, except for sensitive operations: put it in `propose`
  ([docs/agents/approvals.md](docs/agents/approvals.md#turning-it-on)).
  Before updating, list the bots that have a group, and review the operations in each group (its kon's
  `mcpToolsets`) as well as the scopes of each agent. Empty the `toolset` of a bot that should not have one:
  `SELECT name, audience, toolset, agent_id FROM chat_bots WHERE toolset IS NOT NULL;`
- **A run that names a toolset such as `all` now fails.** `ctx.agents.run` accepts only `kon:<id>` and
  `kon:<id>/<set>`. The other fixed toolsets already threw; `all` was taken as "no restriction". A bot
  saved with it answers with an error until its toolset is changed or emptied. A run that was already
  waiting for an approval with `all` continues with no restriction, as it started.
- **A run's estimated cost is stored only when the core knows the model's rate**: that of each
  provider's default model (`gpt-4o-mini`, `claude-opus-5-5`, `deepseek-chat`) and zero for Ollama. Any other
  model, chosen in the agent or with `OPENAI_MODEL`, `ANTHROPIC_MODEL`, `DEEPSEEK_MODEL` or
  `KITSUDEN_LLM_MODEL`, leaves `estimatedCost` empty; it used to get the default model's figure. Sums over
  that column skip those runs.
- When a run is still calling tools at its last step, its answer says so with the limit ("I
  reached this agent's limit of 5 steps without a final answer…").
- **One kon-schema.json.** `packages/schemas/kon-schema.json` is the only source. The CLI's
  kons-repo template carried a copy two releases old (no `http`, `queues`, `events`, `contracts`,
  `formerIds` or `admin.team`); it is now a byte copy, watched by
  `tests/unit/kon-schema-one-source.test.ts`, and the template's `scripts/kon-sync.mjs` copies the
  core's schema into a kons repository (`pnpm kon:sync`, checked by `kon:sync:check`). `category`
  is documented and takes any short name: the core names no categories, a kons repository
  restricts them in its own guards.

- **The core names no kon from outside the core.** Three things that knew kons by name now read
  them from each kon's `kon.json`:
  - The kon registry (`services/module-registry.ts`) writes only the three kons the core ships
    (media, datasets, blocks). The ten hand-written cards of outside kons are gone; an installed
    kon's name, icon, tables and dependencies come from its manifest, as they already did for
    every kon that had no card.
  - The seed table of `kitsuden.config.ts` is gone. Whether an installed kon comes enabled the
    first time is its manifest's `tier`: `essential` and `common` on, `specialized` off, no tier
    falls through to `defaultEnabled`. **Behaviour change on a first install:** a `common` kon the
    table did not list (kon-site, kon-comments, kon-ecommerce) now comes enabled. Kons the
    `modules` table already knows keep what the panel says.
  - "Can this kon be disabled?" (`GET /api/modules/:key/check`) finds the columns of other
    enabled kons that point at it from the database's foreign keys, instead of a list of five
    references typed by hand.

  - Event namespaces, legacy queue names, the core queue kon-ingest sends on, the contracts of
    `/api/version`, the kon-chat → kon-assistant rename and the kons that migrate themselves come
    from each kon's kon.json (see Added).
  - The panel's menu has no fixed Blog entry and its home page no fixed Posts count: a kon that
    declares `admin.team` is in the menu (an editor's too) with its jump key, and its
    `admin.count` is a tile. The grimoires page shows each kon's own icon and no made-up list of
    grimoires when the API fails.
  - The examples in the MCP tools and the authorization matrix's placeholder name core kons.

  `tests/unit/core-is-agnostic.test.ts` keeps it that way: no file of the core names a kon from
  outside it, and there is no list of exceptions.

- **hono 5.** The API, the engine and the server package run on hono 5.0.3. What changed for
  kons: their router must be on the server's hono major, so `@kitsuden/kon-sdk` asks for `hono ^5`
  (the SDK client accepts 4 or 5); `c.req.json()` is `unknown` (pass a type, or validate with a
  schema); `c.req.query()` and `c.req.queries()` values may be `undefined`; `c.req.routePath` is
  gone (`routePath(c)` from `hono/route`); `c.json(undefined)` throws. An operation whose handler
  returns nothing still answers an empty body with its status, as before. The older routes that
  read a body field by field ask for `LooseBody` (`apps/api/src/lib/loose-body.ts`), the `any`
  hono 4 gave them. Telemetry and traces read the matched route through `routePath(c)`: with hono 5
  the old field is always empty, and they would have fallen back to guessing ids in the path.
- **`kitsuden migrate` runs the server's runner.** It used to run its own, with a separate
  `_migrations` table and none of the kons. It now delegates to `apps/api/scripts/migrate.ts` (or
  `kitsuden-server migrate`) with `--status`, `--dry-run`, `--kon`, `--all-kons` and `--baseline`.
  `--rollback` and `--fake` are gone: the runner has no down migrations.
- **The core ships no grimoire.** The eight grimoires of `packages/grimoires` (`default`,
  `commerce`, `corporate`, `documents`, `gaming`, `sharepoint`, `tournaments`, `worlds`) moved,
  unchanged, to the `grimoires/` folder of the kons repository: a grimoire is a list of kons with
  a theme, and the core names no kon it does not ship. `packages/grimoires` stays as the folder
  where an installation keeps the ones it installed, as `packages/kons` is for kons.
  - **A server** reads them from the folder `KITSUDEN_GRIMOIRES_DIR` names (for a checkout:
    `../kitsuden-kons/grimoires`), otherwise from `packages/grimoires`. With none, the panel lists
    none and the server runs as the core plus its kons.
  - **The production image** copies every grimoire of its `kons` build context
    (`docker/install-kons.mjs`). **Before building an image for a server with an active
    grimoire, update the kitsuden-kons checkout the build uses**: with an older one the image
    carries no grimoire, the build says so, and that grimoire's kons start switched off.
  - **`kitsuden init --template <id>`** reads the grimoire from the kons repository (`--kons-from`,
    `KITSUDEN_KONS_SOURCE`, `../kitsuden-kons`, or a clone of the official one made into the
    project) and writes `KITSUDEN_GRIMOIRES_DIR` into the project's `.env`. A project made by an
    earlier CLI needs that line added by hand. `kitsuden doctor` looks in the same folder.
- **The CLI ships no template of a grimoire.** `commerce`, `gaming`, `tournaments` and `worlds` moved
  from `packages/cli/templates` to the `templates/` folder of the kons repository, next to their
  grimoires: they are sample rows for the tables of kons the core does not ship, and pages over
  their routes. A change to one needs no core release.
  - `kitsuden init --template <id>` and `kitsuden new --grimoire <id>` read them from there. `new` takes
    `--kons-from` too; given a URL, it clones the repository into a temporary folder and deletes it.
  - **They need a kitsuden-kons checkout with `templates/`.** With an older one the command stops, says
    so and writes nothing. An unknown name prints the templates the repository has.
  - Merge order: the kons change first.

### Fixed

- **Covers uploaded from the panel show on a site with its own domain.** `GET /api/media/preset/:id/:preset`
  answered with `Cross-Origin-Resource-Policy: same-origin`, so the browser downloaded the image and refused
  to paint it. That route now answers `cross-origin` when what it serves is an image; the rest of the API
  stays `same-origin`. A browser that cached the old header keeps it until the address changes.
- **A kon installed from the panel can import the kons it depends on.** It was installed and stayed
  off: "Cannot find package". The server links the installed kons to each other by package name.
- **A kon installed from the panel starts at once after browsing the catalog.** On a server that had not
  installed any, the kon was installed but left off («Cannot find package '@kitsuden/kon-sdk'») until a
  restart: the catalog looked for its npm packages from a folder that did not exist yet, and Bun then failed
  to resolve from it.
- **The install plan says when a migration changes something of another database account.** It was found only
  while installing. The plan now refuses it with `migration_not_owner` and names the file, the statement and
  the object ([docs/kons/one-click-install.md](docs/kons/one-click-install.md#the-flow)).
- **kon-blog and kon-games can be installed from the panel's catalog on a production server.** The
  tables that were core tables before kons existed left the core in 0061, but their enum types and
  search trigger functions stayed (`blog_status`, `blog_posts_search_update()`,
  `games_search_update()` and three more), created at startup by the administrator. A kon installed
  from the catalog migrates with the limited DDL role, which owns only what it creates, so the
  install stopped at "must be owner of function blog_posts_search_update" and rolled back. Migration
  0107 drops them where nothing uses them: a kon that has applied a migration keeps everything, and
  an object something depends on stays. With them gone the kon creates its own.
- **Lite mode: an operation that validates a kon entity no longer hangs the API.** Creating a CRM
  company, for example, read the entity's definition on the global connection from inside the
  request's transaction; lite mode has one connection, so the request waited for itself and every
  other request behind it. Postgres installs were not affected. The warning about a statement stuck
  in lite mode now also names the transaction that holds the connection.
- **A run that fails closes its trace.** When the model provider failed, the run's trace stayed
  `running` for ever and what the run had already spent was not recorded. It is now closed as
  `error` with the reason and its tokens, and the failed call is a step.
- **A cached answer no longer counts as spend.** Its trace repeated the tokens and cost of the run
  that wrote the answer; it now has 0 tokens and a cost of 0, and says what was saved.
- **Trace steps keep their order past nine model turns.** Steps were numbered by turn with a fixed
  99 for the answer, so from the tenth turn they sorted after it.
- **A text could pass for a call waiting for approval.** In a run of the engine, a tool result that quoted
  `KITSUDEN_E_APPROVAL_REQUIRED` and a proposal, such as a row somebody wrote, was reported as held
  (`ok: false`, with that `pendingApproval`) and could leave the run waiting on it. The proposal is now taken
  only from the approval itself, and a run waits only on a proposal of its own agent.
- **A run continued after an approval lost the filters its caller had set** (`processors` in
  `ctx.agents.run`), so its answer could go out without them. It keeps them now, like its tools and limits. A
  run paused before the update has none stored: it continues with the agent's own filters.
- **A filter could stop a run from continuing after an approval.** The `personal-data` filter also ran on the
  message the core writes with the decision, and took some of its ids for phone numbers: with `block` the agent
  was not called, with `redact` it did not get the id. The message filters no longer run on that message; what
  a person writes and every answer are filtered as before. It names the record written only if its id is
  letters, digits and `_ - . :`, up to 100.
- **The customer-data guard missed two forms of a value.** One written with escapes inside JSON or TOON
  text (a line break as `\n`, a quote as `\"`) is now found, also when the same value was read before written
  another way. And a redacted answer was sent back to Claude with its original blocks in the next turn; it
  no longer is, except in a turn that also calls tools, whose blocks must go back unchanged.
- **The API image loads the kons that use `@kitsuden/kon-sdk`.** The final stage of
  `docker/Dockerfile.prod` did not copy that package: the image built and answered healthy, and each
  kon that imports it failed to load. A test now checks that the image carries the workspace packages
  its code imports.
- **An image with kons could not be built.** `docker/install-kons.mjs` took `@kitsuden/kon-sdk`
  for a kon, and optional peers for required ones, and stopped with «missing dependencies». It now
  follows the rule of `kitsuden kon add`, and takes an optional kon that is not in the image out
  of the copy, so pnpm does not look for it. `@kitsuden/kon-sdk` and `@kitsuden/shared` always
  resolve to this repository's own packages, so installing kons does not look for them on npm.
- **The API dropped answers that took more than 10 seconds**, with no status and nothing in the
  log: it was Bun's default idle limit. It is now 60 seconds.
- **Two replicas could refresh the same OAuth connection at once**, and a provider that rotates
  refresh tokens (Microsoft) then dropped it with `invalid_grant`. The refresh pass is claimed per
  five-minute window, so one replica runs it.
- **A cron action edited through one replica kept its old schedule on the others** until they
  restarted, and a deleted one kept firing there. A change is announced on the bus, and every
  replica reconciles its jobs with the actions table each minute.
- **Turning on a kon from two replicas at once could apply its migrations twice.** Kon migrations
  take the same advisory lock as `scripts/migrate.ts`, and read the history after taking it.
- **`DEFAULT_STORAGE_PROVIDER=S3` meant S3 in one module and local disk in the other**: the
  storage layer did not lower-case it. One reading of the variable now serves both.
- **`.github/workflows/publish.yml` did not publish `@kitsuden/kon-sdk` and `@kitsuden/server`**,
  which `scripts/release/pack.mjs` packs and `kitsuden` depends on. A test keeps the two lists
  the same. `KITSUDEN_AUTO_SETUP`, set in the image and read nowhere, is replaced by
  `KITSUDEN_MIGRATE`.
- **Claims in kon.json could reach beyond the kon (review of #111).** A former queue name such
  as `"kitsude*"` did not start with `kitsuden` and still covered every core queue, so a kon could
  queue on `kitsuden-email` or `kitsuden-webhooks`; a former name that is or covers a core name is
  refused unless the core handed that exact name over, a `kitsuden-` queue is the core's before any
  claim is looked at, and a prefix needs three letters and a separator (`koe-*`). An event
  namespace `kon-<id>` (another kon's full id) is refused: it gave that kon's queues. Kons loaded
  from the `installed_kons` table now register their claims and take part in disputes. A former id
  two kons claim goes to neither instead of the first folder listed. The panel's home counts use
  where the loader mounted the kon, not the mount its kon.json names.
- **Turning a kon off warned again about the rows that point at it.** The agnostic core read only
  real foreign keys, and a column such as `blog_posts.cover_image_id` has none, so turning kon-media
  off said nothing about the blog's covers. A kon now declares those columns in
  `dependencies.references`; the catalog query only reads the schema the app works in.

- **Two advisories in development dependencies.** `parse5` (through jsdom, the panel's test DOM) goes to 8.1.1 (GHSA-wp8c-jm64-5g84), and `mysql2`, an optional peer of drizzle-orm and better-auth that Kitsuden never uses (it runs on Postgres), to 3.25.0 or later (GHSA-f763-mv98-7rv9); with the override pnpm no longer installs it at all.

- **`GET /api/version` said 0.9.0-beta in 0.9.5-beta.** `KITSUDEN_VERSION` in `@kitsuden/shared`
  was not bumped with the packages (nor the Inti reference responses), so Inti and kon `sdk`
  checks saw the wrong core. A release test now compares it with the root and API `package.json`.
- **Lite mode says that RLS is off.** Its embedded database has one superuser account, which
  bypasses row-level security; the migration runner now says so instead of reporting the policies
  as active.
- **Lite mode migrates the whole chain.** The embedded Postgres (PGlite) lacked `vector` and
  `unaccent`, so `scripts/migrate.ts` stopped at the extension check and a lite API started with
  no tables (the queue, secrets and setup all failed). The API now loads `pg_trgm` and `unaccent`
  from PGlite's contrib and `vector` from `@electric-sql/pglite-pgvector`, pinned with
  `@electric-sql/pglite` 0.6.3, released together.
- Inputs Schemathesis found: a dataset search `status` with control characters answered 500 with
  the SQL text (now a slug, and the catch answers 4xx for data Postgres refuses); a long memory
  search `q` or OAuth callback value outgrew the HTTP server header limit (431). `q` is 500
  characters at most; the OAuth values are printable ASCII, `code` 3,000 at most.

## [0.9.5-beta] - 2026-12-09

### Added

- **A kon declares what it asks of the HTTP layer (`http` in kon.json).** `http.gates` are role
  gates on the kon's own routes (path relative to its mount; `methods`, `pattern`, `role`,
  `agentScope: "content:edit"`, `withoutKonScope`), and `http.ownBodyLimit` lists the paths where
  the kon applies its own body limit. `lib/kon-http.ts` validates them and applies them at the
  kon's mount, its former paths, and the paths reserved for a kon switched on without a restart,
  before its first request. A declaration that does not validate stops the kon from mounting.
- **`upstream` on an operation.** A kon says which outside service an operation calls while it
  answers (`upstream: "vlkr"`). It adds `KITSUDEN_E_BAD_GATEWAY` (502) to the operation's errors, is
  published as `x-kitsuden-operation.upstream`, and the contract fuzzer
  (`apps/api/scripts/schemathesis.ts`) leaves the operation out. That fuzzer no longer keeps a
  hand-written list of kon routes: a kons repository whose operations call outside services
  declares `upstream` on them.

- **Knowledge in the core (`ctx.knowledge`, migration 0099).** A kon indexes its own texts and searches
  them by meaning and by words in the text's language, merged (reciprocal rank fusion) and reranked when
  `RERANK_URL` is set; passages are sized to the embeddings model and tagged with it. Each kon reads and
  writes only its own passages. Datasets get `semanticSearch` (off by default) and
  `GET /datasets/{id}/search?mode=hybrid`; `/api/search` reads the same passages, and `vector_documents`
  is deprecated. See `docs/kons/knowledge.md`.

- **Agent runs: processors, resume and scores (migration 0100).** Processors check what goes into and
  out of a run (personal data, prompt injection, token limit) and block, redact or warn; a kon can only
  make them stricter. A run that waits for an approval resumes from the queue
  (`kitsuden-agent-resume` → `agent-resumed`) instead of starting over. Deterministic checks score a
  sample of real runs (`scoreSampleRate`); `GET /api/admin/agents/{id}/scores?days=` (SDK operation
  `agent-scores`, administrators only, `days` 1–90) sums them up.

- **Renamed kons keep their old address (migration 0101).** `mount.formerPaths` in `kon.json` serves the
  old path with `Deprecation: true` and a `successor-version` link; 0101 moves kon-chat's stored ids,
  scopes, queues, toolsets and migration history to kon-assistant.

- **`kitsuden make kon` writes a `## Limits` section in the README.** What the kon does not do,
  placed before `## HTTP API` as in every official kon, with bullets that are true of the scaffold
  (experimental; the list returns the newest 100 at most, with no offset, search or filter; deleting
  is permanent; no settings, outside services, scheduled jobs or events). The kons repository's docs
  guard requires the section with at least one bullet, so a generated kon passes it from the start.
- **`kitsuden doctor`**: one line per thing this machine and checkout still need (Node, git, Docker and
  Compose v2, free disk, `.env`, the active grimoire's kons, each part of `/api/health`), with the fix
  beside it. `--report` prints a block to paste when asking for help; `--json` for scripts. It never
  prints a value from `.env`.
- **`SCOPE.md`**: what Kitsuden is for, what it does not do, and the limits to know before trusting it,
  linked from the README beside the threat model.
- **Four grimoires for the verticals the kons already cover**: `grimoire-commerce` (ecommerce, payments),
  `grimoire-gaming` (games, wiki), `grimoire-tournaments` (esports, broadcast, games: what the Viggo grimoire
  brought, under a descriptive name) and `grimoire-worlds` (wiki, maps, lore). Each one lists only kons that exist
  in the kons repository; none claims a core kon.
- **Grimoire templates that end in something you can open**: `kitsuden init --template` takes
  `commerce` (a store), `gaming` (games with their wikis), `tournaments` (brackets) or `worlds` (a world
  wiki with its map, and its lore: entity pages with their relations and a timeline). The project gets the grimoire's kons (loaded from their own folder through
  `KITSUDEN_KONS`, nothing written into the checkout), a little sample content, a website with the
  grimoire's pages and a runner (`node scripts/kitsuden.mjs setup|api|site|doctor`).
  `kitsuden new --grimoire <id>` adds the same pages to a plain site. An end-to-end test runs every
  template on the test Postgres. The old dataset templates `blog`, `saas` and `ecommerce` are removed.
- **Sign in with a username.** better-auth's `username` plugin: an account can have a username
  (`auth_users.username`, migration 0096: unique, lower-case, 3–30 of `a–z 0–9 _ .`) and sign in with it
  and the password at `POST /api/auth/sign-in/username`; the panel's login takes "email or username". The
  same session as the email sign-in: two-factor, email verification and the login rate limit (one counter
  for both paths) still apply. Every account keeps its email. Set it in panel → Settings → Security.
  `KITSUDEN_USERNAMES=staff` (default) lets only admins and editors set one and never at sign-up;
  `everyone` opens it. `/api/auth/is-username-available` is disabled (404): it listed names to guess at.

- **One compose, nothing to generate by hand.** A one-shot `kitsuden_secrets` service creates every
  password and key that `.env` does not set (`docker/generate-secrets.sh`) in the `<instance>_secrets_prod`
  volume: root-only files that Postgres, Valkey and the API's start read before dropping privileges. A value
  in `.env` wins and is copied there, so an existing install keeps its own. The API starts as root only to
  read them and serves as `bun`, with no raw password and no admin URL in its environment. The limited DDL
  role is now always created, so enabling a kon from the panel works on a new install.
  `docker/as-admin.sh` runs a maintenance command with the admin account. A clean install is checked end to
  end in CI (`scripts/clean-install-check.sh`).
- **Behind your own proxy** ([docs/install/own-proxy.md](docs/install/own-proxy.md)): the TLS overlay is split.
  `docker-compose.public.yml` holds the public URLs, the website (now on `127.0.0.1:4321`) and the limits;
  `docker-compose.tls.yml` only Caddy. Traefik, Caddy or nginx on the host and Coolify, with what each must
  do and the `TRUSTED_PROXY_HOPS` to set.
- **Kon workers** ([docs/kons/workers.md](docs/kons/workers.md)): `defineKon({ workers })` declares a
  long-running process (a gateway socket, a poller). One instance across every replica (a Postgres advisory
  lock), restarted after a crash, stopped when the kon is switched off. `KITSUDEN_WORKERS=inline|off|only`
  chooses where it runs with the same image; the `workers` compose profile runs a worker process.
  `ctx.workers` tells a kon that the core runs them.
- **Product profile**: `KITSUDEN_ENABLE_KONS=blog,wiki` says which installed kons come on the first time the
  panel's table hears of them (a seed: the panel decides afterwards), and their migrations run at start.
- **The setup link**: on a new install the API log prints `<ADMIN_URL>/#setup-token=…`; the panel fills the
  token in from the fragment (never sent to a server) and removes it from the address bar.
- `c.get("clientIp")` on every `/api` request: the client address as `TRUSTED_PROXY_HOPS` resolves it, for
  kons, which cannot import `lib/client-ip.ts`.

- **A separate bucket for private files** (`S3_PRIVATE_BUCKET`, [docs/kons/storage.md](docs/kons/storage.md)):
  with it set, every `private/…` key is written, read, listed, signed and deleted in a bucket with no public
  access, chosen by the same normalized `isPrivateKey` check that decides when an address is signed, and
  `S3_BUCKET` holds only public files (a Cloudflare R2 bucket with a custom domain, say). No per-prefix
  policy left to get wrong. `GET /health` checks both buckets. Empty, nothing changes.
- `MAIL_REPLY_TO`: where replies go when a message does not set its own (`MAIL_FROM` is usually a noreply).
  The Mailer applies it where every message is rendered, so the core's own mail (verification, password
  recovery, magic link) and every kon's mail inherit it; a message's own `replyTo` wins. In public mode an
  invalid value aborts the start; otherwise it is ignored with a warning, since an invalid reply-to would
  make every send fail.
- `S3_PUBLIC_URL_STYLE=domain` builds public file addresses as `S3_PUBLIC_URL/<key>`, for a host that is the
  bucket (a Cloudflare R2 custom domain or `r2.dev` address, a CDN). The default `path`
  (`S3_PUBLIC_URL/<bucket>/<key>`) is unchanged. The address an upload returns and `ctx.storage.publicUrl`
  are now built by one function, so they cannot disagree.
- **Deprecating an operation** ([docs/api-contract.md](docs/api-contract.md#deprecation-policy)):
  `deprecated: { since, sunset, use? }` in `defineOperation` publishes `deprecated` + `x-sunset`
  (what oasdiff reads), sends `Deprecation`/`Sunset` headers (RFC 9745, RFC 8594) on every response,
  starts the MCP tool's description with the note, logs each call with its caller, and marks the
  generated clients (`@deprecated`, `DeprecationWarning`). A query parameter is deprecated with
  `.meta({ deprecated: true, "x-sunset": … })`.
- `unpaginated: "<why>"` in `defineOperation`: a list that returns its whole collection on purpose
  says so (`x-kitsuden-operation.unpaginated`). The contract rules for pagination and camelCase are
  now errors; the contract has none.
- The OpenAPI document carries `x-codeSamples` (the call with the TypeScript and Python clients,
  checked against them by a test) and `x-badges` (Public, Sensitive, Stream, Not an MCP tool), which
  Scalar and RapiDoc show. `GET /api/docs/operations?filter=` takes RapiDoc-style terms
  (`kon:media !deprecated /api/media/**`).
- `node scripts/docs-viewers.mjs --outdated` and a monthly workflow say when a pinned documentation
  viewer has a newer release.
- CORS exposes `Deprecation`, `Sunset`, `Retry-After` and `X-Has-More`: a browser on another origin could not
  read a deprecated operation's headers, when to retry after a 429, or whether a list that answers a bare
  array has more.
- **API console in the panel**: each enabled kon's card under Kons has an **API** button that opens
  RapiDoc's `<rapi-doc-mini>` in a side panel, to read and try one operation (or a tag) of that kon
  with the panel session. RapiDoc 12.0.0 is pinned like the other viewers and loaded only when the
  console opens. The panel fetches the kon's document itself and neutralises every description
  first: RapiDoc's own sanitizer lets `iframe srcdoc`, remote images and more through
  ([docs/api-contract.md](docs/api-contract.md#the-api-console-in-the-panel)).
- **Checks on the API contract** ([docs/api-contract.md](docs/api-contract.md)): `pnpm api:diff`
  (oasdiff) says what changed in `packages/sdk/openapi/kitsuden.openapi.json` against another revision
  and whether it breaks a client; `pnpm api:lint` (Spectral) applies Kitsuden's rules (operation ids,
  fine scopes, problem+json errors, Idempotency-Key, pagination). New CI job `api-contract`: the
  diff reports without failing, the rules fail the build. Neither tool is a dependency: oasdiff is a
  pinned binary checked by SHA-256, Spectral runs with npx at a pinned version.
- The typed-client generator builds a client for part of the API (`--include-kon`, `--exclude-kon`,
  `--include-path`, `--exclude-path`) and writes `kitsuden-lock.json` next to each client: the filters
  (kept between runs), the hash of the contract and of the generator. `pnpm sdk:check` now says why a
  client is stale.
- `/api/docs/modern` (Scalar) lists each kon as its own document, next to the whole API.
- **Sandbox egress policy**: code actions get `config.egress.rules` (allow/deny by host,
  `*.domain`, IP or CIDR, and TCP ports) on top of `fetchAllow`, under a platform layer the
  operator controls (`KITSUDEN_EGRESS_DENY_ALWAYS`, `_ALLOW_ALWAYS`, `_PORTS`, `_DEFAULT`, or a
  JSON file in `KITSUDEN_EGRESS_POLICY_FILE` that is re-read on change and fails closed). IP and
  CIDR rules are matched on the addresses the connection is pinned to. A draft that adds an allow
  or drops a deny waits for a human. See
  [docs/agents/sandbox.md](docs/agents/sandbox.md#egress-policy).
- **Credential vault for code actions**: `config.credentials` binds a stored secret to a host;
  the API adds it as a header to matching HTTPS requests after the egress and customer-data
  checks, so the code never sees the value, and an echoed value comes back redacted. Only a
  person sets it; a new version of such an action always waits for a human
  (`target_has_credentials`). See
  [docs/agents/sandbox.md](docs/agents/sandbox.md#credentials-the-code-never-sees-vault).
- **Optional OpenSandbox runtime** for Python and shell code actions
  (`config.runtime: "opensandbox:python" | "opensandbox:shell"`, `KITSUDEN_OPENSANDBOX_*`): one
  sandbox per run, no environment, deny-by-default network limited to hosts allowed for
  customer data, deleted afterwards. Changing the runtime needs a human (`runtime_changed`). See
  [docs/agents/sandbox.md](docs/agents/sandbox.md#opensandbox-runtime).
- **DPoP (RFC 9449) for agent credentials**: a person binds an agent key to a public key
  (`PUT /api/v1/agents/:id/keys/:keyId/dpop`) or requires proofs for an agent
  (`PUT /api/v1/agents/:id/dpop`); MCP OAuth tokens are bound when the token request carries a
  proof. Without the private key a leaked key or token is useless. Migration `0086`.
- **Short-lived agent tokens**: `POST /api/agent/token/exchange` trades a key for a
  `kitsuden_ast_*` token of minutes with a subset of its scopes and an optional path prefix; it
  cannot be exchanged again and dies with its parent key. Every in-process agent run gets its own
  credential, checked before each tool call and revoked at the end. See
  [docs/agents/dpop-and-short-tokens.md](docs/agents/dpop-and-short-tokens.md).
- **Approvals bound to the exact operation**: each proposal stores an `operationHash`; approving
  must send the hash the reviewer was shown (`409 KITSUDEN_E_APPROVAL_STALE` otherwise), the
  approval is signed, and the row is re-hashed right before it runs: a proposal changed after it
  was shown fails without running (`proposal_integrity_failed`). Migration `0087`. See
  [docs/agents/approvals.md](docs/agents/approvals.md#binding-what-you-approve-is-what-runs).
- **Pushed authorization requests (RFC 9126)** on the MCP OAuth server: `POST /api/oauth/par`,
  `request_uri` at `/authorize`, `OAUTH_REQUIRE_PAR` and the per-client
  `require_pushed_authorization_requests`. See
  [docs/agents/oauth.md](docs/agents/oauth.md#pushed-authorization-requests).
- **Tamper-evident agent audit log**: `agent_audit_logs` is a hash chain (gapless `seq`,
  `prev_hash`, `row_hash`, an HMAC per row) and append-only; retention prunes a prefix and leaves
  a checkpoint. Admins verify it with `GET /api/admin/audit/verify` or
  `bun run scripts/verify-audit.ts`, and the API logs the chain head daily to anchor elsewhere.
  Migration `0088`. See [docs/agents/audit-chain.md](docs/agents/audit-chain.md).
- **Container images pinned by digest**: every third-party image in the compose files and
  Dockerfiles is `name:tag@sha256:…` (guarded by `tests/unit/images-pinned-by-digest.test.ts`),
  and released images get a keyless cosign signature. See
  [docs/install/verify-images.md](docs/install/verify-images.md).

- **Job queue**: `queue.dispatch(…, { dedupeKey })` does not queue the same work twice. While a
  job with that key is pending or running on the queue, the dispatch answers that job's id with
  `deduplicated: true` (migration `0085`). A queue can open itself to automation rules
  (`queue.handle(name, fn, { rules: { label, description, payload } })`), and the new rule step
  `core:enqueue` queues a job there from an event, as the rule's author, with the payload and the
  key filled from the event. `GET /api/automation/catalog` lists those queues. See
  [docs/install/queue.md](docs/install/queue.md) and
  [docs/automation.md](docs/automation.md#queue-a-job).
- External MCP servers can be connected with **OAuth** as an alternative to the static auth
  header: `POST /api/admin/mcp-servers/:id/oauth/start` discovers the server's authorization
  server, registers a client (or takes a `clientId`) and answers the URL to open; the tokens are
  stored encrypted and refreshed when they are about to end. PKCE (S256) is required and every
  announced endpoint must be a public https address. No new service or setting. Migration `0084`.
  See [docs/agents/external-mcp.md](docs/agents/external-mcp.md#oauth).
- External MCP servers are read again on a schedule (`KITSUDEN_EXTERNAL_MCP_REFRESH_MINUTES`,
  default 360; `0` = off). A tool rewritten or removed after its review goes back to "needs
  review" and is written to the audit log (`external_mcp_tool_changed`, origin `sweep`) before an
  agent's call finds it. Before, a change was noticed only on a manual refresh or when a call
  failed. See [docs/agents/external-mcp.md](docs/agents/external-mcp.md).
- **Analytics in the core** ([docs/analytics.md](docs/analytics.md)): views per subject and day with no
  personal data, at `/api/analytics` as before. It was the kon `kon-analytics`; ids, routes, scopes and MCP
  tools are the same, and migration 0083 keeps the data of an installation that had the kon. An installed
  `kon-analytics` is no longer mounted (the loader says how to remove it). `hit` gets its per-IP limit
  (30 a minute) from the core limiter.
- **Realtime channels for kons** ([docs/kons/realtime.md](docs/kons/realtime.md)): a kon
  authorizes its own channels, `kon:<id>:<rest>`, with `ctx.realtime.channels(authorize)`. The
  authorizer runs on subscribe and on every session sweep, so revoked access stops within a
  minute; a kon channel without an authorizer is denied, admins included.
- **Connections** ([docs/connections.md](docs/connections.md)): accounts at other services, connected
  once and used by every kon through `ctx.connections`. Google and Microsoft 365 by OAuth (PKCE), and
  API key providers a kon registers; per person or for the organization. Credentials are sealed with
  the installation's secrets key, refreshed before they expire, revocable, and every opening is in
  `secret_access_log` with the kon that asked. A kon gets a client that sends the credential only to
  the provider's hosts and never shows it. Row security (migration 0082) and the routes keep each
  person's connections theirs, admins included. Events `connections:connection.created|expired|revoked`.

- **Automation rules** ([docs/automation.md](docs/automation.md)): a stored action of type `rule`
  runs a list of steps (`core:webhook`, `core:send-mail`, `core:run-agent`, or a step a kon
  contributes with `defineKon({ actionHandlers })`) when the trigger's conditions over the event
  payload are met. `POST /api/automation/actions/:id/dry-run` says what would happen without doing it, and
  `GET /api/automation/catalog` lists the events and steps available. Conditions work on every type
  of action. Kons keep their own rules with `ctx.automation`.
- **Kon events contract** ([docs/kons/events.md](docs/kons/events.md)): the name format, what
  delivery guarantees, and `defineKon({ events })` to declare what a kon emits and listens to.
- **Link relations** ([docs/kons/links.md](docs/kons/links.md)): `related`, `same_person`,
  `ordered_by`, `paid_by` and `about` in `LINK_RELATIONS`, each with its direction.
- **Reports** ([docs/reports.md](docs/reports.md)): `POST /api/reports/aggregate` computes count,
  sum, avg, min and max, grouped and filtered, over tables kons declare and over datasets, as
  whoever asks; saved reports, reports shipped by kons (`defineKon({ reports })`) and dashboards.
  MCP tools `reports_aggregate`, `reports_list` and `reports_run`; scopes `reports:read` and
  `reports:write`.
- **Sealed secrets for kons** ([docs/kons/secrets.md](docs/kons/secrets.md)): `ctx.secrets` encrypts
  a credential with the installation's secrets key, bound to the kon, and records every opening
  in `secret_access_log` (`GET /api/admin/secret-access`).
- **Kon entities** ([docs/kons/entities.md](docs/kons/entities.md)): `defineKon({ entities })`
  creates datasets the kon owns at load, with no migration; `ctx.entities` reads and writes their
  records, validated against the declared fields.
- Core migrations `0077_action_rules`, `0078_kon_secrets`, `0079_reports`,
  `0080_kon_entities` and `0081_try_timestamptz`.
- Hot activation of a kon now registers what it declares (events, steps, reports, entities, secret
  columns), like startup does. It used to skip it.
- Page builder: `POST /api/page-builder/pages/:id/publish-draft` publishes a draft (a page made
  with `clone`) onto its page in one transaction. It replaces the shown blocks, keeps hidden and
  scheduled ones, copies title, description and SEO fields, and deletes the draft. Contract
  `page-builder-publish: 1`.
- Page builder: `PATCH /blocks/:id` accepts `contentPatch: [{ path, value }]` to change single
  content fields, and `If-Match` (or `expectedUpdatedAt`) to refuse a write over a newer version
  with 409 and the current block. Contract `page-builder-patch: 1`.
- Page builder: `GET /pages/:id` sends `ETag` and `Last-Modified` and answers `If-None-Match` with 304.
- Page builder: events `page:updated` and `page:deleted` (`{ id, slug }`), after commit, so an
  action or a webhook can purge a site cache.
- MCP discovery mode: an agent that chose no toolset and whose `tools/list` would exceed
  `MCP_TOOLS_LIST_MAX_BYTES` (64000, `0` = off) gets `kitsuden_find_tools` and
  `kitsuden_call_tool` instead of every definition (4 tools, 2.9 KB, where the same install
  listed 90 tools, 87 KB). The inner tool goes through the same scope, quota and approval checks.
  `?toolset=` or a panel preset keeps the direct list. `tools/list` is sorted by name.
- MCP: `MCP_RESULT_MAX_CHARS` (100000, `0` = off) cuts a longer tool result and says so in the text
  and in `_meta["kitsuden/truncated"]`.
- MCP: `kitsuden_query_collection` and `kitsuden_query_dataset` accept `fields`.
- `GET /llms.txt` is an index; `?kon=<id>` returns one kon's routes and `?full=1` the whole
  guide. It sends an `ETag` and answers 304, and has a "Building something new" section and
  generic recipes. `kitsuden_guide` takes an optional `kon`.
- CLI: `kitsuden make kon <name> --fields "title:string!,price:number"` generates the schema,
  migration, routes, docs and tests with those fields.
- `apps/api/scripts/bench-agent-tokens.ts` and
  [benchmarks.md §4](docs/agents/benchmarks.md#4-agent-context-tokens-per-call): the tokens an
  agent reads per call, before and after.

### Changed

- **The core no longer names the kons of Kitsuden/kitsuden-kons.** Their rules move into each
  kon. Until the kons' releases from the same date are the oldest supported, the core keeps a
  copy of the former rules in `lib/kon-legacy-declarations.ts` and applies one only to a kon that
  declares nothing of that kind (no `http` in its kon.json, no `events.public` or
  `events.subscribers`, no limit of its own on kon-members' `/signin`), with a warning. An older
  kon on this core keeps its gates, body limits, sign-in limit and event grants:
  - the role gates of blog, games, streamers, esports, cardsim, autobattler, crm, directory,
    booking and dms leave `ADMIN_ONLY_ROUTES`. Each kon declares them in `http.gates`, so the
    behaviour is the same. One rule is tighter: the blog's `/source` rule now comes before its
    write rule, so `blog:*` no longer opens a write under `/api/blog/source`;
  - academy, dms, koe and vlkr declare their own body-limit paths in `http.ownBodyLimit`;
  - the limit on kon-members' sign-in link (5 per hour, fail-closed) is kon-members'
    `rateLimits`;
  - `GET /api/blog/posts/count`, which read `blog_posts` from the core, is a kon-blog operation
    with the same path;
  - `DEFAULT_PUBLIC_EVENTS` and `LEGACY_EVENT_GRANTS` are gone. The emitters declare
    `events.public` and `events.subscribers` in their kon.json;
  - `LEGACY_QUEUE_GRANTS` keeps only kon-ingest's `kitsuden-embeddings`, a core queue. koe and
    assistant open their queues to each other with `senders`;
  - `authorization-matrix.ts --without-patches` measures without the gates the kons declare
    instead of a list of prefixes.

### Deprecated

- `include_blocks` on `GET /api/page-builder/pages/:id`: use `includeBlocks`. It keeps working until
  2027-05-18 (`x-sunset`). In Python, `get_page(include_blocks=…)` already sends the new name.

### Fixed

- Docs: `docs/agents/coding-agents.md` and `docs/kons/installing.md` still said `@kitsuden/cli` was
  not on npm and told readers not to run `npx @kitsuden/cli`. It is published (`@beta`).

- **`api-contract/lint.mjs` on Windows reported `Problem` as an unused component.** Given a spec
  under an 8.3 short path (a temp folder such as `C:/Users/LONGNA~1/…`), Spectral could not match
  the spec's own `#/components/…` references to the file. The script now passes the long form of the
  path (`realpathSync.native`).

- `create-kitsuden` did not copy `docker/postgres-entrypoint.sh` and `docker/wal-archive.sh`, which
  `docker-compose.yml` mounts, so a new project's database could not start. A test now checks every file the
  compose mounts.
- Agents reading a kon table or a dataset failed with `function kitsuden_agente_denegado(text) does not exist`
  on a database upgraded from 0.8. Migration 0075 drops a Spanish-named agent helper unless Postgres records a
  dependant, but calls inside a function body are not recorded: it kept `kitsuden_agente_puede_en_kon`,
  `kitsuden_agente_abre_dataset` and `kitsuden_agente_abre_por_politica` (policies use them) with 0.8 bodies
  that call helpers it dropped. Migration 0095 rewrites every surviving Spanish name as a wrapper of its English
  function, and recreates a dropped one that a function or policy still names. Nothing happens on a fresh
  database. Tests: `tests/unit/agent-helper-wrappers.test.ts`.
- `GET /api/docs/operations` listed only hand-written `openApi.paths`, which no kon declares, so it
  was empty for every operation declared with `defineOperation` (the Postman export too). It now lists
  the routes each kon serves, with `sdk` and `deprecated` on each row.
- A recursive zod schema (kon-dc's blueprints) was published with `$ref`s to a `#/$defs` that does
  not exist at the root of the OpenAPI document: Scalar and client generators saw broken references.
  They now point to where the schema lives.
- Three lists stopped at a cap with no sign: `GET /api/connections/connections` (200), the saved
  reports (500) and the dashboards (200). They take `limit` and `offset` (the default is the old
  cap, so a client that sent nothing gets the same) and answer `hasMore`.
- Five lists took a `limit` and nothing to reach the next page, so rows past it were unreachable:
  `GET /api/datasets`, `GET /api/datasets/:id/entries` (500 entries by default), the request traces
  (`GET /api/admin/requests`), the secret-access log and the brain's claims. They take `offset` and
  answer `hasMore`. `GET /api/datasets` also cut 50 rows before filtering by permission, so a reader
  who could not see some datasets got fewer than `limit` while more existed: it now filters, then pages.
  The traces database function capped at 1000 rows with no offset; migration `0089` adds
  `kitsuden_traces_page`. The contract rule for lists now asks for a way to the next page, not only a
  page size.
- The signer an admin picks for an agent (`/api/v1/agents/:id/sponsor`) came from a list cut at 500
  admins and editors by name, with no sign: past that, the agent's current signer could be missing from
  its own choices. The current signer is always listed now, and `candidatesTruncated` says the list was cut.
- The contract declared `403 KITSUDEN_E_FORBIDDEN` only on operations with a `permission`, but a
  denial in an agent key's scopes answers 403 on any operation, public ones included. 34 operations
  (analytics, connections, datasets, media, page builder, proposals) now declare it; the typed
  clients were regenerated.
- Contract testing: the Schemathesis runner ends every `$` of the spec it tests in `$(?!\n)`.
  The generator read `$` the Python way (also before a final newline), threw away about a third
  of the values of each `^…$` pattern, and an operation with several patterned fields failed
  the `filter_too_much` health check (seen on Python 3.14). The published OpenAPI is unchanged.
- `ctx.realtime.broadcast` delivered every message twice to the sockets of the replica that sent
  it once the bus was listening (once locally, once looping back through Valkey). It now goes
  through the bus only. `ctx.realtime.sendToUser` reached only the sockets of the same process;
  it now travels on the bus and reaches every replica.
- The realtime WebSocket refused pages the API serves itself (an `Origin` equal to the request's host)
  unless that origin was listed in `ALLOWED_ORIGINS`. Same-origin is now allowed; other sites still
  need the list.
- A kon's public embed scripts (`/api/<kon>/public/…/*.js`, the kon-chat and kon-koe widgets) were
  served with `Cross-Origin-Resource-Policy: same-origin`, so a plain `<script src>` on another site
  was blocked. They are now `cross-origin`, like `/media`.
- The admin icon map gains `MessagesSquare` (kon-koe). `/api/koe/media` sets its own body limit for
  WhatsApp video and documents.
- Lite mode now logs a statement that has waited 10 s for PGlite's only connection, with the stack that
  started it, instead of the API hanging in silence (`watchLiteConnection`).
- Lite mode (PGlite, one connection) wedged the whole database when a kon route or queue job opened a
  sealed secret, or when a site admin or editor called a kon route: the secret access log and the
  fresh session read used another connection while the request transaction held the only one. In lite
  mode both now go through the request (Postgres is unchanged).
- `createTestKonContext` silently dropped `secrets`, `automation` and `entities` overrides, so a kon
  under test took the "host without it" branch.
- A stored action listening to `entry.created`, `entry.updated`, `entry.deleted` or
  `post.published` ran twice for each event: the legacy function dispatcher subscribed to the
  same events as the actions engine.
- `rekey-secrets.ts` did not re-encrypt `external_mcp_servers.auth_header_value`; after a key
  rotation those headers no longer decrypted.
- Page builder: `clone` and `duplicate` keep `visibleFrom` and `visibleUntil`. A scheduled block
  was public at once in the copy, and publishing the copy duplicated it.
- Page builder: creating, editing, moving, duplicating or deleting a block moves the page's
  `updatedAt`, so the sitemap `lastmod` follows block edits.
- Page builder: `GET /block-types` lists every type the API saves (36), not only the 12 it
  describes. The others carry `described: false` and an empty `schema`.
- Rate limiter: a site that signs its requests with the 0.8 names (`x-kitsuden-sitio`,
  `x-kitsuden-cliente`, variable `SITIO_API_CLAVE`) is counted per visitor again. The rename had
  left the fallback reading the new header twice, so those sites shared one bucket.
- Admin panel: «New game» opens the create form (`?create=1`); its link pointed at a parameter
  nothing read. The «New …» button uses the kon's `singularName`, or a safe singular, instead of
  trimming an «s» off the table label.
- `sdk:check` and `sdk:openapi` leave out kons installed locally from kitsuden-kons whose
  operations are not in the core snapshot (`--with-local-kons` brings them in). With kons
  installed, `--check` failed and a plain write pulled them into the core SDK.
- Core guards that read installed kons follow their current code (English names, Svelte
  `admin-src` sources, the rebuilt panel) and accept a partial install; they failed whenever
  kons were installed locally.

### Security

- **A kon that is off cannot gate or lift the body limit of a route that is not its own.** The
  gates and own body-limit paths of a kon reserved for activation without a restart were
  registered at its candidate mounts before those were checked: a kon.json with
  `"mount": { "path": "/api" }` and `"http": { "ownBodyLimit": ["/"] }` lifted the body limit of
  the whole API, and a gate there could close `/api/auth`. `registerKonHttp` now refuses any mount
  that is not `/api/<segment>…`, and a kon that is off is reserved, gates included, only at mounts
  that pass that check and that neither the core nor a loaded kon serves
  (`reservableMountRoutes` in `lib/deferred-kons.ts`).
- The API documentation viewers (`/api/docs`, `/api/docs/modern`) loaded their code from jsDelivr
  with no pinned version, on pages where people paste tokens. The API now serves pinned copies
  itself, downloaded and verified by `scripts/docs-viewers.mjs` (npm tarball integrity, then SRI per
  file), with a nonce-based CSP that allows connections only to the API. Scalar's telemetry, font
  CDN, AI agent and MCP generator are off. `@hono/swagger-ui` is no longer a dependency, and
  `/api/docs-legacy/modern` (another unpinned Scalar page) is gone; `/api/docs-legacy` redirects to
  `/api/docs`.
- Files a kon stores were readable by anyone holding their address: `ctx.storage.getSignedDownloadUrl`
  returned the public URL for every key, on local disk and on S3. Keys under `private/` are now served only
  through a short-lived signed address (an HMAC on local disk, a presigned GET on S3); `/media/private/…`
  without a valid signature answers 404. See [docs/kons/storage.md](docs/kons/storage.md).

- Rate limiter: the site key is compared in constant time over buffers padded to one length,
  with no hash in between. A bare SHA-256 and then an HMAC of it were both flagged by CodeQL
  as a password hashed insecurely (`js/insufficient-password-hash`).
- Dependencies: every open osv-scanner alert is closed.
  - `@hono/node-server` 2.1.8 everywhere, including the copy used by the MCP SDK.
  - `astro` 7.4.12 and `@astrojs/node` 11.1.13 in the starter.
  - `esbuild` 0.28.2 and `minimatch` 11 through overrides.
- Dependencies: `deepmerge` has no release that fixes GHSA-gcqx-w48m-w2h4 (prototype poisoning).
  The repository keeps a fixed copy in `packages/deepmerge`, and a pnpm override points every
  `deepmerge` at it.

### Removed

- **The panel no longer carries the screens of kons outside the core.** kon-blog (the posts list and
  the post editor with its writing modes, SEO and social previews), kon-games (collections),
  kon-conta (journal, disbursement and template forms, reports), kon-dms (documents), kon-newsletter
  and kon-directory (org chart) now ship their own element views (`type: "element"` in their
  `kon.json`), from Kitsuden/kitsuden-kons. Gone from `packages/admin`: those views, the blog editor
  components (`components/blog`, `components/editor`), the `/content/edit` and `/directory/org-chart`
  routes, their `grimoire-loader.ts` keys and `api.ts` methods (about 160) and their strings, plus
  screens no kon reached any more (academy, streamers, the CRM dashboard and deal form, the agile and
  CRM service clients). The registry's `getViewPath` keeps only the core's own screens. Update those
  kons before this core, or their tabs come up empty.

- **kon-vekstudio and kon-ocr-training give way to kon-vlkr.** Documents and OCR go through one kon,
  `kon-vlkr` (mounted at `/api/vlkr`), the bridge to vlkr, the CPU-first Rust reader, and to VLKR
  Studio, its review and training frontend. `kitsuden.config.ts`, `grimoire-documents` (it now
  requires `kon-vlkr` and `kon-dms`), the body limit, the authorization-matrix and Schemathesis
  scripts, the data explorer and both landings name it. The admin's vision LLM view
  (`VisionConfigView`) and its strings are gone: those backends are configured in the vlkr server.

- **Breaking (engine API):** `s3`, `BUCKET` and `PUBLIC_URL` are no longer exported by `@kitsuden/engine` or
  `apps/api/src/services/storage`, and `getS3Client` is internal to `storage.ts`. A raw client plus the bucket
  name let a kon bypass the bucket choice and write a `private/` key to the public bucket. Kons store files
  through `ctx.storage` (or the exported `uploadFile`, `uploadBuffer`, `deleteFile`, `fileExists`, `getFile`,
  `generateSignedDownloadUrl`, which all pick the bucket). No kon used them. `tests/unit/storage-single-seam.test.ts`
  fails if they come back or a kon imports `@aws-sdk/*` or `lib/storage` directly.
- `createStorageAdapter` and its four adapter classes in the media kon: a second storage implementation that
  nothing called, with none of the public/private rules (its `getPublicUrl` gave a public address for
  `private/` keys). `testStorageConnection`, the settings-form probe, stays.

### Changed

- `agent_audit_logs` is append-only (migration `0088`): `UPDATE`, `DELETE` and `TRUNCATE` are
  refused except by the retention function, and deleting an agent no longer deletes its audit
  rows (the foreign key is gone). Scripts or tests that deleted audit rows must stop doing so.
- The promotion contract has two new fallback reasons, `target_has_credentials` and
  `runtime_changed`, and `new_outbound_hosts` also covers `egress` rules.

- `link()` refuses a relation that is not lower case letters, digits and `_`, and stores a
  relation with no direction (`related`, `same_person`) with its ends in a fixed order, so
  writing it from both sides gives one row. Links written before this are not rewritten.
- Admin panel: SvelteKit 3, Vite 8 and `@sveltejs/vite-plugin-svelte` 7, which closes the two
  SvelteKit 2 advisories (an open redirect in `use:enhance`, and XSS through `cache-control` in
  prerendered pages).
  - The configuration moved from `svelte.config.js`, which SvelteKit 3 refuses, to `kit.config.js`,
    passed to `sveltekit()`.
  - `page` comes from `$app/state`.
  - Tailwind runs as a Vite plugin.
  - Two stale compiled `vite.config.js` and `vitest.config.js` files are gone. The first one had
    shadowed `vite.config.ts`, so production builds never dropped `console` calls.
- MCP: `kitsuden_query_collection` and `kitsuden_query_dataset` return 20 rows by default (was 50).
  Pass `limit` for more.
- MCP: kon tool schemas leave out the default integer bounds and the `pattern` next to a `format`
  (about 5 % smaller). The OpenAPI and the server's validation are unchanged.
- Security: a rule's `core:run-agent` step no longer fills `{{event.*}}` in its prompt with raw
  text. The agent handler fills it, marks the event text as untrusted data and holds the agent's
  writes for a person, as for a plain `agent` action.
- Security: `POST /api/code-graph/edit/:op` with `apply: true` answers 403 to an agent, even one
  with the `admin` scope. Only a person applies source edits; agents can still ask for a dry run.
- Security: the page-builder sanitizer now cleans blocks nested in a `grid` (`items[].content`) at
  save and at serve time, the same way as top-level blocks. Before, only their URLs were checked.
- Security: `format: "plain"` no longer skips the page-builder sanitizer for blocks other than
  `text` and `richtext`. A `callout` marked plain is rendered as Markdown, so it is now sanitized.
- Security: the promotion scanner reads a `/` after `++` or `--` as a division and reports it as
  `ambiguous_slash`, so code after it can no longer hide from the scan and the turbo route.
- Security: `GET /api/proposals`, `/api/proposals/:id` and `/api/proposals/:id/events` show a team
  member the result body of a proposal they could not approve as `REDACTED_CONTENT`, as the inbox
  does. Before, an editor could read there the responses of admin-only requests.
- Security: an agent request held for approval whose decoded path has a backslash, a control
  character or a `.`/`..` segment is refused with `ambiguous_path`, and an approved replay never runs
  such a path. Replayed, it could have reached a different route than the one approved.
- Security: a GraphQL document with a `delete…` mutation (`POST /api/graphql`) counts as a `DELETE`
  for the approval rules, so the default "hold every DELETE" rule now holds it.
- Security: an unattended agent run (cron, action, rule, queue) whose brain search puts in a shared
  note written by someone other than the agent or its signer holds every write for a person, even
  with approvals off. Interactive chat is unchanged.
- Security: the bundled SeaweedFS no longer lets anonymous read the whole media bucket. It reads only
  the public prefixes (`S3_PUBLIC_PREFIXES`, default `uploads transforms cartas juegos media dms`), and
  `private` can never be one of them, so a `private/` key needs its presigned URL.
- Security: the local `/media` route decides whether a key is private after normalizing it the way the
  disk does, so `uploads/../private/...`, a backslash or `Private/` no longer skip the signature check.
- Security: the connections OAuth callback only completes for the browser that started the round trip
  (an HttpOnly binding cookie) or a session of the same person. A consent link sent to someone else
  answers 403 instead of storing that person's account in the sender's connection.
- Security: kons get `ctx.realtime.capability(material)`, a channel name keyed by the server secret, for
  channels authorized to whoever names them (a web-chat visitor). A value read from the kon's tables no
  longer gives the channel.
- Security: MCP `kitsuden_update_record` keeps an entry's stored `data.ownerId`. Only an agent with
  `admin` may change it (and then `owner_id` moves with it); any other agent gets 403, so it can no
  longer slip rows into another user's per-owner view.
- Security: on a dataset whose workflow requires approval, MCP `kitsuden_create_record` and
  `kitsuden_insert_record` always store `draft`, and `kitsuden_update_record` refuses to publish an
  entry, as REST already did for agents.
- Security: `POST /api/datasets/export` (MCP `datasets__export-datasets`) answers 403 when the key
  carries a deny for any requested dataset (`!datasets:<slug>:*` or `:read`), even with `admin`.
- Security: an engine action's `meta.requiredScopes` follows the core scope rule: a `!` denial wins,
  `admin` included (`['admin', '!kon:crm:*']` no longer runs a `kon:crm:export` action).
- Security: the REST routes an engine auto-kon (`defineKon`) generates now require a human admin or an
  agent that opens the whole kon. Sorting and MCP filters accept only the model's column names
  (no raw SQL), and create and update write only model columns (update never changes `id`).
- Security: disabling or uninstalling a kon loaded at startup takes effect at once: its routes and MCP
  tools answer 404 "Kon not activated" instead of serving until the next restart.
- Security: `actsAsUserIn(kon, { wholeKon: true })` lets a kon policy that guards many operations accept
  an agent only with `user:act`, `admin` or a whole-kon scope, so a key scoped to one operation no longer
  opens the others.
- Security: the engine's email check excuses only the recipient's own record. Mail to an address the run
  read is still refused when it carries another customer's tracked value.
- Security: an agent no longer writes `data_sets` through the explorer, items, GraphQL or inline
  relations, so it cannot strip a field's customer-data mark there; `/api/data-sets` still checks it.
- Security: only a person writes secrets (agents get 403, even with `admin`), and `QUEUE_*`,
  `RATE_LIMIT_*` and `AGENT_KEY_*` are reserved keys, so an agent can no longer turn off job budgets.
- Security: `reports_aggregate` and running reports need, for an agent, a scope of the kon that owns
  the table, and refuse the columns a kon lists in `kon.json` `reportAccess.restricted`.
- Security: the secrets manager also reserves `APPROVALS_*`, `IDEMPOTENCY_*`, `OAUTH_*`, `METRICS_TOKEN`,
  `INJECTION_CLASSIFIER_URL` and the AI providers' base URLs; set them in `.env`.
- Security: data source responses show header names with a masked value instead of the stored token;
  a `PUT` that sends the mask back keeps the stored value.
- Security: the mailer quotes display names that hold special characters and refuses a recipient that
  is not one well-formed address, so a name or value with a comma cannot add recipients.
- Security: a `core:send-mail` rule step fills `{{…}}` in `to`, `cc`, `bcc` and `replyTo` as text, so
  an event value that is a list no longer sends the mail to every address in it.
- Security: `requireAdmin` and `requireScope` honour an agent key's `!pattern` denials, `admin`
  included, and `POST /api/mail/test` refuses a key that denies `mail:send`.
- Security: `!user:act` now stops an agent key with `admin` or `user:act` from counting as a
  signed-in account.
- Security: `/api/mail` and `/api/runs` sit behind the admin prefix gate, which re-reads the role from
  the database and applies the agent's denials.
- Security: first-run setup without a token (development API on loopback) needs a JSON body and a
  loopback `Host` and `Origin`, so a web page or DNS rebinding cannot claim the first administrator.
- Security: while no administrator exists, better-auth creates no account at all, so a first social
  sign-in is refused like a sign-up.
- Security: an incoming webhook with `authType: "bearer"` and no secret refuses every request, and an
  HMAC signature is checked only against the raw string body.
- Security: regenerating an agent's token (`POST /api/v1/agents/:id/token`) revokes its earlier static
  keys, and editing or deleting an agent over REST writes an audit entry.
- Security: `/llms.txt` sends `Vary: Origin, Host`, since its links come from the request's Host, and
  `GET /api/system/active-theme-config` no longer returns the error message on a 500.
- Security: a proposal's `before` values were read as the agent; an approver now sees only those their
  own access shows (the row is read again with their session), others are marked `beforeHidden`.
- Security: the agent's evidence on a proposal is hidden, like its body and diff, from someone who
  cannot approve it, and only such a person can schedule or close the proposal's later reviews.
- Security: an approved MCP record update no longer resends fields that were unchanged when proposed,
  so it cannot overwrite a newer value with a stale one.
- Security: approvals settings no longer fall back to "off" when the database does not answer at
  start-up or one stored value is invalid; only a database without the table keeps the old default.
- Security: a proposal made without a key replays with the scopes stored on it, never the agent's
  full set.
- Security: an MCP tool whose path parameters land on a sibling operation's route (an `id` equal to a
  static segment) is refused, so it cannot run that operation past the agent's `allowedTools`.
- Security: the SMTP driver never downloads an attachment `path` that is a URL; a path is a file on
  disk set by code.
- Security: a page's `customCss` cannot select on the `value` attribute (a way to read form fields
  through `url()`), and CSS escapes or comments no longer hide `@import` from the check.
- Security: a kon tool action (`agent.tool:…`) needs `mcp:write`, not `mcp:read`, unless it
  declares `meta.readOnly: true`.
- Security: tool calls made by agent runs in the engine spend the agent's daily write and budget
  quotas, and use the agent's untrusted-content wrapper (a kon tool action's result included).
- Security: an engine run with event data or earlier session turns skips the response caches; a
  session's history and a `traceId` are only reused for the agent they belong to.
- Security: external MCP servers and their OAuth endpoints are called through `pinnedFetch`, so the
  connection uses the addresses that were checked (no DNS rebinding).
- Security: changing an external MCP server's URL to another origin forgets its auth header, unless
  the same change sets a new one; a server name whose slug another server has is refused.
- Security: external MCP OAuth refuses metadata whose `resource` or `issuer` names another server,
  and the panel shows the token endpoint's `error` and `token_type` only when they are plain codes.
- Security: a kon hears another kon's events only when that kon shares them, in `events.public` or
  `events.subscribers` (in `defineKon` or `kon.json`); built-in lists keep the current cross-kon
  subscriptions working. kon-dc no longer receives `koe:message.received`. See docs/kons/events.md.
- Security: a kon emits only in its own namespace; an event under the core's or another kon's name is
  dropped and logged.
- Security: activating a switched-off kon without a restart checks the SDK its code declares, and
  refuses code whose kon id is not the installed one.
- Security: a kon is mounted only at `/api/<segment>…`; a kon declaring `/`, `/api` or a wildcard is
  not loaded.
- Fix: table changes reach realtime subscribers again; they were encoded twice and the row filter
  dropped them.
- Security: a kon switched off from the panel stops authorizing its realtime channels at once, and a
  second loaded kon with the same short id cannot take over its channels.
- Security: `ctx.realtime.broadcast` sends only on the kon's own channels (`kon:<short>:` or
  `<short>:`), not on `table:`, `entry:`, `content:`, `user:` or another kon's.
- Security: a kon id with `--` or a trailing `-` cannot keep automation rules, so its rule slugs cannot
  collide with another kon's.
- Security: a kon's rule step is validated again with the config filled from the event; a refused
  step fails without running.
- Security: `ctx.agents.run` passes the engine only the documented `KonAgentRun` fields.
- Security: kon assets no longer fall back to `packages/core/<id>`, so a folder there that is not a
  kon (or `packages/core` itself, for the id `kon-`) is never served.
- Security: signed `/media` addresses of private files percent-encode the key, so a `?`, `#` or `%`
  in a key no longer cuts the path short.
- Security: an rlsRule with an operator the builder does not know matches no row instead of being
  dropped, which opened the whole dataset.
- Security: the database policy that opens public datasets honours an agent's
  `!datasets:<slug>:read` denial (migration 0092), as the application already did.
- Security: the data explorer refuses to sort by, or write, a secret column, and a write to a table
  read by introspection refuses a field name that is not a plain identifier instead of rewriting it.
- Security: `GET /api/data-sets/:id/indexes/suggest` answers 404 for a dataset the caller cannot see.
- Security: `kitsuden_links` treats only an empty id and role as the system, and a row without owner
  is written only by the system and `admin` (migration 0093); the RLS helper functions run as their
  caller with a fixed `search_path`.
- Fix: `kitsuden_rls_owned` works with a uuid owner column.
- Security: the client IP counts `TRUSTED_PROXY_HOPS` proxies from the right of `X-Forwarded-For`
  (0 = the socket only) instead of skipping private entries, which let a client plant the IP the
  rate limiter saw. Unset means one proxy; the TLS overlay sets 2. Upgrade: with one proxy of your
  own in front of the API nothing changes; with two, set `TRUSTED_PROXY_HOPS=2`
  (docs/install/variables.md). better-auth's own sign-in limiter now reads the same resolved IP.
- Startup: in production outside public mode, an unset or localhost `BETTER_AUTH_URL`, `ADMIN_URL`,
  `WEB_URL` or `ALLOWED_ORIGINS` prints a warning naming each variable. It does not stop the start
  (a LAN or laptop install may mean it); public mode still refuses.
- Security: the external MCP OAuth callback only completes for the admin who started it (same
  session) or the browser holding the HttpOnly binding cookie the start sets; anyone else burns the
  state before any token exchange. Upgrade: open the authorization URL in the browser that started
  it, or one signed in as the same admin.
- Security: static agent keys record who minted them (`created_by`, migration 0094); when that
  person loses `admin` or their account is deleted, their live static keys are revoked
  (`revoked_by = system:demotion`) with an audit entry. Upgrade: keys minted before 0094 have no
  creator and keep working; rotate them to tie them to an admin (docs/agents/permissions.md).
- Security: an agent's `!` deny can now close a legacy core route by its `core:<area>:<access>`
  name (`!core:secrets:*`, `!core:*:write`), `admin` included. Upgrade: a deny with a leading
  wildcard such as `!*:write` now also covers legacy core routes (docs/agents/permissions.md).
- Security: kon queue names are scoped per kon (`<short id>:`), so a kon cannot handle another
  kon's queue or a core one (`kitsuden-*`), and it queues jobs elsewhere only when the owner opens
  the queue (`senders`) or the core allows it; kons also get `ctx.queue`. Upgrade: koe, chat and
  ingest keep their names; another kon's plain name (`sync`) becomes `<short>:sync`, and jobs
  already queued under `sync` still drain (docs/kons/queues.md).

## [0.9.0-beta]

First public release. Kitsuden is a JS backend where a model is declared once and agents can use
it, with permissions, human approval and an audit trail. Everything below is new to the public
repository; [Upgrading from a pre-release build](#upgrading-from-a-pre-release-build-08) is only
for installs that ran an earlier, unpublished version.

The `v0.9.0-beta` tag and its GitHub release are pending: until they exist, the links at the end
of this file point at `main`, and nothing is published to npm, PyPI or a container registry.

### Added

**Core**

- `defineOperation` and `defineModel`: one declaration produces REST, OpenAPI, MCP and
  authorization, and `defineModel` also produces the table and migration.
- Row-level security on Postgres, checked by the API before it serves.
- Transactional job queue and outbox on Postgres; Valkey is optional.
- Code promotion pipeline with a sandbox, a scanner and automatic rollback.
- Agent memory, traces, signed webhooks and semantic search.
- `ctx.effect(key, fn)` in actions and `kitsuden.effect(key, fn)` in panel-defined code actions:
  an external effect (an email, a payment) runs at most once per key, even when the queue retries
  the job. Outgoing webhooks send an `Idempotency-Key` header.
- Migration folders can carry `history.json` (`renamed`, `previousChecksums`): a file renamed or
  reworded after being applied keeps its place in the history instead of running again or
  stopping the runner as drift.
- Point-in-time restore (`KITSUDEN_PITR=on`, `docker/pitr-restore.sh`), `docker-compose.replica.yml`
  and the high-availability guide.

**Agents**

- Agent identities with scoped keys, human approval and proposal mode, and audited actions. New
  agent keys expire after 90 days by default (`AGENT_KEY_DEFAULT_EXPIRY_DAYS`, `0` = never).
- MCP server at `/api/mcp`, OAuth 2.1 for MCP clients, and a standalone MCP server.
- Versioned agents: the version on every trace, and list, view and restore at
  `/api/v1/agents/:id/versions`. A version includes the agent's scopes and MCP settings.
- Agent data ledger: a proposal that writes a record can be approved field by field, with edited
  values (fields left out of a `fields` list are rejected); agents attach `_evidence` per field,
  kept in `field_evidence` and returned in `_provenance.fields`, whether the write was held or not.
- Agents record what they chose not to do (`kitsuden_record_decision`,
  `POST /api/agent/decisions`); admins and editors see it in Approvals → Discarded.
- Unattended runs (cron, events, HTTP triggers) can refuse a write that would be held, with
  `403 KITSUDEN_E_DENIED_UNATTENDED` and an `alternative`; `hold` stays the default.
- Queue jobs queued by an agent are charged to its daily budget (`QUEUE_AGENT_JOB_COST`); with
  the budget spent they are postponed or failed. Decisions can schedule a later review, which
  emails the person who scheduled it when mail is configured.
- External MCP servers: a human-only registry at `/api/admin/mcp-servers` fingerprints each tool
  and holds new or changed ones for review. Agents call approved tools as `ext_<server>_<tool>`
  with an explicit `mcp-external:<server>:<tool>` scope (`admin` does not grant it, a denial
  wins); every call is a write for approval and quota, re-checks the fingerprint, has capped
  output wrapped as untrusted, and is audited.
- The Anthropic provider sends assistant turns back unchanged, streams text, defaults to
  `claude-opus-5-5` and opts into the server-side refusal fallback where the model supports it
  (`ANTHROPIC_FALLBACKS=off` turns it off). The OpenAI provider streams too. A tool call whose
  arguments do not parse still gets a result, so the model learns what went wrong.

**Customer data**

- Fields marked `sensitivity: "customer" | "personal"` do not leave: they are refused in sandbox
  `fetch`, redacted in `webhook_out`, agent notifications and prompts to a model or embeddings
  provider that is not allowed for them, unless the host is allowed (`KITSUDEN_CUSTOMER_DATA_HOSTS`,
  `customerDataHosts`). The check recognises transformed copies (base64, base64url, hex, SHA-256,
  SHA-1 and MD5 digests, phone numbers reformatted to digits).
- In an engine run, the email tool refuses customer data for a recipient domain not allowed for
  it, except the customer whose address was read.

**Kons**

- Kons: optional modules installed with `kitsuden kon add`, with a signed registry. They live in
  [kitsuden-kons](https://github.com/Kitsuden/kitsuden-kons); the core ships none of their code.
- `kitsuden make kon <name>` writes a kon that compiles, reads its version and tables from
  `kon.json`, and whose test runs behind the host's per-request row security. It works in a
  Kitsuden project, in a kons repository, and anywhere with `--standalone [dir]`. `make policy`,
  `make model`, `make request`, `make job` and `make test` work in a kons repository too (`--kon`).
- Row security in one line from a kon migration: `kitsuden_rls_team`, `kitsuden_rls_owned` and
  `kitsuden_rls_public_read` (`agent-functions.sql`). `actsAsUserIn(kon)` in `@kitsuden/engine`
  is the `actAsUser` rule of a kon policy.
- Kons can run the core's agents (`ctx.agents.run`, with the agent's model, scopes, approval and
  traces; `allowedTools` and `toolset` only narrow), use the configured embeddings provider
  (`ctx.ai.embed`), declare tool groups for agents (`mcpToolsets`, requested as `kon:<id>/<set>`),
  emit their own events for actions (`<kon>:<what>`) and announce a change only after its
  transaction commits (`afterCommit`).
- `kitsuden kon add --docker` writes `docker-compose.kons.yml` from `kitsuden.kons.json`.

**Install and clients**

- `install.sh` and `install.ps1`: one command to a running install, with generated secrets, free
  ports and the setup token on screen. `KITSUDEN_INSTANCE` prefixes containers, volumes and
  network, so two installs can share a machine.
- `npm create kitsuden` (the `create-kitsuden` package, not yet published).
- Admin panel, CLI, and TypeScript, React and Python clients. A kon's typed client comes from
  `node scripts/sdk/generate.mjs --from-url=<API>` or `--from-kon=<dir>`.
- Swift, Kotlin and Dart SDKs (datasets and entries, problem+json errors, idempotent writes).
  Their tests have not run yet.
- `docs/api-stability.md` (a draft) and `apps/api/scripts/rekey-secrets.ts`.

### Security defaults

- First-run setup requires a one-time token in production. Outside production the API listens on
  127.0.0.1; listening beyond loopback requires the setup token and closes sign-up unless
  `KITSUDEN_SIGNUP=open`.
- Registration is closed by default in production (`KITSUDEN_SIGNUP`).
- The API refuses to start in production with a placeholder secret, without
  `KITSUDEN_SECRETS_KEY`, or with a database role that bypasses row-level security.
- Two-factor sign-in (authenticator app, backup codes) and magic links, with
  `KITSUDEN_ADMIN_MFA=required` for admins.
- A demoted, deleted or revoked admin or editor session stops working at once on every route.
- Agents cannot create agents, change their scopes or issue their keys; they cannot change a code
  action's trigger or status, an action's customer-data hosts, or a field's customer-data mark. An
  editor cannot approve proposals of an agent they sponsor.
- Outbound calls (sandbox `fetch`, `webhook_out`, CIMD, agent notifications) connect only to the
  address they checked; `webhook_out` reaches only public addresses, does not follow redirects and
  caps its answer and retries (`KITSUDEN_WEBHOOK_ALLOW_INTERNAL` is the opt-in).
- GraphQL and `POST /api/datasets/query/:table` do not expose credential tables or columns holding
  a live secret.
- Panel CSP uses SvelteKit hashes, without `'unsafe-eval'` and with `connect-src 'self'`
  (`KITSUDEN_PANEL_CONNECT_SRC` adds hosts). Per-route body limits: media upload 201 MB, dataset
  import 100 MB (`DATASET_IMPORT_MAX_MB`).
- Error logs mask tokens in paths, MCP hides 5xx detail in production, backups are owner-only,
  passwords stay off command lines, and CI actions are pinned to SHAs.
- Security scanning on every push and pull request, and before every release: gitleaks,
  OSV-Scanner (fails on HIGH and CRITICAL), Checkov, CodeQL and Trivy on the four images.
  OWASP ZAP and OWASP Dependency-Check run weekly; GitGuardian and Snyk run when their key is
  set. Released images will carry an SBOM, SLSA provenance and a signed attestation (no image is
  published yet). The final image stages run `apk upgrade`. See `docs/security-scanning.md`.

### Changed

Since the repository opened, before the tag:

- The admin panel runs on Tailwind CSS 4: the theme lives in `@theme` in `src/style.css` (no
  `tailwind.config.js`), PostCSS uses `@tailwindcss/postcss`, and components that `@apply` in their
  `<style>` declare `@reference`. The runtime theme engine still repaints the panel through the
  `--kitsuden-*` variables.
- Bun 1.4.4 in the images and CI; Valkey 9.1.3 in the compose files and CI; pgvector 0.8.7,
  SeaweedFS 4.52, Caddy 2.11, nginx-unprivileged 1.31; hono 4.13.16, drizzle-orm 0.45.4,
  typescript-eslint 8.72.1; the GitHub Actions to their current majors.

### Fixed

- Code actions failed on Linux and in Docker: the sandbox launched `node` without a `PATH`.
- Runtime images no longer carry esbuild's Go binaries or the base image's npm.
- Operations with a path parameter declare their 404 in the OpenAPI and the generated clients.
- `docker-compose.yml` passes to the API every variable `.env.production.example` documents:
  `KITSUDEN_ADMIN_MFA`, `ENABLE_CODE_ACTIONS`, `KITSUDEN_SANDBOX_FETCH_ALLOW`,
  `KITSUDEN_WEBHOOK_ALLOW_INTERNAL`, `KITSUDEN_CUSTOMER_DATA_HOSTS`,
  `KITSUDEN_EXTERNAL_MCP_ALLOW_INTERNAL` and `PAYMENTS_ALLOWED_PLANS` never reached the container,
  so setting them in `.env` did nothing. It also passes the social sign-in variables
  (`GITHUB_*`, `GOOGLE_*`, `DISCORD_*`, `AZURE_AD_*`) and, to the database,
  `PG_MAX_SLOT_WAL_KEEP_SIZE`.
- `install.sh` stops at once, with the reason, on a machine without `curl`.
- `GET /api/brain/memory/export/okf` accepts at most 200 `noteIds` per call. The old cap
  (20,000 characters) was more than a URL can carry: the HTTP server answered an empty `431`
  before the API saw the request.

### Upgrading from a pre-release build (0.8)

Only for installs that ran an unpublished 0.8 build. A fresh install can skip this section.

**The block contract is English (breaking).** Block data keys, the editorial layer kon-games keeps
over a game's blocks, its routes and `GET /api/version` were Spanish. The `games` and
`games-editorial` contracts go from 1 to 2 (`page-builder` stays at 1). The full table lives in
`packages/shared/src/block-keys.ts`.

| Where                                          | 0.8                                                                                           | 0.9                                                                                    |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| any block's data                               | `titulo`, `subtitulo`, `descripcion`, `nota`                                                  | `title`, `subtitle`, `description`, `note`                                             |
| `comments`                                     | `orden` (`mejores`, `nuevos`, `antiguos`)                                                     | `order` (`best`, `newest`, `oldest`)                                                   |
| `dex`                                          | `segmento`, `campos`, `facetas`, `habilidades`, `rasgo`, `evolucion`, `noticias`              | `segment`, `fields`, `facets`, `skills`, `trait`, `evolution`, `news`                  |
| `affinity`                                     | `campos`, `etiquetas` (`progenitor`)                                                          | `fields`, `labels` (`parent`)                                                          |
| `event-search`, `race-planner`                 | `campos`                                                                                      | `fields`                                                                               |
| `card-browser`                                 | `juegoDeCartas`, `facetas`                                                                    | `cardGame`, `facets`                                                                   |
| `deck-builder`, `deck-showcase`                | `juegoDeCartas`                                                                               | `cardGame`                                                                             |
| `deck`                                         | `juego`, `arquetipo`, `mazo`, `vista` (`resumen`, `lista`)                                    | `game`, `archetype`, `deck`, `view` (`summary`, `list`)                                |
| inside `fields`                                | `clave`, `nombre`, `imagen`, `icono`, `numero`, `grupos`, `opciones`, `descripcion`, `fuente` | `key`, `name`, `image`, `icon`, `number`, `groups`, `options`, `description`, `source` |
| each `facets` / `chips` / `skills.groups` item | `campo`, `etiqueta`, `herramienta`                                                            | `field`, `label`, `tool`                                                               |
| `skills`, `trait`, `evolution`, `news`         | `campo`, `clave`, `nombre`, `imagen`, `icono`, `grupos`                                       | `field`, `key`, `name`, `image`, `icon`, `groups`                                      |
| game block `editorial`                         | `titulo`, `descripcion`, `oculto`, `orden`                                                    | `title`, `description`, `hidden`, `order`                                              |
| `GET /api/version`                             | `producto`, `contratos`                                                                       | `product`, `contracts`                                                                 |

Routes: `PATCH /api/games/:id/bloques/:bloqueId/editorial` → `PATCH /api/games/:id/blocks/:blockId/editorial`
and `PUT /api/games/:id/bloques/orden` → `PUT /api/games/:id/blocks/order`. Stored data is
migrated (`kon-blocks/0010_english_block_keys.sql`, kon-games and kon-blog
`*_english_block_keys.sql`); an object that has both names keeps the English value. Until 0.10 the
readers still accept a 0.8 key when the English one is absent; writes accept English only, and a
0.8 key is a 422 whose `hint` names the English key. Needs `@intijs/adapter-kitsuden` with
`games` v2.

**The rest of the core is English too.**

- Scopes (`content:edit`, `user:act`), JSON fields, enum values, the `x-kitsuden-site` and
  `x-kitsuden-client` headers, the `maturity` key in `kon.json`, and SQL tables, columns and
  functions (migration `0060` converts stored data; `0075` renames what it missed and drops the
  Spanish-named agent helper wrappers, so kon migrations must call the English names).
- `POST /api/datasets/:id/compare` answers `differences` (was `diferencias`).
- The injection classifier's queue is `kitsuden-injection-classifier` (was
  `kitsuden-clasificador`): drain the old queue before upgrading. Agent quota counters in Valkey
  use the `kitsuden:quota:` prefix and start from zero.
- Reason codes: `not-replayable` (was `no-repetible`), `not-deferred` (was `no-diferido`); the
  RBAC action label is `administer`.
- Core migrations 0036–0059 and the blocks module's 0002–0009 have English file names; their
  `history.json` maps them to the old ones, so they do not run again.
- `docker/sql/change-media-domain.sql` takes `-v domain=` (was `-v dominio=`).

**Removed.**

- Kon code from the core: the generated kon SDK, tournament and tier list MCP tools, React hooks
  and the Viggo grimoire moved to the kons repository, and so did kon routes in the authorization
  matrix. A fresh install no longer creates blog and games tables (migration `0061`).
- The `create-kon` and `kon:create` aliases (use `kitsuden make kon`) and the `create-kitsuden`
  command inside `@kitsuden/cli` (it is the `create-kitsuden` package now, `npm create kitsuden`
  once that is published; `kitsuden init` stays).
- `data_sets.game_id` (migration 0073) and `gameId` from the dataset API, schema and SDKs; a
  `gameId` sent by old clients is ignored.
- `rlsContextMiddleware`, `withRLSQuery`, `withRLSContextOnly`, `withAdminRLS` and
  `lib/agent-rls.ts` (unused, unsafe semantics).
- The `/api/sistema` routes (use `/api/system`), the Spanish environment variable names and the
  old model vocabulary (`modelos.snapshot.json`, `*.modelo.ts`).

**Behaviour an existing install notices.**

- The database container starts through `docker/postgres-entrypoint.sh` (the next
  `docker compose up -d` recreates it); nothing changes unless `KITSUDEN_PITR=on`.
- `DDL_DB_PASSWORD`: compose builds `DATABASE_DDL_URL` from it, so kons can be enabled from the
  panel.
- `docker-compose.dev.yml` names its containers, volumes and network after `KITSUDEN_INSTANCE`
  (default `kitsuden`, so existing setups keep their names and data).
- The app role is created before migrating. It used to be created after, so migrations 0056 and
  0057 skipped their grants and background jobs never ran.

[Unreleased]: https://github.com/Kitsuden/kitsuden/compare/v0.9.5-beta...HEAD
[0.9.5-beta]: https://github.com/Kitsuden/kitsuden/compare/v0.9.0-beta...v0.9.5-beta
[0.9.0-beta]: https://github.com/Kitsuden/kitsuden/releases/tag/v0.9.0-beta
