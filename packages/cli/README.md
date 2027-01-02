# @kitsuden/cli

Command-line tools for [Kitsuden](https://github.com/Kitsuden/kitsuden).

This README documents the commands that are tested (`packages/cli/tests`):

- `kitsuden new` creates a **frontend website** that reads from a Kitsuden API.
- `kitsuden install`, `migrate`, `dev` and `createadmin` run a Kitsuden project: one made with
  `npm create kitsuden` (the server from npm) or a checkout.
- `kitsuden make` generates code **inside the Kitsuden monorepo**: a kon, a policy, a request, a job or a test.

`kitsuden --help` also lists other commands (`init`, `deploy` (Railway only), `gen types` and more). They are experimental, they are not covered by these tests, and this README does not document them.

## Requirements

- Node.js 22.12 or newer and pnpm 9 or newer.
- For `kitsuden make`: a clone of the Kitsuden repository with its dependencies installed (`pnpm install`).

From the Kitsuden repository, build the CLI and run it with Node:

```bash
pnpm --filter @kitsuden/cli build
pnpm kitsuden --help     # same as: node packages/cli/dist/index.js --help
```

From npm: `npx @kitsuden/cli@beta --help`, or `npm install -g @kitsuden/cli@beta` and then
`kitsuden --help` (the `kitsuden` package gives the same command). The examples below
call it `kitsuden`.

## `kitsuden new <name>`

Creates a website from the neutral starter (`packages/starters/kitsuden-starter-basic`). The starter is an Astro 7 server-rendered site that shows page-builder pages, the blog and the media library. Inti visual editing is optional. The starter's own README is copied into the project and explains all of this.

```bash
kitsuden new my-site --api-url http://localhost:3000
```

The command:

1. copies the starter into `./my-site`, leaving out `node_modules`, `dist`, `.astro`, `.env` and other local state;
2. renames the package to `my-site` and removes the monorepo's `repository`, `author` and `license` fields;
3. writes `.env` from `.env.example`, setting `KITSUDEN_API_URL`, `SITE_URL` and `SITE_NAME` (`KITSUDEN_SITE_KEY` stays commented out because it is a secret: add it by hand);
4. runs `pnpm install` if you passed `--install` or `--quickstart`;
5. prints the next steps.

Example output:

```
✔ Created …\my-site
  starter: …\packages\starters\kitsuden-starter-basic (monorepo)
  .env: KITSUDEN_API_URL=http://localhost:3000 SITE_URL=http://localhost:4321

Next steps

  cd my-site
  pnpm install
  pnpm dev            # http://localhost:4321 (needs the API running)
  pnpm build          # production build; it does not call the API
  pnpm start          # serve dist/ (reads KITSUDEN_API_URL at start)
```

| Option               | Effect                                                                                                   |
| -------------------- | -------------------------------------------------------------------------------------------------------- |
| `--api-url <url>`    | `KITSUDEN_API_URL` in `.env`: where the site's server reaches the API. Default `http://localhost:3000`.  |
| `--site-url <url>`   | `SITE_URL`: the public origin, used for canonical URLs and the sitemap. Default `http://localhost:4321`. |
| `--site-name <name>` | `SITE_NAME`. Default: the project name.                                                                  |
| `--install`          | Run `pnpm install` in the new project.                                                                   |
| `--quickstart`       | Ask no questions, use the defaults and run `pnpm install`.                                               |
| `-y`, `--yes`        | Ask no questions and use the options or the defaults.                                                    |
| `--from <dir>`       | Copy this starter folder instead of the default one.                                                     |
| `--grimoire <id>`    | Lay a grimoire template's pages over the starter (`commerce`: `/store`). The API needs its kons on.      |
| `--api`              | Print how to get a Kitsuden API running. Works with or without a name.                                   |

In a terminal, `new` asks for the API URL unless you passed `--api-url`, `--yes` or `--quickstart`. Without a terminal (CI, pipes) it never asks a question. It refuses to write into a folder that already has files in it.

The command looks for the starter in this order: the `--from` folder, then the copy inside the CLI package (`templates/starter-basic`, which `prepack` adds when the package is packed), then the monorepo's `packages/starters/kitsuden-starter-basic`.

### The API is not created

`kitsuden new` creates only the website. There are no published Kitsuden API images yet, so the CLI does not generate a `docker-compose.yml` for the API. Such a file would point to images that do not exist. Install the API from the Kitsuden repository by following `docs/install/`:

- `server.md`: Docker (recommended).
- `local.md`: local development with Bun, Postgres and Valkey.
- `first-run.md`: migrations and the first admin.

`kitsuden new --api` prints the same pointers.

## `kitsuden init <name> --template <grimoire>`

A project that ends in something to open: the grimoire's kons on, a little sample content, and a
website (`site/`) with the grimoire's pages.

| Template      | Grimoire               | Sample content                                                                        | Pages                                                                                      |
| ------------- | ---------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `default`     | none                   | none                                                                                  | none (infrastructure and settings only)                                                    |
| `commerce`    | `grimoire-commerce`    | three products                                                                        | `/store`, `/store/<product>`                                                               |
| `gaming`      | `grimoire-gaming`      | two games, a three-page wiki for one                                                  | `/games`, `/games/<game>`, its wiki                                                        |
| `tournaments` | `grimoire-tournaments` | a four-player bracket with one result in                                              | `/tournaments`, each with its bracket                                                      |
| `worlds`      | `grimoire-worlds`      | a three-page world wiki, a map with three markers, eight lore entities and a timeline | `/world` (wiki, map, lore), `/world/<page>`, `/world/entities/<entity>`, `/world/timeline` |

```bash
kitsuden init my-store --template commerce --kitsuden ../kitsuden
cd my-store
docker compose up -d                 # Postgres, 127.0.0.1 only
node scripts/kitsuden.mjs setup      # kons, migrations, sample content
node scripts/kitsuden.mjs api        # the API on http://localhost:3000
node scripts/kitsuden.mjs site       # another terminal: http://localhost:4321/store
node scripts/kitsuden.mjs doctor
```

The grimoire is not in the checkout: it lives with its kons, in `grimoires/<id>/` of the kons
repository. `init` reads it from there (cloning the repository into `.kitsuden/kons` when it is
given as a URL) and writes `KITSUDEN_GRIMOIRES_DIR` into the project's `.env`.

The API runs from a Kitsuden checkout (`--kitsuden`, or found from the current folder) with the
**project's** `.env` only (`bun --env-file`). The kons are loaded from their own folder through
`KITSUDEN_KONS`, so nothing is written into the checkout. They come from `--kons-from` (a
kitsuden-kons folder or a git URL), else `KITSUDEN_KONS_SOURCE`, else `../kitsuden-kons` next to the
checkout, else the official repository, which setup clones into `.kitsuden/kons`.

A template is `templates/<id>/`: `template.json` (grimoire, main page, the sample text on it, other
pages and API reads to check, shared parts to `include`), `seed.sql`, and `site/` (files laid over
the starter; `src/lib/extra-nav.ts` adds the header link). `templates/_wiki/` is the wiki renderer
gaming and worlds share: Markdown with `[[links]]`, raw HTML escaped. The kons come
from the grimoire's own `grimoire.json`. A kon may ship pages of its own in `kons/<id>/site/`:
`setup` lays them over the project's `site/` and keeps every file the project already has, so
what only one kon needs stays in that kon. The old dataset templates (`blog`, `saas`, `ecommerce`)
are gone.

## `kitsuden kon add|remove|list`

Kons are not part of the Kitsuden core: they are installed from
[kitsuden-kons](https://github.com/Kitsuden/kitsuden-kons) (or any
repository with `kons/<kon-id>/kon.json`).

```bash
kitsuden kon add blog                         # from ../kitsuden-kons, else the official repo
kitsuden kon add shop --from https://github.com/acme/kons.git --ref v1.2.0
kitsuden kon add blog --link                  # use it in place (kon development)
kitsuden kon list [--available] [--json]
kitsuden kon remove blog                      # tables and data stay
```

`add` checks the kon's `sdk` against this Kitsuden (`GET /api/version` of
`--api-url`, or the core's code), installs its kon dependencies, copies it to
`packages/kons/<kon-id>/`, declares it in `kitsuden.kons.json`, runs
`pnpm install` and `apps/api/scripts/migrate.ts --kon <kon-id>`. It refuses to
overwrite a copy with local changes unless `--force`. Details:
[docs/kons/installing.md](../../docs/kons/installing.md).

## `kitsuden kon eval <kon>`

Runs the cases in the kon's `evals/*.eval.json` in a disposable lite instance: no Docker, no
`.env` read, nothing left behind. The case's own solution must pass and an agent that does nothing
must fail, or it exits 1.

```bash
kitsuden kon eval crm                                 # free: checks the cases
kitsuden kon eval crm --file pipeline --case win-deal
kitsuden kon eval crm --harness internal              # in a kons repository: also cases with SQL
kitsuden kon eval crm --model --yes --max-usd 0.50    # also a model; this spends money
```

The format and the options: [docs/kons/evals.md](../../docs/kons/evals.md).

## `kitsuden install <kon...>`

Installs kons from npm, like `pip install` plus `INSTALLED_APPS`: each kon is its own package,
`@kitsuden/kon-<id>`, published as TypeScript source.

```bash
kitsuden install wiki                    # @kitsuden/kon-wiki, latest
kitsuden install wiki@1.4.0 blog --enable
kitsuden install @acme/kon-shop          # another publisher's kon
kitsuden install ./kon-shop              # a folder, or a tarball from `npm pack`
```

For each kon it runs the project's package manager (bun, pnpm, yarn or npm, by lockfile), reads
the installed `kon.json`, refuses one whose `sdk` this server does not support, installs the
kons it depends on, and declares it in `kitsuden.kons.json` (`"source": "npm:@kitsuden/kon-wiki"`).
Then it applies the kons' migrations with the server's runner (`migrate --kon <id>`), unless
`--no-migrate`. `--enable` switches the kon on the first time the server sees it; after that, the
panel decides. A kon already installed as a copy (`kitsuden kon add`) is refused: remove it first.

## `kitsuden migrate`

Runs the server's migration runner (`apps/api/scripts/migrate.ts`, or `kitsuden-server migrate`
from `@kitsuden/server`): the core chain, then the kons.

