# create-kitsuden

`npm create kitsuden`: a new [Kitsuden](https://github.com/Kitsuden/kitsuden)
project, with its secrets generated.

```bash
npm create kitsuden@beta my-app
```

In a terminal that is the whole start: it writes the project, runs `bun install` and
`bun run dev`, and the admin panel opens in your browser. Its first screen creates your
administrator. It needs [Bun](https://bun.sh); without it the project is written and the
steps are printed.

Next time: `cd my-app && bun run dev`.

Three modes:

- **app** (default): a folder that depends on `@kitsuden/server` and the `kitsuden` CLI.
  Bun runs the server from `node_modules`, with an embedded PostgreSQL in `.kitsuden/data`
  (no Docker, no database to install). The server serves the admin panel on the same address
  as the API: `http://localhost:3000/` is the panel, `/api/` the API, `/llms.txt` the guide
  for agents.
- **docker** (`--mode docker`): a `docker-compose.yml` and a `.env` for the published
  images (`ghcr.io/kitsuden/kitsuden/api` and `admin`, tag `0.9.5-beta` unless you
  pass `--image-tag`). Nothing is downloaded to scaffold: the templates travel
  inside this package. Then `docker compose up -d`.
- **local** (`--mode local`): a checkout of the source, to run with Bun and pnpm
  (needs `git`, or `--source <path>` to an existing checkout).

```
npm create kitsuden@beta [folder] -- [options]

  --mode <app|docker|local>   app (default), docker or local
  --no-start              app mode: only write the project; do not run `bun install`
                          and `bun run dev` afterwards
  --instance <name>       prefix of containers and volumes (docker)
  --registry <prefix>     image registry (default ghcr.io/kitsuden/kitsuden)
  --image-tag <tag>       image tag (default: this package's version)
  --source <url|path>     local mode: where to clone from
  --ref <branch|tag>      local mode: what to clone
  --api-port, --admin-port, --db-port, --valkey-port <n>
  --skip-checks           do not look for free ports or an install with the same name
  -y, --yes               ask nothing and start nothing (folder defaults to kitsuden-app)
  -h, --help
```

`--yes`, `--no-start` and a run with no terminal (a script, CI) only write the files, so the
command stays safe to automate. By hand, the app mode is then:

```bash
cd my-app
bun install
bun run dev        # migrates, serves, and opens the panel (`-- --no-open` leaves the browser alone)
```

Without a browser, `bun run migrate` applies the migrations and `bun run createadmin` creates
the administrator from the shell.

The `.env` it writes holds the generated secrets: keep it out of version control.

Requires Node.js 20+; Bun 1.3+ for the app and local modes, Docker for the docker mode. MIT.
