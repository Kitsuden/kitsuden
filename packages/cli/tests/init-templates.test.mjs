/**
 * Grimoire templates without a database: what `kitsuden init --template` and
 * `kitsuden new --grimoire` write, and the names they refuse. The run itself (API,
 * site, doctor) is in templates.e2e.test.mjs.
 *
 * The core ships no template and no grimoire: both are read from the kons repository. This
 * suite makes a stand-in for it, with made-up names, so it needs no network and no sibling
 * checkout. The real templates are checked in the kons repository.
 *
 *   pnpm --filter @kitsuden/cli build && node --test tests/init-templates.test.mjs
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";

const CLI = resolve(import.meta.dirname, "..", "dist", "index.js");
const CHECKOUT = resolve(import.meta.dirname, "..", "..", "..");
let tmp;
/** The stand-in for the kons repository. */
let KONS;
/** Two templates: `alpha` on its own, `beta` with a part it shares (`_shared`). */
const TEMPLATES = { alpha: { page: "/alpha" }, beta: { page: "/beta", include: ["shared"] } };

/** What the stand-in says the grimoire turns on. init installs nothing. */
const konsOf = (id) => [`kon-${id}-one`, `kon-${id}-two`];

function write(...path) {
  const text = path.pop();
  const file = join(KONS, ...path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function grimoireOf(id) {
  return JSON.parse(
    readFileSync(join(KONS, "grimoires", `grimoire-${id}`, "grimoire.json"), "utf8")
  );
}

function cli(args, cwd = tmp) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1", KITSUDEN_KONS_SOURCE: "" },
  });
}

/** `init <name> --template <id>` against this checkout and a kons repository. */
const init = (name, template, kons = KONS) =>
  cli(["init", name, "--template", template, "--kitsuden", CHECKOUT, "--kons-from", kons]);

before(() => {
  assert.ok(existsSync(CLI), "build the CLI first: pnpm --filter @kitsuden/cli build");
  tmp = mkdtempSync(join(tmpdir(), "kitsuden-tpl-files-"));
  KONS = join(tmp, "kons-repository");
  mkdirSync(join(KONS, "kons"), { recursive: true });
  write("templates", "_shared", "site", "src", "lib", "shared.ts", "export const shared = 1;\n");
  for (const [id, { page, include }] of Object.entries(TEMPLATES)) {
    write(
      "grimoires",
      `grimoire-${id}`,
      "grimoire.json",
      JSON.stringify({ id: `grimoire-${id}`, type: "grimoire", kons: konsOf(id) }) + "\n"
    );
    write(
      "templates",
      id,
      "template.json",
      JSON.stringify({
        id,
        grimoire: `grimoire-${id}`,
        name: id,
        description: `The ${id} template`,
        page,
        sample: ["Sample"],
        include,
      }) + "\n"
    );
    write("templates", id, "seed.sql", `INSERT INTO ${id}_things (name) VALUES ('Sample');\n`);
    write("templates", id, "site", "src", "pages", id, "index.astro", "<h1>Sample</h1>\n");
    write(
      "templates",
      id,
      "site",
      "src",
      "lib",
      "extra-nav.ts",
      `export const extraNav = [{ href: "${page}", label: "${id}" }];\n`
    );
  }
});

after(() => rmSync(tmp, { recursive: true, force: true }));

