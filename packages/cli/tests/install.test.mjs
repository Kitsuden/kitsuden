/**
 * `kitsuden install` and `kitsuden migrate`: names, local kons, the server they run with, and one
 * install end to end with npm (a local folder, no registry, no database: --no-migrate).
 *
 *   pnpm --filter @kitsuden/cli build && node --test tests/install.test.mjs
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { pathToFileURL } from "node:url";

const DIST = resolve(import.meta.dirname, "..", "dist");
const load = (rel) => import(pathToFileURL(join(DIST, rel)).href);
const { packageSpecOf, localPackageOf, detectPackageManager, projectRootOf } =
  await load("commands/install.js");
const { migrateArgs } = await load("commands/migrate.js");
const { dependenciesOf } = await load("kons/installation.js");
const { locateServer, serverInvocation } = await load("utils/server.js");
const CLI = join(DIST, "index.js");

const dirs = [];
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "kitsuden-install-"));
  dirs.push(dir);
  return dir;
}
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function kon(dir, { id, name, pkg = {} }) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "kon.json"), JSON.stringify({ id, name: id, version: "1.0.0", sdk: 1 }));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name, version: "1.0.0", main: "index.ts", ...pkg })
  );
  writeFileSync(join(dir, "index.ts"), "export default {};\n");
  return dir;
}

describe("packageSpecOf", () => {
  it("names an official kon from its short id", () => {
    assert.deepEqual(packageSpecOf("wiki"), { name: "@kitsuden/kon-wiki" });
    assert.deepEqual(packageSpecOf("kon-wiki"), { name: "@kitsuden/kon-wiki" });
    assert.deepEqual(packageSpecOf("wiki@1.4.0"), { name: "@kitsuden/kon-wiki", range: "1.4.0" });
  });

  it("keeps a scoped package as it is", () => {
    assert.deepEqual(packageSpecOf("@acme/kon-shop@^2"), { name: "@acme/kon-shop", range: "^2" });
  });

  it("refuses what is not a package name or a range", () => {
    for (const bad of ["wiki;rm -rf /", "@acme/Kon Shop", "wiki@$(id)", "wiki@", "--registry=x"]) {
      assert.throws(() => packageSpecOf(bad), undefined, bad);
    }
  });
});

describe("localPackageOf", () => {
  it("reads the name of a folder", () => {
    const dir = kon(join(scratch(), "shop"), { id: "kon-shop", name: "@acme/kon-shop" });
    const local = localPackageOf(dir);
    assert.equal(local.name, "@acme/kon-shop");
    assert.match(local.spec, /^file:.*\/shop$/);
  });

  it("is null for a package name, and refuses a path that does not exist", () => {
    assert.equal(localPackageOf("wiki"), null);
    assert.equal(localPackageOf("@acme/kon-shop"), null);
    assert.throws(() => localPackageOf("./missing-kon"), /no such file/);
  });
});

describe("detectPackageManager and projectRootOf", () => {
  it("follows the lockfile", () => {
    const dir = scratch();
    assert.equal(detectPackageManager(dir), "npm");
    writeFileSync(join(dir, "bun.lock"), "");
    assert.equal(detectPackageManager(dir), "bun");
  });

  it("finds the nearest package.json, or a checkout above it", () => {
    const root = scratch();
    writeFileSync(join(root, "package.json"), "{}");
    mkdirSync(join(root, "src", "deep"), { recursive: true });
    assert.equal(projectRootOf(join(root, "src", "deep")), root);
    writeFileSync(join(root, "pnpm-workspace.yaml"), "");
    mkdirSync(join(root, "apps", "api"), { recursive: true });
    writeFileSync(join(root, "apps", "api", "package.json"), "{}");
    assert.equal(projectRootOf(join(root, "apps", "api")), root);
  });
});

describe("dependenciesOf", () => {
  it("kon-sdk is not a kon, and an optional peer is not needed", () => {
    const dir = kon(join(scratch(), "bc"), {
      id: "kon-broadcast",
      name: "@kitsuden/kon-broadcast",
      pkg: {
        dependencies: { "@kitsuden/kon-formulas": "^1.0.0" },
        peerDependencies: { "@kitsuden/kon-sdk": "^0.9.5-beta", "@kitsuden/kon-esports": "^1" },
        peerDependenciesMeta: { "@kitsuden/kon-esports": { optional: true } },
      },
    });
    const manifest = JSON.parse(readFileSync(join(dir, "kon.json"), "utf8"));
    assert.deepEqual(dependenciesOf(dir, manifest), ["kon-formulas"]);
  });
});

describe("the server's runner", () => {
  it("migrate passes the runner's own flags", () => {
    assert.deepEqual(migrateArgs({ status: true, kon: ["kon-wiki", "kon-blog"] }), [
      "--status",
      "--kon",
      "kon-wiki",
      "--kon",
      "kon-blog",
    ]);
  });

  it("runs apps/api's script in a checkout, kitsuden-server in a project", () => {
    const checkout = scratch();
    mkdirSync(join(checkout, "apps", "api", "scripts"), { recursive: true });
    assert.deepEqual(serverInvocation(locateServer(checkout), "migrate", ["--status"]), {
      cwd: join(checkout, "apps", "api"),
      args: ["run", "scripts/migrate.ts", "--status"],
    });

    const project = scratch();
    writeFileSync(join(project, "package.json"), "{}");
    const server = join(project, "node_modules", "@kitsuden", "server");
    mkdirSync(join(server, "bin"), { recursive: true });
    writeFileSync(join(server, "package.json"), JSON.stringify({ name: "@kitsuden/server" }));
    const run = serverInvocation(locateServer(project), "migrate", ["--kon", "kon-wiki"]);
    assert.equal(run.cwd, project);
    // Node resolves the package to its real path (macOS: /var -> /private/var).
    assert.deepEqual(run.args, [
      join(realpathSync(server), "bin", "kitsuden-server.mjs"),
      "migrate",
      "--kon",
      "kon-wiki",
    ]);

    assert.equal(locateServer(scratch()), null);
  });
});

describe("kitsuden install (end to end, npm, a local folder)", () => {
  it("installs the package and declares it in kitsuden.kons.json", () => {
    const base = scratch();
    const project = join(base, "app");
    mkdirSync(project);
    writeFileSync(join(project, "package.json"), JSON.stringify({ name: "app", private: true }));
    const shop = kon(join(base, "kon-shop"), { id: "kon-shop", name: "@acme/kon-shop" });

    const r = spawnSync(process.execPath, [CLI, "install", shop, "--enable", "--no-migrate"], {
      cwd: project,
      encoding: "utf8",
      env: { ...process.env, npm_config_audit: "false", npm_config_fund: "false" },
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);

    const declared = JSON.parse(readFileSync(join(project, "kitsuden.kons.json"), "utf8")).kons;
    assert.deepEqual(Object.keys(declared), ["kon-shop"]);
    assert.equal(declared["kon-shop"].package, "@acme/kon-shop");
    assert.equal(declared["kon-shop"].version, "1.0.0");
    assert.equal(declared["kon-shop"].enabled, true);
    assert.match(declared["kon-shop"].source, /^file:/);
    const pkg = JSON.parse(readFileSync(join(project, "package.json"), "utf8"));
    assert.ok(pkg.dependencies?.["@acme/kon-shop"], "the package is a dependency of the project");
  });
});
