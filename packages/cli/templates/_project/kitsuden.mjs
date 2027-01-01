#!/usr/bin/env node
/**
 * This project's runner, written by `kitsuden init --template <grimoire>`.
 * No dependencies: Node 22, and Bun for the API (the API runs from a Kitsuden checkout).
 *
 *   node scripts/kitsuden.mjs setup    the grimoire's kons, the migrations, the sample content
 *   node scripts/kitsuden.mjs api      the API, from the checkout, with THIS folder's .env
 *   node scripts/kitsuden.mjs site     the website in site/ (pnpm install the first time)
 *   node scripts/kitsuden.mjs doctor   kitsuden doctor for this project
 *
 * Where the checkout and the kons are: kitsuden.project.json. Nothing here writes into
 * the checkout: the kons are loaded from their own folder through KITSUDEN_KONS, and
 * the API reads only this folder's .env (`bun --env-file`), never the checkout's.
 */

import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENV_FILE = path.join(ROOT, ".env");
const IS_WINDOWS = process.platform === "win32";

function die(message) {
  console.error(`✖ ${message}`);
  process.exit(1);
}

function readProject() {
  const file = path.join(ROOT, "kitsuden.project.json");
  if (!existsSync(file))
    die("kitsuden.project.json is missing: run this from a kitsuden init project.");
  const project = JSON.parse(readFileSync(file, "utf8"));
  if (
    !project.kitsuden ||
    !existsSync(path.join(project.kitsuden, "apps", "api", "src", "index.ts"))
  ) {
    die(
      `No Kitsuden checkout at "${project.kitsuden}". Set "kitsuden" in kitsuden.project.json ` +
        "to the folder where you cloned https://github.com/Kitsuden/kitsuden."
    );
  }
  return project;
}

