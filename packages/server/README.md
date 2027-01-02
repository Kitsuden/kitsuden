# @kitsuden/server

The Kitsuden API server, run from `node_modules` on [Bun](https://bun.sh). No clone
of the repository, no Docker.

```bash
mkdir my-backend && cd my-backend
bun add @kitsuden/server@beta
echo "BETTER_AUTH_SECRET=$(openssl rand -base64 48)" > .env
bunx kitsuden-server --lite --migrate
```

`--lite` runs on embedded PostgreSQL (PGlite) in `.kitsuden/data`. For a real
Postgres, set `DATABASE_URL` in `.env` and leave `--lite` out.

## Commands

| Command                                  | What it does                                                 |
| ---------------------------------------- | ------------------------------------------------------------ |
| `kitsuden-server [start]`                | serves the API (`PORT`, default 3000; `HOST`)                |
| `kitsuden-server start --migrate`        | applies the pending migrations first                         |
| `kitsuden-server migrate [--status ...]` | the migration runner (`--status`, `--dry-run`, `--kon <id>`) |
| `kitsuden-server --version`              | the version                                                  |

## The project and the server

The **project** is the folder you run the command in (or `KITSUDEN_ROOT`). It holds
what is yours: `.env` (Bun reads it), `kitsuden.kons.json`, your kons in `kons/<id>`
or `packages/kons/<id>`, kons installed from npm in `node_modules`, and lite mode's
`.kitsuden/data`.

The **server** is this package. It ships the API as TypeScript sources, which Bun
runs as they are, together with the core modules (datasets, media, blocks) and the SQL
migrations. Grimoires are not part of it: they live in the kons repository, and the server
reads them from `KITSUDEN_GRIMOIRES_DIR` or from the project's `packages/grimoires`.

## Kons

A kon imports [`@kitsuden/kon-sdk`](https://www.npmjs.com/package/@kitsuden/kon-sdk),
never the server's internals. The server registers its engine as the SDK's host before
it loads any kon, so the kon gets the server's own classes and functions.

Declare a kon in `kitsuden.kons.json` (a kon in `kons/<id>` needs no `path`):

```json
{ "kons": { "kon-wiki": { "path": "kons/kon-wiki", "enabled": true } } }
```

`enabled` is only the seed of the first start; after that the panel decides.

## Requirements

Bun 1.3 or newer. Node is not supported for this package: the server is published
as TypeScript.

## License

MIT
