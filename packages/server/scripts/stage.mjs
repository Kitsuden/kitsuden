#!/usr/bin/env node
/**
 * Build of @kitsuden/server: copies the server's sources into `dist/`, in the shape
 * of the repository.
 *
 *   node scripts/stage.mjs                 the server; the panel too if it is already built
 *   node scripts/stage.mjs --build-panel   build the admin panel first, and fail without it
 *
 * WHY SOURCES AND NOT `bun build`: the server loads code from disk at runtime. The
 * core modules (packages/core/*), the kons, the SQL migrations, the sandbox's child
 * script and the agent functions are read or imported by path, relative to the
 * module that reads them, and the core modules import the API by relative path
 * (`../../../apps/api/src/db`). A bundle answers those paths from `dist/` and needs a
 * second copy of the sources next to it anyway (the Docker image ships both), which
 * is two engines in one process (PR #60). Bun runs TypeScript as is, so the package
 * ships the tree it runs in development, and every relative path keeps working:
 *
 *   dist/apps/api/{src,drizzle,scripts,kitsuden.config.ts,docs-viewers}
 *   dist/packages/{engine,core,codegen/src,grimoires}
 *   dist/packages/cli/src/registry   the signed kon registry client the API shares with the CLI
 *   dist/tsconfig.json   the `@/` alias of the API and `@kitsuden/engine/*` (Bun reads it)
 *   dist/panel           the admin panel's build (packages/admin/build), served by
 *                        bin/panel.mjs on the API's own origin
 *
 * THE PANEL is the one part that is built, not copied from git: `packages/admin/build` is
 * what `vite build` writes. A plain `stage.mjs` takes it if it is there and warns if it is
 * not (tests and a quick local stage do not need a panel). The release path
 * (`build:release`, which `prepack` runs) passes `--build-panel`: the panel is built with
 * VITE_API_URL empty, so it calls its own origin, and a package with no panel cannot be
 * packed.
 *
 * Only files tracked by git are copied (no stale build output, no local `.env`), and
 * never tests. `@kitsuden/engine` itself is not published: `bin/kitsuden-server.mjs`
 * registers it as a module that re-exports `dist/packages/engine/index.ts`.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = resolve(PKG, "..", "..");
const OUT = join(PKG, "dist");

/** Folders of the repository the server runs from, relative to its root. */
const TREES = [
  "apps/api/src",
  "apps/api/drizzle",
  "apps/api/scripts",
  "packages/engine",
  "packages/core",
  "packages/codegen/src",
  "packages/grimoires",
  // The signed registry client, shared with the CLI: the API imports it by relative path to
  // install kons from the panel (apps/api/src/lib/kon-registry/registry-code.ts). Only `node:`
  // built-ins, none of the CLI's dependencies. docker/Dockerfile.prod copies the same folder;
  // without it the staged server stops at its first import.
  "packages/cli/src/registry",
];
/** Single files. */
const FILES = ["apps/api/kitsuden.config.ts"];

/** Never shipped: tests, their fixtures, and the per-folder tsconfigs (dist/ has its own). */
const SKIP = [
  /(^|\/)(tests?|tests-unit|__tests__|__mocks__|fixtures)\//,
  /\.(test|spec)\.[cm]?[jt]sx?$/,
  /(^|\/)tsconfig(\.[^/]*)?\.json$/,
  /(^|\/)(vitest|bunfig|playwright)[^/]*$/,
  /(^|\/)node_modules\//,
  /(^|\/)\.env(\.|$)/,
  // Scripts that drive the repository's own test databases.
  /^apps\/api\/scripts\/isolated-test\.mjs$/,
  // Writes the SDK's OpenAPI inside the repository; it sets a placeholder database URL with a
  // password, which the tarball check refuses.
  /^apps\/api\/scripts\/sdk-openapi\.ts$/,
];

