# Publishing a kon

A kon is published as a folder in a **kons repository** — the official one is
[kitsuden-kons](https://github.com/Kitsuden/kitsuden-kons) — and
installed with `kitsuden kon add <name> --from <repo>`. Writing the kon itself
(the operation SDK, policies, migrations) is in [README.md](README.md).

## Layout

```
my-kons/
  kons/
    kon-recipes/
      kon.json          id, name, version, sdk, maturity, mount.path, tables, dependencies
      package.json      @scope/kon-recipes; peers: hono, drizzle-orm, zod
      tsconfig.json     "extends": "../../tsconfig.kons.json"
      index.ts          export const kon = defineKonSdk({ … })
      migrations/       0001_*.sql — the ONLY place tables are created
  tsconfig.kons.json
  package.json          the workspace root (links the core, see below)
```

## The manifest (`kon.json`)

Required for a kon to be installable, and checked by the guards of
kitsuden-kons (`tests/guards/`):

| Field                     | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                      | `kon-<name>`. The key of the kon everywhere: config, `modules` table, folder.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `version`                 | Shown by `kitsuden kon list`, recorded at install.                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `sdk`                     | The kon SDK version it is written for. Kitsuden compares it with `GET /api/version` → `sdk.kons` **before** importing the kon and refuses newer ones, at install and at startup.                                                                                                                                                                                                                                                                                                                            |
| `maturity`                | Maturity: `stable`, `beta` or `experimental`. What the panel and the README tell users. Be honest; it is about real use, not features.                                                                                                                                                                                                                                                                                                                                                                      |
| `mount.path`              | Where it is mounted (`/api/recipes`). It must equal the `mountPath` in the code: an installed but inactive kon is reserved at that path so it can be switched on without a restart.                                                                                                                                                                                                                                                                                                                         |
| `mount.formerPaths`       | Optional. Paths a renamed kon was mounted at before (`["/api/chat"]` for kon-assistant). Served with the same middleware, plus `Deprecation: true` and a `Link` to `mount.path`.                                                                                                                                                                                                                                                                                                                            |
| `http.gates`              | Optional. Role gates on the kon's own routes, checked before the kon runs. Each rule: `path` relative to the mount (`/` is the whole kon), optional `methods`, `pattern` (a regular expression starting with `^`, tested on the path relative to the mount), `role` (`admin` by default, `staff`, `session`), `agentScope` (only `content:edit`) and `withoutKonScope`. The first rule that matches wins. In kon.json, not in code, so a kon switched on without a restart is gated from its first request. |
| `http.ownBodyLimit`       | Optional. Paths, relative to the mount, where the kon applies its own body limit instead of the API's 10 MB (`["/media"]`).                                                                                                                                                                                                                                                                                                                                                                                 |
| `tables`                  | Every table it owns; each must be created by one of its migrations.                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `dependencies.kons`       | Other kons it needs (`kitsuden kon add` installs them too; the Docker build refuses to continue without them). Optional integrations go in `dependencies.optionalKons` and are imported at runtime, never statically.                                                                                                                                                                                                                                                                                       |
| `dependencies.references` | Columns of its own tables that point at another kon's rows without a foreign key: `[{ "column": "blog_posts.cover_image_id", "kon": "kon-media" }]`. Turning that kon off from the panel warns while those columns hold values. Only the kon's own tables count.                                                                                                                                                                                                                                            |

### Renaming a kon

A kon's id is contract: its scopes (`kon:<short>:<op>`, `<short>:*`), MCP tool names (`<short>__<op>`), queue
namespace, row security (`kitsuden_agent_can_in_kon('<short>', …)`) and migration history all derive from it.
Renaming one (kon-chat became kon-assistant in 2.0.0) takes:

- in the kon: the new `id`, folder and `mount.path`; the old path in `mount.formerPaths`, so pages and apps
  that call it keep working, with `Deprecation` and `Link` headers, until the next major; a
  `migrations/history.json` whose `renamed` maps each applied migration to its old key
  (`"0000_initial.sql": "kon-chat/0000_initial.sql"`), so it does not run again; a migration that creates
  its row security policies again with the new short id; a legacy queue name drained for one version;
- in the kon, too: the old id in `formerIds` of its kon.json (`"formerIds": ["kon-chat"]`), so a
  `kitsuden.kons.json` that still names it loads the new one (the core searches the old id's folders
  for a kon.json that names it; until 2026-12-21 the core held the list itself);
- in the core: a migration that renames what the core
  stores under the old id: `installed_kons`, `modules`, `kitsuden_migrations`, agents' scopes and tools,
  OAuth grants, toolsets, approval settings, queued jobs (see
  `apps/api/src/db/migrations/0101_kon_chat_renamed_to_assistant.sql`). Secrets a kon sealed are bound to
  its id (`kon:<id>`) and must be sealed again; kon-chat had none. A pending proposal keeps the path and
  operation key it was made with, because both are part of its hash.

## Dependencies (`package.json`)

- `hono`, `drizzle-orm` → **peerDependencies**: the kon must use the API's
  copies (a second copy of the engine turns its 404s into 500s; a second
  drizzle has its own classes).
- `zod` → **not declared**: import it from the engine,
  `import { z } from "@kitsuden/engine/zod"` (one Zod version for the whole
  monorepo; `eslint` rejects `from "zod"` inside `packages/kons`).
- a heavy library only some installs need (an LLM SDK, a PDF or OCR engine) →
  **optional** peer (`peerDependenciesMeta: { "x": { "optional": true } }`),
  imported with `await import("x")` where it is used, so a kon without it still
  loads. The core does the same with its LLM SDKs, PGlite, `nodemailer` and
  `pdf-lib`.
- `@kitsuden/shared`, `@kitsuden/engine` → **not declared**: the host provides
  them. Compatibility is the `sdk` field.
- another kon → peer `"@kitsuden/kon-x": "workspace:*"` plus
  `dependencies.kons` in `kon.json`. Never `import "../kon-x/…"`: with the other
  kon not installed, yours does not compile.
- anything else the kon alone uses → normal `dependencies`.

## Loading: only active kons are imported

The API imports a kon's code only if it is **enabled** (the `modules` table,
set from the panel, seeded from `kitsuden.kons.json`). An installed but
disabled kon is not imported at startup: its mount path is reserved and the
kon is imported the first time it is enabled and called
(`apps/api/src/lib/deferred-kons.ts`). So an installed kon costs nothing until
someone turns it on.