```bash
kitsuden migrate                 # apply what is pending
kitsuden migrate --status        # what is applied and what is pending
kitsuden migrate --dry-run
kitsuden migrate --kon kon-wiki  # one kon's migrations
kitsuden migrate --all-kons
kitsuden migrate --baseline      # mark everything applied (a database made before the runner)
```

## `kitsuden dev`

Starts the API for development. With no `DATABASE_URL` (in the environment or `.env`) it runs in
**lite mode**: an embedded PostgreSQL (PGlite) in `.kitsuden/data`, no Docker. In a project with
`@kitsuden/server` it migrates and then serves, restarting when your own files change
(`--no-watch` to turn that off); in a checkout it runs `pnpm dev` (`--api-only` or `--admin-only` for one
of them). `--port` and `--host` override `PORT` and `HOST`.

When the installed `@kitsuden/server` ships the admin panel, the panel is on the same address
as the API, and `kitsuden dev` opens it in your browser once the server answers (`GET /live`):
its first screen creates the first administrator. It opens once per run, not on each restart,
and only at a terminal with `CI` unset and with `HOST` naming this machine; `--no-open` turns it off.

Lite mode is one process at a time: while `kitsuden dev` holds `.kitsuden/data`, `migrate`,
`createadmin` and `install` stop with a message instead of writing changes the running server
would not see. It also has a single superuser, so the RLS policies are not enforced: for your
machine, not for real users.