/** `KEY=value` lines; comments and blank lines skipped. Values are never printed. */
function readEnv() {
  const out = {};
  if (!existsSync(ENV_FILE)) die(".env is missing.");
  for (const raw of readFileSync(ENV_FILE, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(raw);
    if (m && !raw.trim().startsWith("#")) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

function setEnv(key, value) {
  const text = readFileSync(ENV_FILE, "utf8");
  const line = new RegExp(`^${key}=.*$`, "m");
  const next = line.test(text)
    ? text.replace(line, () => `${key}=${value}`)
    : `${text.replace(/\n?$/, "\n")}${key}=${value}\n`;
  writeFileSync(ENV_FILE, next, { mode: 0o600 });
}

function run(command, args, options = {}) {
  const r = spawnSync(command, args, {
    stdio: "inherit",
    shell: IS_WINDOWS && command === "pnpm",
    ...options,
  });
  if (r.error) die(`${command} could not start: ${r.error.message}`);
  if (r.status !== 0) die(`${command} ${args[0] ?? ""} failed (exit ${r.status}).`);
}

/**
 * The environment of the API and its scripts: this folder's .env over the shell's.
 * Local uploads go to this folder's uploads/, not to the checkout's apps/api/data.
 */
function apiEnv(extra = {}) {
  const env = readEnv();
  return {
    ...process.env,
    STORAGE_LOCAL_PATH: path.join(ROOT, "uploads"),
    ...env,
    ...extra,
  };
}

/** Bun inside the checkout's apps/api, reading ONLY this folder's .env. */
function bunInApi(project, args, extra = {}) {
  return {
    command: "bun",
    args: [`--env-file=${ENV_FILE}`, ...args],
    options: { cwd: path.join(project.kitsuden, "apps", "api"), env: apiEnv(extra) },
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// setup
// ═══════════════════════════════════════════════════════════════════════════

const GIT_URL = /^(https:\/\/|git@)[A-Za-z0-9._\/:@-]+$/;

/** The folder with `kons/<id>`: a local checkout of kitsuden-kons, or a clone of it here. */
function konsRepository(project) {
  const from = project.konsFrom;
  if (from && existsSync(path.join(from, "kons"))) return path.resolve(from);
  if (!from || !GIT_URL.test(from))
    die(`konsFrom in kitsuden.project.json is neither a folder nor a git URL.`);

  const dest = path.join(ROOT, ".kitsuden", "kons");
  if (!existsSync(path.join(dest, "kons"))) {
    console.log(`→ git clone ${from}`);
    const args = ["clone", "--depth", "1"];
    if (project.konsRef) args.push("--branch", project.konsRef);
    run("git", [...args, from, dest]);
  }
  return dest;
}

function setup() {
  const project = readProject();
  const env = readEnv();
  if (!env.DATABASE_ADMIN_URL)
    die("DATABASE_ADMIN_URL is missing from .env: the migrations need it.");

  // 1. The grimoire's kons, from their own folder.
  const repo = konsRepository(project);
  if (!existsSync(path.join(repo, "node_modules"))) {
    console.log(`→ pnpm install in ${repo}`);
    run("pnpm", ["install", "--frozen-lockfile"], { cwd: repo });
  }
  const entries = project.kons.map((id) => {
    const dir = path.join(repo, "kons", id);
    if (!existsSync(path.join(dir, "kon.json"))) die(`${id} is not in ${repo}/kons.`);
    const posix = dir.split(path.sep).join("/");
    if (/[\s,]/.test(posix))
      die(`KITSUDEN_KONS cannot hold a path with spaces or commas: ${posix}`);
    return `${id.replace(/^kon-/, "")}=${posix}`;
  });
  setEnv("KITSUDEN_KONS", entries.join(","));
  console.log(`✔ kons: ${project.kons.join(", ")}`);

  // A kon may ship pages for a website in its `site/` folder. They are laid over site/ once:
  // a file the project already has is kept, so running setup again never undoes an edit.
  const siteDir = path.join(ROOT, "site");
  const withSite = project.kons.filter((id) => existsSync(path.join(repo, "kons", id, "site")));
  if (existsSync(siteDir) && withSite.length > 0) {
    for (const id of withSite) {
      cpSync(path.join(repo, "kons", id, "site"), siteDir, {
        recursive: true,
        force: false,
        errorOnExist: false,
      });
    }
    console.log(`✔ site pages from: ${withSite.join(", ")}`);
  }

  // 2. Core and kon migrations, with the migration role.
  const migrate = bunInApi(
    project,
    ["run", "scripts/migrate.ts", ...project.kons.flatMap((id) => ["--kon", id])],
    { DATABASE_URL: env.DATABASE_ADMIN_URL }
  );
  run(migrate.command, migrate.args, migrate.options);
  console.log("✔ migrations");

  // 3. Sample content (Bun's own Postgres client: nothing to install).
  const seed = path.join(ROOT, "seed.sql");
  if (existsSync(seed)) {
    const code =
      "const sql = new Bun.SQL(process.env.KITSUDEN_SEED_URL);" +
      "await sql.unsafe(await Bun.file(process.env.KITSUDEN_SEED_FILE).text());" +
      "await sql.close();";
    const r = bunInApi(project, ["-e", code], {
      KITSUDEN_SEED_URL: env.DATABASE_ADMIN_URL,
      KITSUDEN_SEED_FILE: seed,
    });
    run(r.command, r.args, r.options);
    console.log("✔ sample content");
  }
  console.log(
    "\nNext: node scripts/kitsuden.mjs api   (and in another terminal: node scripts/kitsuden.mjs site)"
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// api · site · doctor
// ═══════════════════════════════════════════════════════════════════════════

function forward(command, args, options) {
  const child = spawn(command, args, {
    stdio: "inherit",
    shell: IS_WINDOWS && command === "pnpm",
    ...options,
  });
  child.on("exit", (code) => process.exit(code ?? 1));
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
}

function api() {
  const project = readProject();
  if (!readEnv().KITSUDEN_KONS) die("Run `node scripts/kitsuden.mjs setup` first.");
  const r = bunInApi(project, ["run", "src/index.ts"]);
  forward(r.command, r.args, r.options);
}

function site() {
  const dir = path.join(ROOT, "site");
  if (!existsSync(path.join(dir, "node_modules"))) run("pnpm", ["install"], { cwd: dir });
  forward("pnpm", ["dev"], { cwd: dir });
}

function doctor() {
  const project = readProject();
  const cli = path.join(project.kitsuden, "packages", "cli", "dist", "index.js");
  if (!existsSync(cli))
    die(`Build the CLI first: pnpm --filter @kitsuden/cli build (in ${project.kitsuden}).`);
  forward(process.execPath, [cli, "doctor", ...process.argv.slice(3)], { cwd: ROOT });
}

const commands = { setup, api, site, doctor };
const name = process.argv[2];
if (!commands[name]) {
  console.log("Usage: node scripts/kitsuden.mjs <setup|api|site|doctor>");
  process.exit(name ? 1 : 0);
}
commands[name]();
