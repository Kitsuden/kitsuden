#!/usr/bin/env bun
/**
 * kitsuden-server — the Kitsuden API from node_modules, on Bun.
 *
 *   kitsuden-server [start] [--migrate] [--lite] [--no-panel]
 *                                                  serve the API and the admin panel
 *                                                  (optionally migrate first)
 *   kitsuden-server migrate [flags of migrate.ts]  apply the SQL migrations (--status, --dry-run…)
 *   kitsuden-server createadmin [--name N --email E] [--no-input]   an administrator, like
 *                                                  Django's createsuperuser (kitsuden createadmin)
 *   kitsuden-server --version | --help
 *
 * TWO ROOTS
 *
 *   · the PROJECT: the folder you run this in (or KITSUDEN_ROOT). `.env`,
 *     `kitsuden.kons.json`, `kons/`, `packages/kons/`, `node_modules/` with published
 *     kons, `.kitsuden/data` (lite mode) and `uploads/` live there.
 *   · the SERVER: `dist/` of this package, the repository's tree as it runs in
 *     development (scripts/stage.mjs). The core modules and the migrations are
 *     found there, relative to the code that reads them.
 *
 * The process keeps the project as its working directory: Bun has already read
 * `.env` from it, and lite mode, uploads and logs are relative to it.
 *
 * THE PANEL
 *
 *   When the package ships the admin panel's build (`dist/panel`, copied by scripts/stage.mjs),
 *   `start` serves it on the same address as the API: `/` is the panel, `/api/…` the API
 *   (bin/panel.mjs has the rules). A package staged without a panel, or `--no-panel`, serves
 *   the API only, as before.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SERVER = join(PKG, "dist");
const { version } = JSON.parse(readFileSync(join(PKG, "package.json"), "utf8"));

const HELP = `kitsuden-server ${version} — the Kitsuden API, on Bun

Usage:
  kitsuden-server [start] [--migrate] [--lite] [--no-panel]
  kitsuden-server migrate [--status | --dry-run | --baseline | --kon <id> …]
  kitsuden-server createadmin [--name <name>] [--email <email>] [--no-input]

  --migrate   apply the pending migrations before serving
  --lite      embedded PostgreSQL (PGlite) in .kitsuden/data: no Docker, no database
              to install (DATABASE_URL=lite, KITSUDEN_LITE=true)
  --no-panel  serve the API only, without the admin panel on /

The admin panel is served on the same address as the API: open it in a browser to
create the first administrator. ADMIN_URL defaults to that address.

The project is the current folder, or KITSUDEN_ROOT. Its .env is read by Bun.
PORT (default 3000) and HOST set where it listens.`;

if (!globalThis.Bun) {
  console.error(
    "kitsuden-server runs on Bun (https://bun.sh): `bunx kitsuden-server`, or `bun run kitsuden-server`."
  );
  process.exit(1);
}

const argv = process.argv.slice(2);
const command = argv[0] && !argv[0].startsWith("-") ? argv[0] : "start";
const given = command === argv[0] ? argv.slice(1) : argv;
const lite = given.includes("--lite");
const noPanel = given.includes("--no-panel");
const rest = given.filter((a) => a !== "--lite" && a !== "--no-panel");

if (argv.includes("--version") || argv.includes("-v")) {
  console.log(version);
  process.exit(0);
}
if (argv.includes("--help") || argv.includes("-h") || command === "help") {
  console.log(HELP);
  process.exit(0);
}
if (!existsSync(join(SERVER, "apps", "api", "src", "index.ts"))) {
  console.error(`kitsuden-server: ${SERVER} is incomplete (the package was not built).`);
  process.exit(1);
}

process.env.KITSUDEN_ROOT = resolve(process.env.KITSUDEN_ROOT || process.cwd());
if (lite) {
  // Forced, not defaulted: `--lite` must never reach a DATABASE_URL left in `.env`.
  process.env.DATABASE_URL = "lite";
  process.env.KITSUDEN_LITE = "true";
}

/**
 * `@kitsuden/engine` is not published: it ships inside `dist/packages/engine`. The API's
 * own deep imports resolve through `dist/tsconfig.json`; these virtual modules cover the
 * rest, including kons outside `dist/` that still import the engine instead of
 * `@kitsuden/kon-sdk`. They re-export the files, so there is one engine module.
 */