## `kitsuden createadmin`

Creates an administrator from the shell, like Django's `createsuperuser`: it asks for the name,
email and password (typed twice, hidden). No setup token: whoever runs it already holds the
database. It runs the server's own script with Bun, in a checkout (`apps/api/scripts/create-admin.ts`)
or in a project that installed `@kitsuden/server`.

```bash
kitsuden createadmin
kitsuden createadmin --name "Ada" --email ada@example.com
KITSUDEN_ADMIN_PASSWORD=… kitsuden createadmin --no-input --name "Ada" --email ada@example.com
```

The password never comes from the command line (it would stay in the shell's history). An email
that already has an account is refused, not promoted: with open sign-up anyone can register an
address first. In the Docker stack, run the script inside the API container with the admin
connection: `docker compose exec kitsuden_api sh /app/docker/as-admin.sh bun run scripts/create-admin.ts`.

## `kitsuden doctor`

Checks what this machine and this checkout still need, one line each: Node, git,
Docker and its Compose v2 plugin, free disk, `.env`, whether the active
grimoire's kons are installed, and every part `GET /api/health` reports. It
exits with 1 if anything fails.

```bash
kitsuden doctor                       # from the root of a Kitsuden checkout
kitsuden doctor --api-url http://localhost:3010
kitsuden doctor --report              # a block to paste when asking for help
kitsuden doctor --json
```

It never prints a value from `.env`. It reads only the API URL (with any user
and password masked) and `KITSUDEN_ACTIVE_GRIMOIRE`.

## `kitsuden make <kind> <name>`

Run it inside the Kitsuden monorepo. It finds the repository root from the current folder. You can also give the root with `--root <dir>`.

### `make kon <name>`

The one command to start a kon. It works in three places:

```bash
kitsuden make kon recipes                  # in a Kitsuden project → packages/kons/kon-recipes/
kitsuden make kon recipes                  # in a kons repository  → kons/kon-recipes/
kitsuden make kon recipes --standalone     # anywhere: a new kons repository ./kitsuden-kon-recipes/
```

What it writes in the kon folder:

```
kon.json                     the one place for id, version, tables, mount path, maturity, category
package.json                 files[], typecheck script
tsconfig.json
index.ts                     defineKonSdk(...), reading version and tables from kon.json
recipes.schema.ts            Drizzle table (types only)
recipes.policy.ts            deny-by-default policy; actAsUser: actsAsUserIn("recipes")
recipes.routes.ts            CRUD as SDK operations: REST + OpenAPI 3.1 + MCP tools
migrations/0000_initial.sql  the table, and its row security in two lines (kitsuden_rls_team, kitsuden_rls_public_read)
README.md
```

plus `tests/unit/kon-recipes.test.ts`: the real routes on PGlite, as a non-superuser role, behind
the host's per-request row security, so the policy and the database rules run from the first test.

The generated kon is a list of items, each with a title, a body and a status (`draft` or
`published`). Anyone can read published items. Only the kon's team (admin, editor, or an agent
with the kon's scope) sees drafts and writes. The tables are created by the migration, never at
runtime.

With `--fields "<spec>"` the items get your own columns instead of the title and body, and they
reach every file that knows the columns: the Drizzle schema, `migrations/0000_initial.sql`, the
zod `Create` input (required or optional; update takes every field as optional) and the `Item`
output in the routes, `searchableFields` in `kon.json` (the string and text fields), a table of
fields in README.md and AGENTS.md, and the generated test, which creates an item with sample
values for every field, reads it back, updates one field and expects a 422 for a wrong value and
for a missing required one.

```bash
kitsuden make kon events --fields "title:string!,price:number,seats:integer,published:boolean,dueOn:date,startsAt:datetime!,meta:json,venueId:uuid"
```

The spec is a comma-separated list of `name:type`, with `!` after the type for a required field
(`NOT NULL`; without it the column is nullable and the field optional). Names are camelCase
(TypeScript, zod, API); the SQL column is their snake_case (`dueOn` → `due_on`).

| Type       | SQL              | zod input                          | Notes                                                     |
| ---------- | ---------------- | ---------------------------------- | --------------------------------------------------------- |
| `string`   | `varchar(200)`   | `z.string().trim().max(200)`       | `!` adds `.min(1)`                                        |
| `text`     | `text`           | `z.string().max(100_000)`          | `!` adds `.min(1)`                                        |
| `integer`  | `integer`        | `z.int32()`                        | whole numbers, 32-bit                                     |
| `number`   | `numeric(19, 4)` | `z.number().gt(-1e15).lt(1e15)`    | exact decimal (Drizzle `mode: "number"`); 4 decimals kept |
| `boolean`  | `boolean`        | `z.boolean()`                      |                                                           |
| `date`     | `date`           | `z.iso.date()`                     | `"YYYY-MM-DD"`                                            |
| `datetime` | `timestamptz`    | `z.iso.datetime({ offset: true })` | stored as a Date, returned as ISO 8601                    |
| `json`     | `jsonb`          | object or array                    | typed `JsonValue` in the schema                           |
| `uuid`     | `uuid`           | `z.guid()`                         |                                                           |

`id`, `status` (`draft`/`published`, which drives the public read and row security), `createdAt`
and `updatedAt` are always generated, so they are reserved. Before writing anything, the command
also refuses SQL reserved words (`order`, `user`…), names that are not camelCase, unknown types,
empty entries and two fields with the same column. Without `--fields` the output is unchanged.

Options: `--icon <Name>` takes a lucide icon that must be in the admin's icon map (default
`Package`). `--title <text>` and `--description <text>` set the kon's name and description.
`--standalone [dir]` picks the new repository's folder. `--force` overwrites the generated files
of an existing kon. The command refuses names that are not lowercase-and-dashes, kons that already
exist, mount paths or table names that another kon uses, and icons that the admin cannot show.