describe("kitsuden init --template", () => {
  it("writes the grimoire's kons, its switches, the runner and the site", () => {
    const r = init("shop", "alpha");
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const dir = join(tmp, "shop");

    const project = JSON.parse(readFileSync(join(dir, "kitsuden.project.json"), "utf8"));
    const grimoire = grimoireOf("alpha");
    assert.equal(project.template, "alpha");
    assert.equal(project.page, "/alpha");
    assert.deepEqual(project.kons, konsOf("alpha"), "the kons come from the grimoire's manifest");
    assert.equal(project.kitsuden, CHECKOUT);
    assert.equal(project.konsFrom, KONS);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "grimoire.json"), "utf8")), grimoire);

    const env = readFileSync(join(dir, ".env"), "utf8");
    assert.match(env, /^KITSUDEN_ACTIVE_GRIMOIRE=grimoire-alpha$/m);
    // The API finds the grimoire where the kons are, not in the checkout.
    const grimoiresDir = env.match(/^KITSUDEN_GRIMOIRES_DIR=(.*)$/m)?.[1];
    assert.equal(resolve(grimoiresDir ?? ""), join(KONS, "grimoires"));
    assert.doesNotMatch(grimoiresDir, /\\/, "forward slashes, whatever the system");
    assert.match(env, new RegExp(`^KITSUDEN_ENABLE_KONS=${grimoire.kons.join(",")}$`, "m"));
    assert.doesNotMatch(env, /^KITSUDEN_KONS=/m, "setup writes it, once the kons are there");

    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    assert.equal(pkg.scripts.setup, "node scripts/kitsuden.mjs setup");
    assert.match(readFileSync(join(dir, "seed.sql"), "utf8"), /INSERT INTO alpha_things/);
    assert.match(readFileSync(join(dir, ".gitignore"), "utf8"), /^\.kitsuden\/$/m);

    // The site: the starter, plus the template's pages and the header link.
    assert.ok(existsSync(join(dir, "site", "astro.config.mjs")));
    assert.ok(existsSync(join(dir, "site", "src", "pages", "alpha", "index.astro")));
    assert.match(
      readFileSync(join(dir, "site", "src", "lib", "extra-nav.ts"), "utf8"),
      /"\/alpha"/
    );
    assert.ok(!existsSync(join(dir, "site", "src", "lib", "shared.ts")), "it includes no part");
    assert.ok(!existsSync(join(dir, "site", "node_modules")));
    assert.ok(!existsSync(join(dir, "site", "template.json")));
  });

  it("takes the grimoire's full id too, and lays the shared parts it includes", () => {
    const r = init("atlas", "grimoire-beta");
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const site = join(tmp, "atlas", "site");
    assert.ok(existsSync(join(site, "src", "pages", "beta", "index.astro")));
    assert.ok(existsSync(join(site, "src", "lib", "shared.ts")), "templates/_shared/site");
  });

  it("refuses a kons repository with no templates, and writes nothing", () => {
    const bare = join(tmp, "kons-without-templates");
    mkdirSync(join(bare, "kons"), { recursive: true });
    const r = init("no-templates", "alpha", bare);
    assert.equal(r.status, 1);
    assert.match(r.stderr + r.stdout, /There are no templates in .*templates/);
    assert.match(r.stderr + r.stdout, /Templates live in the kons repository/);
    assert.ok(!existsSync(join(tmp, "no-templates")), "nothing is left behind");
  });

  it("refuses a template whose grimoire the kons repository does not have", () => {
    const kons = KONS;
    KONS = join(tmp, "kons-without-grimoires");
    mkdirSync(join(KONS, "kons"), { recursive: true });
    write(
      "templates",
      "alpha",
      "template.json",
      JSON.stringify({ id: "alpha", grimoire: "grimoire-alpha", page: "/alpha" })
    );
    const r = init("no-grimoire", "alpha", KONS);
    KONS = kons;
    assert.equal(r.status, 1);
    assert.match(r.stderr + r.stdout, /grimoire-alpha is not in .*grimoires/);
    assert.match(r.stderr + r.stdout, /Grimoires live in the kons repository/);
    assert.ok(!existsSync(join(tmp, "no-grimoire")), "nothing is left behind");
  });

  it("refuses a kons source that is neither a folder nor a git URL", () => {
    const r = init("no-source", "alpha", join(tmp, "not-there"));
    assert.equal(r.status, 1);
    assert.match(r.stderr + r.stdout, /neither a folder with kons\/ nor a git URL/);
    assert.ok(!existsSync(join(tmp, "no-source")), "nothing is left behind");
  });

  it("refuses an unknown template, the removed dataset ones included, and names the ones there are", () => {
    for (const old of ["blog", "saas", "ecommerce"]) {
      const r = init(`old-${old}`, old);
      assert.equal(r.status, 1);
      assert.match(
        r.stderr + r.stdout,
        new RegExp(`There is no template for "${old}"\\. Available: alpha, beta\\.`)
      );
      assert.ok(!existsSync(join(tmp, `old-${old}`)), "nothing is written for an unknown template");
    }
  });

  it("refuses a grimoire template in lite mode", () => {
    const r = cli(["init", "lite-shop", "--template", "alpha", "--lite"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr + r.stdout, /needs --mode developer/);
  });

  it("default still writes a plain project without the runner", () => {
    const r = cli(["init", "plain"]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.ok(existsSync(join(tmp, "plain", "docker-compose.yml")));
    assert.ok(!existsSync(join(tmp, "plain", "kitsuden.project.json")));
    assert.ok(!existsSync(join(tmp, "plain", "site")));
    assert.doesNotMatch(
      readFileSync(join(tmp, "plain", ".env"), "utf8"),
      /KITSUDEN_ACTIVE_GRIMOIRE/
    );
  });
});

describe("kitsuden new --grimoire", () => {
  const create = (name, grimoire, kons = KONS) =>
    cli(["new", name, "--grimoire", grimoire, "--kons-from", kons, "--yes"]);

  it("adds the template's pages and its shared parts to the starter", () => {
    const r = create("store-site", "beta");
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const src = join(tmp, "store-site", "src");
    assert.ok(existsSync(join(src, "pages", "beta", "index.astro")));
    assert.ok(existsSync(join(src, "lib", "shared.ts")));
    assert.ok(existsSync(join(tmp, "store-site", ".env")));
    assert.ok(!existsSync(join(tmp, "store-site", "seed.sql")), "only the site's files");
  });

  it("refuses a grimoire with no template, and writes nothing", () => {
    const r = create("nope-site", "nope");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /There is no template for "nope"\. Available: alpha, beta\./);
    assert.ok(!existsSync(join(tmp, "nope-site")), "nothing is left behind");
  });
});