function shareEngineModules() {
  const engine = join(SERVER, "packages", "engine");
  const reexport = (file) => () => ({
    contents: `export * from ${JSON.stringify(pathToFileURL(join(engine, file)).href)};`,
    loader: "ts",
  });
  Bun.plugin({
    name: "kitsuden-server-engine",
    setup(build) {
      build.module("@kitsuden/engine", reexport("index.ts"));
      build.module("@kitsuden/engine/zod", reexport("zod.ts"));
      build.module("@kitsuden/engine/framework", reexport("framework.ts"));
      build.module("@kitsuden/engine/kon-sdk-host", reexport("kon-sdk-host.ts"));
    },
  });
}

function runMigrations(flags) {
  const r = Bun.spawnSync([process.execPath, fileURLToPath(import.meta.url), "migrate", ...flags], {
    stdio: ["inherit", "inherit", "inherit"],
    env: process.env,
    cwd: process.cwd(),
  });
  return r.exitCode ?? 1;
}

/**
 * The address a browser on this machine opens: HOST and PORT as the API reads them
 * (apps/api/src/index.ts, lib/listen-host.ts). A wildcard address is not one a browser can
 * open, and the default (127.0.0.1) is written `localhost`, the name the scaffolded `.env`
 * and the CLI use: for a browser `localhost` and `127.0.0.1` are two origins.
 */
function ownOrigin() {
  const port = Number(process.env.PORT) || 3001;
  const host = (process.env.HOST ?? "").trim();
  const shown =
    !host || host === "0.0.0.0" || host === "::" || host === "127.0.0.1" ? "localhost" : host;
  return `http://${shown.includes(":") ? `[${shown}]` : shown}:${port}`;
}

/** The panel's build inside this package, or null (not staged with one, or `--no-panel`). */
function panelDir() {
  const dir = join(SERVER, "panel");
  return !noPanel && existsSync(join(dir, "index.html")) ? dir : null;
}

shareEngineModules();

if (command === "migrate" || command === "createadmin") {
  // Both scripts read their flags from process.argv and exit when done.
  const script = command === "migrate" ? "migrate.ts" : "create-admin.ts";
  process.argv = [process.argv[0], join(SERVER, "apps", "api", "scripts", script), ...rest];
  await import(pathToFileURL(process.argv[1]).href);
} else if (command === "start") {
  if (rest.includes("--migrate")) {
    const code = runMigrations([]);
    if (code !== 0) {
      console.error(`kitsuden-server: the migrations failed (exit ${code}); not starting.`);
      process.exit(code);
    }
  }
  const panel = panelDir();
  // BEFORE the API is imported: it reads ADMIN_URL once, to trust the panel's origin
  // (lib/auth.ts) and to print the first-run link `ADMIN_URL/#setup-token=…`
  // (lib/first-run.ts). With the panel served here, the panel's address is this server's.
  // A value from `.env` or the environment always wins.
  if (panel && !(process.env.ADMIN_URL ?? "").trim()) process.env.ADMIN_URL = ownOrigin();

  const api = await import(pathToFileURL(join(SERVER, "apps", "api", "src", "index.ts")).href);
  let app = api.default;
  if (panel) {
    const { createPanelHandler } = await import("./panel.mjs");
    // Local media is served under STORAGE_LOCAL_URL (lib/store.ts); `/media` is already the
    // API's, another prefix is added here so a missing file answers 404, not the panel.
    const media = (process.env.STORAGE_LOCAL_URL ?? "").trim().replace(/\/+$/, "");
    app = {
      ...api.default,
      fetch: createPanelHandler({
        dir: panel,
        apiFetch: api.default.fetch,
        reserved: media.startsWith("/") ? [media] : [],
      }),
    };
  }
  // Bun serves the default export ({ port, hostname, fetch, websocket }) only of the
  // ENTRY module; imported from here, it has to be served by hand.
  const server = Bun.serve(app);
  console.log(`  ▶ kitsuden-server listening on http://${server.hostname}:${server.port}`);
  if (panel) console.log(`  ▶ panel on ${ownOrigin()}/`);
} else {
  console.error(`kitsuden-server: unknown command "${command}"\n\n${HELP}`);
  process.exit(2);
}