The command prints the next steps for where it ran (in a project: `pnpm install`, the test,
`pnpm db:migrate`; in a kons repository: `pnpm link-core`, `pnpm install`, the test,
`pnpm kon:sync` after adding files).

### `make policy <Name> --kon <kon>`

This and the other generators below (`make model`, `make request`, `make job`, `make test`) work in a Kitsuden project and in a kons repository alike (there, `--kon` is required, since a kons repository has no app). In a kons repository they also run `kon:sync`, so a new file is added to the kon's `files[]`.

```bash
kitsuden make policy Draft --kon recipes
```

Policies live in the kon that owns the resource. The command adds `definePolicy("recipes-draft", …)` inside `registerRecipesPolicy()` in `recipes.policy.ts`. If the kon has no policy file yet, it creates `<kon>.policy.ts` with a `register<Kon>Policy()` function and tells you how to import it from the routes and how to add it to `files[]`. Without `--kon` the command stops with an error, because the API has no policies folder that anything loads.

### `make request`, `make job`, `make test`

| Command                              | Writes                                                                                        |
| ------------------------------------ | --------------------------------------------------------------------------------------------- |
| `make request CreatePost --kon blog` | `packages/kons/kon-blog/create-post.request.ts` (zod schema and `validateRequest` middleware) |
| `make job SendEmail --kon blog`      | `packages/kons/kon-blog/send-email.job.ts`                                                    |
| `make test search --kon blog`        | `tests/unit/kon-blog-search.test.ts` (vitest)                                                 |
| `make request CreatePost`            | `apps/api/src/requests/create-post.request.ts`                                                |
| `make job SendEmail`                 | `apps/api/src/jobs/send-email.job.ts`                                                         |
| `make test payment`                  | `apps/api/src/tests-unit/payment.test.ts` (bun:test)                                          |

