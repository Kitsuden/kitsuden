# The first five minutes

From an empty folder to a running Kitsuden with an administrator, a kon from npm and an agent
reading its guide. No Docker, no database to install, no clone: the server comes from npm and
runs on Bun, the way a Django project comes from `pip install` and `startproject`.

| Django                             | Kitsuden                            |
| ---------------------------------- | ----------------------------------- |
| `django-admin startproject mysite` | `npm create kitsuden@latest my-app` |
| `pip install django-allauth`       | `bunx kitsuden install wiki`        |
| `INSTALLED_APPS`                   | `kitsuden.kons.json`                |
| `python manage.py migrate`         | `bun run migrate` (`dev` does it)   |
| `python manage.py createsuperuser` | the panel, or `bun run createadmin` |
| `python manage.py runserver`       | `bun run dev`                       |
| SQLite by default                  | lite mode: an embedded PostgreSQL   |

You need [Bun](https://bun.sh) 1.3 or newer. `npm create` works with Node too; it warns you
if Bun is missing.

## The short way: one command

```bash
npm create kitsuden@latest my-app      # or: bun create kitsuden my-app
```

In a terminal, that is all of steps 1, 2, 3 and 5: it writes the project, runs `bun install`
and `bun run dev`, and when the server answers the admin panel opens in your browser. Its first
screen creates your administrator. Stop it with Ctrl+C; next time, `cd my-app && bun run dev`.

The steps below are the same thing by hand: what each one does, and how to do it where there
is no browser (a server, a script, CI). `npm create kitsuden@latest my-app -- --no-start`
writes the project and stops there; so do `--yes` and a run with no terminal.

## 1. The project (10 s)

```bash
npm create kitsuden@latest my-app -- --no-start
cd my-app
bun install
```

`my-app/` holds five files:

- `package.json`: depends on `@kitsuden/server` and the `kitsuden` CLI, pinned to one release.
- `.env`: `DATABASE_URL=lite`, the port, and two secrets generated for this project. Never commit it.
- `kitsuden.kons.json`: the kons installed here (none yet).
- `.gitignore`, `README.md`.

## 2. The tables (20 s the first time)

```bash
bun run migrate
```

`bun run dev` applies pending migrations every time it starts, so this step is only needed on
its own before `createadmin`, or on a server.

The data lives in `.kitsuden/data`: PostgreSQL 19 compiled to WebAssembly (PGlite 0.6.3), with
`pgvector`, `pg_trgm` and `unaccent`, so full-text and vector search work as they do on a
server. It is one process at a time: while `bun run dev` holds the folder, `migrate`,
`createadmin` and `install` say so and stop, instead of writing what the server would not see.

## 3. The administrator (10 s)

In the panel: `bun run dev` opens `http://localhost:3000/`, and while no administrator exists
its first screen is the form that creates one. Or from the shell:

```bash
bun run createadmin
```

It asks for a name, an email and a password (twice, hidden). It needs no setup token: whoever
can run it already holds the database. For a script, pass `--no-input --name … --email …` and
the password in `KITSUDEN_ADMIN_PASSWORD`; never on the command line.

## 4. A kon from npm (30 s)

```bash
bunx kitsuden install wiki --enable
```

It installs `@kitsuden/kon-wiki` (and any kon it needs) with your package manager, checks its
kon SDK against this server, declares it in `kitsuden.kons.json` and applies its migrations with
the server's own runner. `--enable` switches it on when the server starts.

## 5. Run it

```bash
bun run dev
```

`kitsuden dev` applies whatever is pending, then serves `http://localhost:3000`; an edit to one of
your own kons restarts it. The admin panel is on the same address (`/` is the panel, `/api/` the
API), and it is opened in your browser once the server answers, the first time only, not on
each restart. `bun run dev -- --no-open` leaves the browser alone; so does a run with no
terminal or with `CI` set.

```bash
curl http://localhost:3000/api/health
curl http://localhost:3000/llms.txt        # the guide an agent reads first
curl http://localhost:3000/api/wiki/wikis
```

A kon is plain TypeScript on npm. It imports `@kitsuden/kon-sdk`, whose errors, policies,
operations and RLS transactions are the running server's own: a kon's `AppError` is the
server's `AppError`. Kons by other publishers install the same way: `bunx kitsuden install
@acme/kon-shop`. Before publishing one, install it from its folder or from `npm pack`:
`bunx kitsuden install ./kon-shop-1.0.0.tgz`.

## 6. An agent (1 min)

Agents connect over MCP at `http://localhost:3000/api/mcp` with an agent key, and read
`/llms.txt` first. Create the agent and its key from the API with your administrator session,
or from the panel (below). Settings for Claude Code, Codex and Antigravity:
[docs/agents/coding-agents.md](agents/coding-agents.md).

## What next

- **PostgreSQL instead of lite.** Set `DATABASE_URL=postgres://user:password@host:5432/db` in
  `.env`, remove `KITSUDEN_LITE`, and run `bun run migrate`. Lite mode has one superuser
  account, so row-level security is not enforced there: it is for your machine, not for real
  users. On PostgreSQL, give the API an application role ([variables](install/variables.md)).
- **The admin panel.** `@kitsuden/server` ships it and serves it on the API's own address, so
  an app project has it at `http://localhost:3000/`. `kitsuden-server start --no-panel` serves
  the API only. The Docker install serves it from its own container
  (`npm create kitsuden@latest my-server -- --mode docker`), and a checkout runs it with
  `pnpm dev:admin`.
- **Production.** The Docker images, with Caddy, backups and TLS:
  [server install](install/server.md).
- **Your own model.** [Your first model in five minutes](first-model.md).

Tested 2026-12-09 on Windows 11 with Bun 1.4.5, from packed tarballs of this release (the
packages were not on npm yet): every command above, in that order.
