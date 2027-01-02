/**
 * Every grimoire template, end to end: the project `kitsuden init --template <id>`
 * writes ends in a site a person can open, showing the grimoire's sample content.
 *
 *   init → setup (kons, migrations, sample content) → API → the API reads in
 *   template.json `api` → site build → `page` and `checks` show their sample text →
 *   kitsuden doctor without a failure.
 *
 * The templates, like the grimoires and the kons, are in the kons repository:
 * KITSUDEN_KONS_SOURCE, a folder (default: ../kitsuden-kons next to this checkout).
 *
 * Needs the test Postgres (pnpm test:db:up, port 5434), Bun, pnpm and a built CLI:
 *
 *   pnpm --filter @kitsuden/cli build
 *   KITSUDEN_E2E_ADMIN_URL=postgres://<superuser>:<password>@127.0.0.1:5434/kitsuden_test \
 *   KITSUDEN_KONS_SOURCE=../kitsuden-kons \
 *   node --test packages/cli/tests/templates.e2e.test.mjs
 *
 * KITSUDEN_E2E_TEMPLATES=commerce,worlds runs only those (default: every template).
 * Each one creates its own database (kitsuden_test_tpl_<random>) and app role on that
 * server and drops both at the end. The app role is a member of `kitsuden_app`, the
 * name the migrations grant the queue functions to (created NOLOGIN if the server lacks
 * it). It refuses port 5432 and any database name without "test" or with "prod".
 * KITSUDEN_E2E_TMP puts the projects (and the sites' node_modules) on another drive. On
 * a network drive, where pnpm cannot make its symlinks, add KITSUDEN_E2E_INSTALLER=npm.
 * Without KITSUDEN_E2E_ADMIN_URL it is skipped.
 */

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";

const CLI = resolve(import.meta.dirname, "..", "dist", "index.js");
const CHECKOUT = resolve(import.meta.dirname, "..", "..", "..");
const KONS = resolve(process.env.KITSUDEN_KONS_SOURCE || join(CHECKOUT, "..", "kitsuden-kons"));
const TEMPLATES_DIR = join(KONS, "templates");
const ADMIN_URL = process.env.KITSUDEN_E2E_ADMIN_URL;
// Asked to run and with nothing to run is a failure, not a green suite of zero tests.
if (ADMIN_URL && !existsSync(TEMPLATES_DIR)) {
  throw new Error(
    `No templates in ${TEMPLATES_DIR}: set KITSUDEN_KONS_SOURCE to a kitsuden-kons folder`
  );
}
const TEMPLATES = (existsSync(TEMPLATES_DIR) ? readdirSync(TEMPLATES_DIR) : [])
  .filter((name) => existsSync(join(TEMPLATES_DIR, name, "template.json")))
  .map((name) => JSON.parse(readFileSync(join(TEMPLATES_DIR, name, "template.json"), "utf8")))
  .filter((t) => {
    const only = process.env.KITSUDEN_E2E_TEMPLATES;
    return !only || only.split(",").includes(t.id);
  });

const IS_WINDOWS = process.platform === "win32";
const INSTALLER = process.env.KITSUDEN_E2E_INSTALLER === "npm" ? "npm" : "pnpm";

/** The superuser URL may only point at a local test server. Never prints it. */
function checkedAdminUrl(value) {
  const u = new URL(value);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) {
    throw new Error("KITSUDEN_E2E_ADMIN_URL must point at a local test Postgres");
  }
  if ((u.port || "5432") === "5432")
    throw new Error("KITSUDEN_E2E_ADMIN_URL must not use port 5432");
  if (/prod/i.test(u.pathname) || !/test/i.test(u.pathname)) {
    throw new Error("KITSUDEN_E2E_ADMIN_URL must name a database with 'test' and without 'prod'");
  }
  return u;
}

/** Runs SQL as the superuser with Bun's own client. The URL travels in the environment. */
function sql(url, text) {
  const r = spawnSync(
    "bun",
    [
      "-e",
      "try { const s = new Bun.SQL(process.env.E2E_URL); await s.unsafe(process.env.E2E_SQL); await s.close(); }" +
        " catch (e) { console.error(`${e.code ?? e.name}: ${e.message}`); process.exit(1); }",
    ],
    { encoding: "utf8", env: { ...process.env, E2E_URL: url, E2E_SQL: text } }
  );
  if (r.status !== 0)
    throw new Error(`SQL failed: ${r.stderr.trim().split("\n").slice(-3).join("\n")}`);
}

/**
 * A page or API path from a template.json, on the server the test started: only a site path
 * (`/store/pixel-icon-pack`), never a full URL or another host.
 */
const SITE_PATH = /^\/[a-z0-9/-]*$/;
function localUrl(base, path) {
  assert.ok(SITE_PATH.test(path), `template.json paths must be site paths, not ${path}`);
  const url = new URL(path, base);
  assert.equal(url.origin, new URL(base).origin);
  return url.href;
}

