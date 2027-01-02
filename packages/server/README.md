# @kitsuden/server

The Kitsuden API server and its admin panel, run from `node_modules` on
[Bun](https://bun.sh). No clone of the repository, no Docker.

```bash
mkdir my-backend && cd my-backend
bun add @kitsuden/server@beta
echo "BETTER_AUTH_SECRET=$(openssl rand -base64 48)" > .env
bunx kitsuden-server --lite --migrate
```

`--lite` runs on embedded PostgreSQL (PGlite) in `.kitsuden/data`. For a real
Postgres, set `DATABASE_URL` in `.env` and leave `--lite` out.

Then open the address it prints (`▶ panel on http://localhost:<PORT>/`): while no
administrator exists, the panel's first screen creates one. `npm create kitsuden` does all of
this, and opens the browser, in one command.

## Commands

| Command                                  | What it does                                                 |
| ---------------------------------------- | ------------------------------------------------------------ |
| `kitsuden-server [start]`                | serves the API and the panel (`PORT`, `HOST`)                |
| `kitsuden-server start --migrate`        | applies the pending migrations first                         |
| `kitsuden-server start --no-panel`       | serves the API only                                          |
| `kitsuden-server createadmin`            | an administrator from the shell, without the panel           |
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

## The admin panel

The package ships the panel's build in `dist/panel`, and `start` serves it on the same
address as the API, so there is one origin: no CORS to configure, and the session cookie works
as it does behind the Docker install's nginx.

| Path                                             | Who answers                                                                                     |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `/api/…`, `/llms.txt`, `/media/…`                | the API, always                                                                                 |
| `/.well-known/…`                                 | the API (OAuth metadata for MCP clients)                                                        |
| `/live`, `/ready`, `/health`, `/metrics`, `/slo` | the API (probes and scraping)                                                                   |
| a file of the panel (`/`, `/_app/…`)             | the panel, from disk                                                                            |
| anything else                                    | the API; if it says 404 to a browser navigation (`Accept: text/html`), the panel's `index.html` |

Only `GET` and `HEAD` can reach the panel; every other method and every WebSocket upgrade goes
to the API untouched. An unknown `/api/…` route still gets the API's JSON 404. Panel responses
carry the same `Content-Security-Policy` and security headers as the Docker install's proxies.

`ADMIN_URL` defaults to the server's own address (`http://localhost:<PORT>`), which is what
the first-run link in the log (`…/#setup-token=…`) and the trusted origins use. Set it in
`.env` when the panel is reached through another address (a proxy, a domain).

`/health` is the API's health check here, so reloading the panel's own Health page shows that
JSON; reach the page from the panel's menu instead.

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