function lsFiles(path, ...which) {
  const out = execFileSync("git", ["ls-files", "-z", ...which, "--", path], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  return out.split("\0").filter(Boolean);
}

// Only what git tracks (committed or `git add`ed) goes into the package, which is public on
// npm: an untracked file that .gitignore misses (a credentials file, a dump) must never ship.
// Untracked files are listed instead, so a new source file is not left out silently.
const tracked = (path) => lsFiles(path, "--cached");
const untracked = [...TREES, ...FILES].flatMap((tree) =>
  lsFiles(tree, "--others", "--exclude-standard")
);
if (untracked.length) {
  console.warn(
    `[stage] left out ${untracked.length} untracked file(s); \`git add\` the ones the package needs:\n` +
      untracked.map((f) => `  ${f}`).join("\n")
  );
}

rmSync(OUT, { recursive: true, force: true });
let copied = 0;
for (const tree of [...TREES, ...FILES]) {
  const files = tracked(tree);
  if (!files.length) throw new Error(`nothing tracked under ${tree}`);
  for (const file of files) {
    if (SKIP.some((re) => re.test(file))) continue;
    const from = join(ROOT, file);
    if (!existsSync(from)) continue; // deleted in the working tree, not yet in the index
    const to = join(OUT, file);
    mkdirSync(dirname(to), { recursive: true });
    cpSync(from, to);
    copied++;
  }
}

// The API docs viewers (Swagger UI, Scalar) are downloaded by scripts/docs-viewers.mjs,
// pinned and verified; without them /api/docs says how to get them.
const viewers = join(ROOT, "apps", "api", "docs-viewers");
if (existsSync(viewers))
  cpSync(viewers, join(OUT, "apps", "api", "docs-viewers"), { recursive: true });

// Bun resolves `@/…` (the API's alias) and `@kitsuden/engine/…` (deep imports of the
// API into the engine) with this file, the nearest tsconfig of every staged source.
// No `baseUrl`: with one, a bare `"zod"` in the engine resolved to `packages/engine/zod.ts`.
writeFileSync(
  join(OUT, "tsconfig.json"),
  `${JSON.stringify(
    {
      compilerOptions: {
        target: "ESNext",
        module: "ESNext",
        moduleResolution: "bundler",
        paths: {
          "@/*": ["./apps/api/src/*"],
          "@kitsuden/engine": ["./packages/engine/index.ts"],
          "@kitsuden/engine/*": ["./packages/engine/*"],
        },
      },
    },
    null,
    2
  )}\n`
);

// The admin panel. Built here only on the release path; see the header.
const ADMIN = join(ROOT, "packages", "admin");
const PANEL = join(ADMIN, "build");
const buildPanel = process.argv.includes("--build-panel");
if (buildPanel) {
  console.log("[stage] building the admin panel (VITE_API_URL empty: same origin)");
  // Empty, not unset: the panel then calls relative URLs (`/api/…`), and its <meta> policy
  // allows only its own origin. KITSUDEN_PANEL_CONNECT_SRC would add this machine's hosts
  // to a public package.
  const env = { ...process.env, VITE_API_URL: "" };
  delete env.KITSUDEN_PANEL_CONNECT_SRC;
  rmSync(PANEL, { recursive: true, force: true });
  const run = spawnSync("pnpm", ["--filter", "@kitsuden/admin", "build"], {
    cwd: ROOT,
    env,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (run.status !== 0) {
    console.error("[stage] the admin panel did not build");
    process.exit(run.status ?? 1);
  }
}
let panelFiles = 0;
if (existsSync(join(PANEL, "index.html"))) {
  // Build output is not tracked by git, so the rule above cannot apply; what `vite build`
  // writes is the panel's own code and `static/`. Dotfiles and source maps stay out: the
  // server never serves a dotfile, and a map carries this machine's paths.
  cpSync(PANEL, join(OUT, "panel"), {
    recursive: true,
    filter: (from) => {
      const name = basename(from);
      if (from !== PANEL && (name.startsWith(".") || name.endsWith(".map"))) return false;
      panelFiles++;
      return true;
    },
  });
} else if (buildPanel) {
  console.error(`[stage] the build wrote no ${join(PANEL, "index.html")}`);
  process.exit(1);
} else {
  console.warn(
    "[stage] packages/admin/build/index.html does not exist: this package will have NO admin panel\n" +
      "        (kitsuden-server then serves the API only). Build it first with\n" +
      "        `pnpm --filter @kitsuden/admin build` (VITE_API_URL empty), or run\n" +
      "        `node scripts/stage.mjs --build-panel`."
  );
}

// What the API reads as its own package.json (`type` for Node tools, the version).
const { version } = JSON.parse(readFileSync(join(PKG, "package.json"), "utf8"));
writeFileSync(
  join(OUT, "apps", "api", "package.json"),
  `${JSON.stringify({ name: "@kitsuden/api", version, private: true, type: "module" }, null, 2)}\n`
);

console.log(
  `[stage] @kitsuden/server: ${copied} files in dist/ (version ${version})` +
    (panelFiles ? `, with the admin panel (dist/panel)` : `, without the admin panel`)
);