function freePort() {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

function setEnv(file, values) {
  let text = readFileSync(file, "utf8");
  for (const [key, value] of Object.entries(values)) {
    const line = new RegExp(`^${key}=.*$`, "m");
    text = line.test(text)
      ? text.replace(line, () => `${key}=${value}`)
      : `${text}\n${key}=${value}\n`;
  }
  writeFileSync(file, text);
}

function runSync(command, args, options = {}) {
  const r = spawnSync(command, args, {
    encoding: "utf8",
    shell: IS_WINDOWS && (command === "pnpm" || command === "npm"),
    env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" },
    ...options,
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  assert.equal(r.status, 0, `${command} ${args.join(" ")} failed:\n${out.slice(-4000)}`);
  return out;
}

/** A long-running child, with its output kept for the failure message. */
function start(command, args, options) {
  const child = spawn(command, args, {
    shell: IS_WINDOWS && command === "pnpm",
    env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" },
    ...options,
  });
  child.log = "";
  child.stdout.on("data", (d) => (child.log += d));
  child.stderr.on("data", (d) => (child.log += d));
  return child;
}

function stop(child) {
  if (!child || child.exitCode !== null) return;
  if (IS_WINDOWS)
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else child.kill("SIGTERM");
}

async function waitFor(url, child, seconds) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(`exited (${child.exitCode}):\n${child.log.slice(-4000)}`);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`${url} did not answer in ${seconds} s:\n${child.log.slice(-4000)}`);
}

for (const TEMPLATE of TEMPLATES) {
  describe(
    `kitsuden init --template ${TEMPLATE.id}`,
    { skip: !ADMIN_URL && "KITSUDEN_E2E_ADMIN_URL is not set" },
    () => {
      const id = randomBytes(4).toString("hex");
      const database = `kitsuden_test_tpl_${id}`;
      const role = `kitsuden_tpl_app_${id}`;
      const rolePassword = randomBytes(16).toString("hex");
      // The grimoire's manifest as the kons repository has it: init copies it into the project.
      let grimoire;
      let admin;
      let tmp;
      let project;
      let api;
      let site;
      let apiUrl;
      let siteUrl;

      before(async () => {
        assert.ok(existsSync(CLI), "build the CLI first: pnpm --filter @kitsuden/cli build");
        admin = checkedAdminUrl(ADMIN_URL);
        tmp = mkdtempSync(
          join(process.env.KITSUDEN_E2E_TMP || tmpdir(), `kitsuden-tpl-${TEMPLATE.id}-`)
        );
        project = join(tmp, "my-site");

        // What docker/init-app-role.sh does on a fresh volume, on a database of our own.
        sql(
          admin.toString(),
          `CREATE ROLE ${role} LOGIN PASSWORD '${rolePassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`
        );
        sql(
          admin.toString(),
          `DO $$ BEGIN
             IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kitsuden_app') THEN
               CREATE ROLE kitsuden_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
             END IF;
           END $$;
           GRANT kitsuden_app TO ${role};`
        );
        sql(admin.toString(), `CREATE DATABASE ${database}`);
        const adminDb = new URL(admin);
        adminDb.pathname = `/${database}`;
        sql(
          adminDb.toString(),
          `GRANT CONNECT ON DATABASE ${database} TO ${role};
           GRANT USAGE ON SCHEMA public TO ${role};
           ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${role};
           ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${role};`
        );
        const appDb = new URL(adminDb);
        appDb.username = role;
        appDb.password = rolePassword;

        const apiPort = await freePort();
        const sitePort = await freePort();
        apiUrl = `http://127.0.0.1:${apiPort}`;
        siteUrl = `http://127.0.0.1:${sitePort}`;

        const args = ["init", "my-site", "--template", TEMPLATE.id];
        args.push("--kitsuden", CHECKOUT, "--kons-from", KONS);
        runSync(process.execPath, [CLI, ...args], { cwd: tmp });
        grimoire = JSON.parse(readFileSync(join(tmp, "my-site", "grimoire.json"), "utf8"));
        assert.equal(grimoire.id, TEMPLATE.grimoire);

        setEnv(join(project, ".env"), {
          DATABASE_URL: appDb.toString(),
          DATABASE_ADMIN_URL: adminDb.toString(),
          API_PORT: String(apiPort),
          PORT: String(apiPort),
          BETTER_AUTH_URL: apiUrl,
          PUBLIC_API_URL: apiUrl,
          ALLOWED_ORIGINS: `${apiUrl},${siteUrl}`,
          // One client (this test) reads the API many times in a row.
          RATE_LIMIT_ENABLED: "false",
        });
        setEnv(join(project, "site", ".env"), { KITSUDEN_API_URL: apiUrl, SITE_URL: siteUrl });
      });

      after(() => {
        stop(site);
        stop(api);
        if (admin) {
          try {
            sql(admin.toString(), `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
            sql(admin.toString(), `DROP ROLE IF EXISTS ${role}`);
          } catch (e) {
            console.error(`cleanup: ${e.message}`);
          }
        }
        if (tmp) rmSync(tmp, { recursive: true, force: true });
      });

      it("writes the grimoire's project: kons, settings, sample content and site", () => {
        const meta = JSON.parse(readFileSync(join(project, "kitsuden.project.json"), "utf8"));
        assert.equal(meta.grimoire, TEMPLATE.grimoire);
        assert.deepEqual(meta.kons, grimoire.kons);
        const env = readFileSync(join(project, ".env"), "utf8");
        assert.match(env, new RegExp(`^KITSUDEN_ACTIVE_GRIMOIRE=${TEMPLATE.grimoire}$`, "m"));
        assert.match(env, new RegExp(`^KITSUDEN_ENABLE_KONS=${grimoire.kons.join(",")}$`, "m"));
        for (const file of ["seed.sql", "grimoire.json", "scripts/kitsuden.mjs"]) {
          assert.ok(existsSync(join(project, file)), `${file} is missing`);
        }
      });

      it("setup installs the kons, migrates and seeds; the API serves the sample content", async () => {
        runSync(process.execPath, ["scripts/kitsuden.mjs", "setup"], {
          cwd: project,
          timeout: 600_000,
        });
        const kons = readFileSync(join(project, ".env"), "utf8").match(
          /^KITSUDEN_KONS=(.*)$/m
        )?.[1];
        for (const kon of grimoire.kons) {
          assert.match(
            kons ?? "",
            new RegExp(`(^|,)${kon.replace(/^kon-/, "")}=`),
            `${kon} not in KITSUDEN_KONS`
          );
        }

        api = start(process.execPath, ["scripts/kitsuden.mjs", "api"], { cwd: project });
        await waitFor(`${apiUrl}/api/health`, api, 180);

        for (const check of TEMPLATE.api ?? []) {
          const res = await fetch(localUrl(apiUrl, check.path));
          const text = await res.text();
          assert.equal(res.status, 200, `${check.path}: ${text.slice(0, 500)}`);
          for (const t of check.text)
            assert.ok(text.includes(t), `${t} is not in ${check.path}: ${text.slice(0, 1500)}`);
        }
      });

      it(`the site shows the sample content at ${TEMPLATE.page}`, async () => {
        const dir = join(project, "site");
        const env = { ...process.env, FORCE_COLOR: "0", npm_config_cache: join(tmp, ".npm-cache") };
        const install =
          INSTALLER === "npm"
            ? ["install", "--no-audit", "--no-fund"]
            : ["install", "--prefer-offline"];
        runSync(INSTALLER, install, { cwd: dir, env, timeout: 900_000 });
        runSync(INSTALLER, ["run", "build"], { cwd: dir, env, timeout: 600_000 });

        // The built server reads KITSUDEN_API_URL from its environment when it starts, not
        // from .env (that is only for `astro dev` and the build): `pnpm start` works the same.
        site = start(process.execPath, ["dist/server/entry.mjs"], {
          cwd: dir,
          env: {
            ...process.env,
            HOST: "127.0.0.1",
            PORT: new URL(siteUrl).port,
            KITSUDEN_API_URL: apiUrl,
          },
        });
        await waitFor(`${siteUrl}/robots.txt`, site, 60);

        const pages = [{ path: TEMPLATE.page, text: TEMPLATE.sample }, ...(TEMPLATE.checks ?? [])];
        for (const { path, text } of pages) {
          const res = await fetch(localUrl(siteUrl, path));
          const html = await res.text();
          assert.equal(res.status, 200, `${path}: ${html.slice(0, 500)}`);
          const main = html.slice(html.indexOf("<main"), html.indexOf("</main>") + 7);
          for (const t of text)
            assert.ok(html.includes(t), `${t} is not on ${path}:\n${main.slice(0, 2000)}`);
          assert.ok(
            html.includes(`href="${TEMPLATE.page}"`),
            `the header of ${path} links to ${TEMPLATE.page}`
          );
        }
      });

      it("kitsuden doctor finds nothing missing", () => {
        const out = runSync(
          process.execPath,
          ["scripts/kitsuden.mjs", "doctor", "--json", "--api-url", apiUrl],
          { cwd: project }
        );
        const { checks } = JSON.parse(out.slice(out.indexOf("{")));
        const failed = checks.filter((c) => c.status === "fail");
        assert.deepEqual(failed, [], JSON.stringify(failed, null, 2));
        const check = checks.find((c) => c.name === "grimoire");
        assert.equal(check.status, "ok", check.detail);
        assert.ok(
          checks.some((c) => c.group === "api" && c.status === "ok"),
          "the API checks ran"
        );
      });
    }
  );
}
