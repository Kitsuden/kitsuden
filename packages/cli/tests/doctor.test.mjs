/**
 * `kitsuden doctor` — runs the compiled CLI in a fake checkout.
 *
 *   pnpm --filter @kitsuden/cli build && node --test tests/doctor.test.mjs
 *
 * The machine checks (Docker, git, disk) depend on the computer running the test, so
 * these only assert on the checkout and API checks, and on what is never printed.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import { pathToFileURL } from "node:url";

const CLI = resolve(import.meta.dirname, "..", "dist", "index.js");
const SECRET = "doctor-must-never-print-this-7f3a";
const URL_PASSWORD = "urlpass-9c1e";

let tmp;
let server;
let healthyUrl;

/** Async on purpose: the test's own HTTP server must keep answering while the CLI runs. */
function cli(args, cwd) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, KITSUDEN_API_URL: "", FORCE_COLOR: "0", NO_COLOR: "1" },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (status) => done({ status, stdout, stderr }));
  });
}

/** A checkout with one grimoire that needs `kon-needed`, and a .env holding a secret. */
function checkout(name, { installKon, apiUrl }) {
  const root = join(tmp, name);
  mkdirSync(join(root, "packages", "grimoires", "grimoire-test"), { recursive: true });
  writeFileSync(
    join(root, "packages", "grimoires", "grimoire-test", "grimoire.json"),
    JSON.stringify({ id: "grimoire-test", type: "grimoire", kons: ["kon-needed"] })
  );
  if (installKon) mkdirSync(join(root, "packages", "kons", "kon-needed"), { recursive: true });
  writeFileSync(
    join(root, ".env"),
    [
      "# generated",
      `BETTER_AUTH_SECRET=${SECRET}`,
      `KITSUDEN_API_URL=${apiUrl}`,
      "KITSUDEN_ACTIVE_GRIMOIRE=grimoire-test",
    ].join("\n")
  );
  return root;
}

function byName(json, name) {
  return json.checks.find((c) => c.name === name);
}

before(async () => {
  assert.ok(existsSync(CLI), "build the CLI first: pnpm --filter @kitsuden/cli build");
  tmp = mkdtempSync(join(tmpdir(), "kitsuden-doctor-"));
  server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify(
        req.url === "/api/health"
          ? { status: "ok", checks: { database: { status: "ok" }, queue: { status: "warning" } } }
          : {}
      )
    );
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  healthyUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server?.close();
  // Windows can still hold a folder the CLI process just left: retry instead of failing the run.
  if (tmp) rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("kitsuden doctor", () => {
  it("names the kons the active grimoire still needs, and the API that does not answer", async () => {
    // Port 9 (discard): nobody answers there.
    const root = checkout("broken", {
      installKon: false,
      apiUrl: `http://admin:${URL_PASSWORD}@127.0.0.1:9`,
    });
    const r = await cli(["doctor", "--json"], root);
    const json = JSON.parse(r.stdout);

    assert.equal(r.status, 1, "a failed check exits with 1");
    assert.equal(byName(json, ".env").status, "ok");
    assert.equal(byName(json, "grimoire").status, "fail");
    assert.match(byName(json, "grimoire").detail, /kon-needed/);
    assert.match(byName(json, "grimoire").fix, /kitsuden kon add kon-needed/);
    assert.equal(byName(json, "api").status, "fail");
    assert.match(json.summary, /missing: .*grimoire.*api/);
  });

  it("reports each part /api/health returns when the API answers", async () => {
    const root = checkout("healthy", { installKon: true, apiUrl: healthyUrl });
    const json = JSON.parse((await cli(["doctor", "--json"], root)).stdout);

    assert.equal(byName(json, "grimoire").status, "ok");
    assert.equal(byName(json, "api").status, "ok");
    assert.equal(byName(json, "database").status, "ok");
    assert.equal(byName(json, "queue").status, "warn");
  });

  it("never prints a value from .env, nor a password inside a URL", async () => {
    const root = checkout("secrets", {
      installKon: false,
      apiUrl: `http://admin:${URL_PASSWORD}@127.0.0.1:9`,
    });
    for (const args of [["doctor"], ["doctor", "--json"], ["doctor", "--report"]]) {
      const { stdout, stderr } = await cli(args, root);
      const all = stdout + stderr;
      assert.ok(!all.includes(SECRET), `${args.join(" ")} printed a .env value`);
      assert.ok(!all.includes(URL_PASSWORD), `${args.join(" ")} printed the URL's password`);
    }
  });

  it("--report is a block to paste: a heading, the summary and one row per check", async () => {
    const root = checkout("report", { installKon: true, apiUrl: healthyUrl });
    const { stdout } = await cli(["doctor", "--report"], root);

    assert.match(stdout, /^### kitsuden doctor/m);
    assert.match(stdout, /^\| checkout \| grimoire \| ok \|/m);
    assert.match(stdout, /^\| api \| database \| ok \|/m);
  });

  it("outside a checkout it skips the checkout checks instead of failing them", async () => {
    const empty = join(tmp, "empty");
    mkdirSync(empty);
    const json = JSON.parse(
      (await cli(["doctor", "--json", "--api-url", healthyUrl], empty)).stdout
    );

    assert.equal(byName(json, ".env").status, "skip");
    assert.equal(byName(json, "api").status, "ok");
  });

  it("a report cell keeps a backslash, a pipe and a line break inside its own cell", async () => {
    const { tableCell } = await import(
      pathToFileURL(resolve(import.meta.dirname, "..", "dist", "commands", "doctor.js")).href
    );
    assert.equal(tableCell("a|b"), "a\\|b");
    // A trailing backslash would otherwise escape the pipe that closes the cell.
    assert.equal(tableCell("C:\\path\\"), "C:\\\\path\\\\");
    assert.equal(tableCell("x\\|y"), "x\\\\\\|y");
    assert.equal(tableCell("one\r\ntwo"), "one two");
  });
});