These files are not imported by anything until you import them. When `index.ts` imports a new kon file, add that file to the kon's `files[]`.

## Tests

```bash
pnpm --filter @kitsuden/cli build
pnpm --filter @kitsuden/cli test
```

- `tests/new.test.mjs` runs `kitsuden new` in a temporary folder with an API URL where nothing listens. It checks what was copied, the package name and `.env`. Then it runs `pnpm install` and `pnpm build` on the new project, so it needs network access. Set `KITSUDEN_CLI_SKIP_INSTALL=1` to skip that last step.
- `tests/kon.test.mjs` runs `kon add|list|remove` with the built CLI on a fake project and a fake kons repository in a temporary folder: copy without `node_modules`, kon dependencies (manifest and peers), the migration runner called with `--kon <id>`, SDK refusal, local-change protection, `--link`, `--enable`, and `remove` refusing a kon another one depends on.
- `tests/kon-eval.test.mjs` covers the case format, how a case is run and graded, and the environment given to the disposable instance. It starts no server.
- `tests/make-kon.test.mjs` generates a standalone kons repository in a temporary folder with `make kon` (one kon without options, one with `--fields` covering every type) and the other generators, links it to this checkout (`link-core`, `pnpm install --offline`), and runs there the generated route tests, `tsc --noEmit` on each kon and `kon-sync --check`. It also checks the `--fields` errors (nothing is written) and plans a kon inside a project. The real repository is not modified. It is not in `pnpm test`: run it with `node --test tests/make-kon.test.mjs` or `pnpm test:all`.
- `tests/init-templates.test.mjs` runs `init --template` for each template, `init` with the removed template names, and `new --grimoire commerce` in a temporary folder, without a database: the files each one writes and the names it refuses.
- `tests/templates.e2e.test.mjs` runs every template end to end: `init`, then `setup` on a database of its own on the test Postgres, the API reads in `template.json`, `pnpm build` of the site, its pages with the sample text, and `doctor` with no failure. It drops each database and role at the end; `KITSUDEN_E2E_TEMPLATES=commerce,worlds` runs only those. It is skipped unless `KITSUDEN_E2E_ADMIN_URL` gives the test server's superuser URL (port 5434; it refuses 5432 and any name without `test` or with `prod`); `KITSUDEN_KONS_SOURCE` says where the kons are.

## License

MIT
