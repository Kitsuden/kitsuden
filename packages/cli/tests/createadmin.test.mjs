/**
 * `kitsuden createadmin` — where it finds the server's create-admin script.
 *
 *   pnpm --filter @kitsuden/cli build && node --test tests/createadmin.test.mjs
 *
 * The script itself (apps/api/scripts/create-admin.ts) needs a database; this checks the part the
 * CLI owns: a checkout runs `bun run scripts/create-admin.ts` in apps/api, a project with
 * @kitsuden/server runs `kitsuden-server createadmin`, anything else is refused.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { pathToFileURL } from "node:url";

const { locateCreateAdmin } = await import(
  pathToFileURL(resolve(import.meta.dirname, "..", "dist", "commands", "createadmin.js")).href
);

const dirs = [];
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "kitsuden-createadmin-"));
  dirs.push(dir);
  return dir;
}
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("locateCreateAdmin", () => {
  it("runs the API's script in a checkout", () => {
    const root = scratch();
    mkdirSync(join(root, "apps", "api", "scripts"), { recursive: true });
    writeFileSync(join(root, "apps", "api", "scripts", "create-admin.ts"), "");
    assert.deepEqual(locateCreateAdmin(root), {
      cwd: join(root, "apps", "api"),
      args: ["run", "scripts/create-admin.ts"],
    });
  });

  it("runs kitsuden-server createadmin in a project that installed @kitsuden/server", () => {
    const root = scratch();
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "my-app", private: true }));
    const server = join(root, "node_modules", "@kitsuden", "server");
    mkdirSync(join(server, "bin"), { recursive: true });
    writeFileSync(
      join(server, "package.json"),
      JSON.stringify({ name: "@kitsuden/server", version: "0.0.0" })
    );
    const found = locateCreateAdmin(root);
    assert.equal(found.cwd, root);
    assert.deepEqual(found.args.slice(1), ["createadmin"]);
    // Node resolves the package to its real path: on macOS the temp folder is /var -> /private/var.
    assert.equal(found.args[0], join(realpathSync(server), "bin", "kitsuden-server.mjs"));
  });

  it("finds nothing in a folder that is neither", () => {
    assert.equal(locateCreateAdmin(scratch()), null);
  });
});
