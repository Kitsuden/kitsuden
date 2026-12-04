/**
 * Grimoire templates without a database: what `kitsuden init --template` and
 * `kitsuden new --grimoire` write, and the names they refuse. The run itself (API,
 * site, doctor) is in template-commerce.e2e.test.mjs.
 *
 *   pnpm --filter @kitsuden/cli build && node --test tests/init-templates.test.mjs
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";

const CLI = resolve(import.meta.dirname, "..", "dist", "index.js");
const CHECKOUT = resolve(import.meta.dirname, "..", "..", "..");
let tmp;

function cli(args, cwd = tmp) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1", KITSUDEN_KONS_SOURCE: "" },
  });
}

before(() => {
  assert.ok(existsSync(CLI), "build the CLI first: pnpm --filter @kitsuden/cli build");
  tmp = mkdtempSync(join(tmpdir(), "kitsuden-tpl-files-"));
});

after(() => rmSync(tmp, { recursive: true, force: true }));

describe("kitsuden init --template", () => {
  it("commerce: the grimoire's kons, its switches, the runner and the store site", () => {
    const r = cli([
      "init",
      "shop",
      "--template",
      "commerce",
      "--kitsuden",
      CHECKOUT,
      "--kons-from",
      "https://github.com/Kitsuden/kitsuden-kons.git",
    ]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const dir = join(tmp, "shop");

    const project = JSON.parse(readFileSync(join(dir, "kitsuden.project.json"), "utf8"));
    const grimoire = JSON.parse(
      readFileSync(
        join(CHECKOUT, "packages", "grimoires", "grimoire-commerce", "grimoire.json"),
        "utf8"
      )
    );
    assert.deepEqual(project.kons, grimoire.kons, "the kons come from the grimoire's own manifest");
    assert.equal(project.kitsuden, CHECKOUT);
    assert.equal(project.konsFrom, "https://github.com/Kitsuden/kitsuden-kons.git");
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "grimoire.json"), "utf8")), grimoire);

    const env = readFileSync(join(dir, ".env"), "utf8");
    assert.match(env, /^KITSUDEN_ACTIVE_GRIMOIRE=grimoire-commerce$/m);
    assert.match(env, new RegExp(`^KITSUDEN_ENABLE_KONS=${grimoire.kons.join(",")}$`, "m"));
    assert.doesNotMatch(env, /^KITSUDEN_KONS=/m, "setup writes it, once the kons are there");

    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    assert.equal(pkg.scripts.setup, "node scripts/kitsuden.mjs setup");
    assert.match(readFileSync(join(dir, "seed.sql"), "utf8"), /INSERT INTO shop_products/);
    assert.match(readFileSync(join(dir, ".gitignore"), "utf8"), /^\.kitsuden\/$/m);

    // The site: the starter, plus the store pages and the header link.
    assert.ok(existsSync(join(dir, "site", "astro.config.mjs")));
    assert.ok(existsSync(join(dir, "site", "src", "pages", "store", "index.astro")));
    assert.ok(existsSync(join(dir, "site", "src", "pages", "store", "[slug].astro")));
    assert.match(
      readFileSync(join(dir, "site", "src", "lib", "extra-nav.ts"), "utf8"),
      /"\/store"/
    );
    assert.ok(!existsSync(join(dir, "site", "node_modules")));
    assert.ok(!existsSync(join(dir, "site", "template.json")));
  });

  for (const [id, page, files] of [
    [
      "gaming",
      "/games",
      [
        "src/pages/games/index.astro",
        "src/pages/games/[slug]/wiki/[page].astro",
        "src/lib/wiki.ts",
      ],
    ],
    [
      "tournaments",
      "/tournaments",
      ["src/pages/tournaments/index.astro", "src/components/Bracket.astro"],
    ],
    [
      "worlds",
      "/world",
      [
        "src/pages/world/index.astro",
        "src/pages/world/[page].astro",
        "src/pages/world/entities/[slug].astro",
        "src/pages/world/timeline.astro",
        "src/lib/wiki.ts",
        "src/lib/lore.ts",
        "public/maps/aldora.svg",
      ],
    ],
  ]) {
    it(`${id}: the grimoire's kons, its switches and its pages`, () => {
      const r = cli(["init", `site-${id}`, "--template", id, "--kitsuden", CHECKOUT]);
      assert.equal(r.status, 0, r.stderr + r.stdout);
      const dir = join(tmp, `site-${id}`);
      const grimoire = JSON.parse(
        readFileSync(
          join(CHECKOUT, "packages", "grimoires", `grimoire-${id}`, "grimoire.json"),
          "utf8"
        )
      );
      const project = JSON.parse(readFileSync(join(dir, "kitsuden.project.json"), "utf8"));
      assert.deepEqual(project.kons, grimoire.kons);
      assert.equal(project.page, page);
      assert.match(
        readFileSync(join(dir, ".env"), "utf8"),
        new RegExp(`^KITSUDEN_ACTIVE_GRIMOIRE=grimoire-${id}$`, "m")
      );
      assert.match(readFileSync(join(dir, "seed.sql"), "utf8"), /INSERT INTO/);
      for (const file of files)
        assert.ok(existsSync(join(dir, "site", file)), `site/${file} is missing`);
      assert.match(
        readFileSync(join(dir, "site", "src", "lib", "extra-nav.ts"), "utf8"),
        new RegExp(`"${page}"`)
      );
    });
  }

  it("refuses the removed dataset templates and names the ones there are", () => {
    for (const old of ["blog", "saas", "ecommerce"]) {
      const r = cli(["init", `old-${old}`, "--template", old]);
      assert.equal(r.status, 1);
      assert.match(
        r.stderr + r.stdout,
        /Available: default, commerce, gaming, tournaments, worlds/
      );
      assert.ok(!existsSync(join(tmp, `old-${old}`)), "nothing is written for an unknown template");
    }
  });

  it("refuses a grimoire template in lite mode", () => {
    const r = cli(["init", "lite-shop", "--template", "commerce", "--lite"]);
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
  it("adds the grimoire's pages to the starter", () => {
    const r = cli(["new", "store-site", "--grimoire", "commerce", "--yes"]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.ok(existsSync(join(tmp, "store-site", "src", "pages", "store", "index.astro")));
  });

  it("refuses a grimoire with no template", () => {
    const r = cli(["new", "nope-site", "--grimoire", "nope", "--yes"]);
    assert.equal(r.status, 1);
    assert.match(
      r.stderr,
      /--grimoire nope has no template\. Available: commerce, gaming, tournaments, worlds/
    );
  });
});