## Building and testing against Kitsuden

Kons are type-checked and tested against a checkout of Kitsuden linked at
`./.kitsuden` (fixed name, so the lockfile is the same everywhere):

```bash
KITSUDEN_DIR=../kitsuden node scripts/link-core.mjs
pnpm install && pnpm build && pnpm test
```

The root `package.json` of the kons repository links `@kitsuden/shared`,
`@kitsuden/engine`, `hono`, `drizzle-orm`, `zod` and the test toolchain from
`.kitsuden` (`link:` dependencies). The CI of
kitsuden-kons checks out Kitsuden into `.kitsuden`, installs it, and then runs
the kon type-checks, the tests, the guards and **every kon's migrations on a
real Postgres with Kitsuden's own runner**. Copy that workflow
(`.github/workflows/ci.yml`) for your own kons repository.

`@kitsuden/shared` is on npm (beta); `@kitsuden/engine` is not published yet. When it
is, the links become version ranges; the kons themselves do not change.

## Releasing

There is no public registry for kons yet (see [registry.md](registry.md) for the
signed-registry mechanism you can host yourself): a release is a git tag of the
kons repository. Users pin it with

```bash
kitsuden kon add recipes --from https://github.com/acme/kons.git --ref v1.2.0
```

Raise `version` in `package.json`/`kon.json` for every release, and raise `sdk`
only when the kon starts using something a previous core does not offer.
