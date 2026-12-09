#!/usr/bin/env bun
/**
 * kitsuden-server — the Kitsuden API from node_modules, on Bun.
 *
 *   kitsuden-server [start] [--migrate] [--lite]   serve (optionally migrate first)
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
 *     development (scripts/stage.mjs). The core modules, migrations and grimoires are
 *     found there, relative to the code that reads them.
 *
 * The process keeps the project as its working directory: Bun has already read
 * `.env` from it, and lite mode, uploads and logs are relative to it.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SERVER = join(PKG, "dist");
const { version } = JSON.parse(readFileSync(join(PKG, "package.json"), "utf8"));

const HELP = `kitsuden-server ${version} — the Kitsuden API, on Bun

Usage:
  kitsuden-server [start] [--migrate] [--lite]
  kitsuden-server migrate [--status | --dry-run | --baseline | --kon <id> …]
  kitsuden-server createadmin [--name <name>] [--email <email>] [--no-input]

  --migrate   apply the pending migrations before serving
  --lite      embedded PostgreSQL (PGlite) in .kitsuden/data: no Docker, no database
              to install (DATABASE_URL=lite, KITSUDEN_LITE=true)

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
const rest = given.filter((a) => a !== "--lite");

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
  const api = await import(pathToFileURL(join(SERVER, "apps", "api", "src", "index.ts")).href);
  // Bun serves the default export ({ port, hostname, fetch, websocket }) only of the
  // ENTRY module; imported from here, it has to be served by hand.
  const server = Bun.serve(api.default);
  console.log(`  ▶ kitsuden-server listening on http://${server.hostname}:${server.port}`);
} else {
  console.error(`kitsuden-server: unknown command "${command}"\n\n${HELP}`);
  process.exit(2);
}
