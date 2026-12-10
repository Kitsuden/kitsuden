/**
 * `kitsuden install <kon>`: a kon from npm, like `pip install` + `INSTALLED_APPS` + `migrate`.
 *
 *   kitsuden install wiki                    @kitsuden/kon-wiki, the latest
 *   kitsuden install wiki@1.4.0              a version or range
 *   kitsuden install @acme/kon-shop          a kon published by someone else
 *   kitsuden install ./kon-shop-1.0.0.tgz    a tarball from `npm pack`, or a folder: before publishing
 *   kitsuden install wiki --enable           on from the next start (a new database row)
 *   kitsuden install wiki --no-migrate       declare it; migrate later
 *
 * Steps:
 *   1. the project's package manager installs the package (bun, pnpm, yarn or npm, from its
 *      lockfile), without a shell;
 *   2. its `kon.json` is read and its kon SDK checked against this Kitsuden, as the API's loader
 *      does;
 *   3. the kons it needs (`dependencies.kons`, `@kitsuden/kon-*` dependencies; not optional peers)
 *      are installed the same way first;
 *   4. it is declared in `kitsuden.kons.json`, which is what the API reads
 *      (`apps/api/src/lib/installed-kons.ts`): no copy, the server loads it from node_modules;
 *   5. the normal migration runner applies its migrations (`migrate --kon <id>`), tracked and with
 *      the same role as every other migration: in a checkout `apps/api/scripts/migrate.ts`, in a
 *      project with `@kitsuden/server`, `kitsuden-server migrate`.
 *
 * `--enable` writes `enabled: true`: the API seeds the kon's row switched on at its next start. A
 * database that already has the kon keeps what it says (the panel rules), as with `kon add`.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

import chalk from "chalk";

import {
  KonError,
  codeSdk,
  dependenciesOf,
  incompatibleSdkReason,
  konIdOf,
  readKonsFile,
  readManifest,
  writeKonsFile,
  type KonManifestFile,
} from "../kons/installation.js";
import { readPackage } from "../registry/tar.js";
import { runCommandSync, UnsafeArgumentError } from "../utils/run-command.js";
import { locateServer, NO_SERVER, serverInvocation } from "../utils/server.js";

export interface InstallOptions {
  dev?: boolean;
  enable?: boolean;
  /** commander's `--no-migrate`: false when it is given. */
  migrate?: boolean;
  /** Internal: what is already being installed (cycles in kon dependencies). */
  _chain?: Set<string>;
}

type PackageManager = "bun" | "pnpm" | "yarn" | "npm";

/** npm's rules for a package name; a range of version characters with no shell meaning. */
const PACKAGE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
const RANGE = /^[0-9A-Za-z.*x~^<>=| -]+$/;

/**
 * `wiki`, `kon-wiki`, `wiki@1.4.0` → `@kitsuden/kon-wiki` (+ range); a scoped name stays itself.
 * Anything that is not a package name is refused here, before it reaches a process.
 */
export function packageSpecOf(arg: string): { name: string; range?: string } {
  const trimmed = arg.trim();
  const at = trimmed.lastIndexOf("@");
  const [bare, range] =
    at > 0 ? [trimmed.slice(0, at), trimmed.slice(at + 1)] : [trimmed, undefined];
  if (range !== undefined && (!range || !RANGE.test(range))) {
    throw new KonError(`Invalid version range ${JSON.stringify(range)} in ${JSON.stringify(arg)}.`);
  }
  const name = bare.startsWith("@") ? bare : `@kitsuden/${konIdOf(bare)}`;
  if (!PACKAGE.test(name)) throw new KonError(`Invalid package name ${JSON.stringify(bare)}.`);
  return range ? { name, range } : { name };
}

/** A path, not a package name: `./x`, `../x`, `/x`, `C:\x`, or a `.tgz`. */
const LOCAL = /^(?:\.{1,2}[\\/]|[\\/]|[A-Za-z]:[\\/])|\.tgz$/i;

/**
 * A kon on disk: a tarball from `npm pack` or a folder with a package.json. Its name comes from
 * that package.json; the package manager installs it from `file:`.
 */
export function localPackageOf(arg: string): { name: string; spec: string } | null {
  if (!LOCAL.test(arg.trim())) return null;
  const given = resolve(arg.trim());
  // The real, long path: Windows' 8.3 names (`VANTIN~1`) carry a `~` that cmd.exe shims refuse.
  // Each step reads and handles the error, rather than checking the path first and reading it
  // after (the path could change in between).
  let path: string;
  try {
    path = realpathSync.native(given);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT")
      throw new KonError(`${arg}: no such file or folder.`);
    throw e;
  }
  let manifest: { name?: unknown };
  let folderManifest: string | undefined;
  try {
    folderManifest = readFileSync(join(path, "package.json"), "utf8"); // a folder
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTDIR") throw e;
  }
  if (folderManifest !== undefined) {
    manifest = JSON.parse(folderManifest);
  } else {
    let tarball: Buffer;
    try {
      tarball = readFileSync(path); // a tarball
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EISDIR")
        throw new KonError(`${arg}: the folder has no package.json.`);
      throw e;
    }
    const entry = readPackage(tarball).find(
      (f) => f.path === "package/package.json" || f.path === "package.json"
    );
    if (!entry) throw new KonError(`${arg}: the tarball has no package.json.`);
    manifest = JSON.parse(entry.data.toString("utf8"));
  }
  const name = typeof manifest.name === "string" ? manifest.name : "";
  if (!PACKAGE.test(name))
    throw new KonError(`${arg}: invalid package name ${JSON.stringify(name)}.`);
  return { name, spec: `file:${path.replaceAll("\\", "/")}` };
}

/** The project's package manager, by its lockfile (npm when there is none). */
export function detectPackageManager(root: string): PackageManager {
  const locks: [string, PackageManager][] = [
    ["bun.lock", "bun"],
    ["bun.lockb", "bun"],
    ["pnpm-lock.yaml", "pnpm"],
    ["yarn.lock", "yarn"],
  ];
  for (const [file, pm] of locks) if (existsSync(join(root, file))) return pm;
  return "npm";
}

/** The installed package's folder, as Node resolves it from the project (hoisting included). */
function packageDir(root: string, name: string): string {
  try {
    return dirname(createRequire(join(root, "package.json")).resolve(`${name}/package.json`));
  } catch {
    return join(root, "node_modules", ...name.split("/"));
  }
}

/** The root to install in: a checkout's root, else the nearest folder with a package.json. */
export function projectRootOf(from: string): string {
  let dir = resolve(from);
  let nearest: string | null = null;
  for (;;) {
    if (existsSync(join(dir, "pnpm-workspace.yaml")) && existsSync(join(dir, "apps", "api"))) {
      return dir;
    }
    if (!nearest && existsSync(join(dir, "package.json"))) nearest = dir;
    const parent = dirname(dir);
    if (parent === dir) return nearest ?? resolve(from);
    dir = parent;
  }
}

function fail(message: string, code = 1): never {
  console.error(chalk.red(`✗ ${message}`));
  process.exit(code);
}

/** Installs one kon and the kons it needs; returns the ids it declared. */
function installOne(
  root: string,
  arg: string,
  options: InstallOptions,
  chain: Set<string>
): string[] {
  const local = localPackageOf(arg);
  const { name, range }: { name: string; range?: string } = local ?? packageSpecOf(arg);
  if (chain.has(name)) return [];
  chain.add(name);

  const pm = detectPackageManager(root);
  const spec = local?.spec ?? (range ? `${name}@${range}` : name);
  const args = [pm === "npm" ? "install" : "add", spec];
  if (options.dev) args.push(pm === "bun" ? "--dev" : "--save-dev");
  // pnpm in a Kitsuden checkout: the kon goes to the root package, next to the API's workspace.
  if (pm === "pnpm" && existsSync(join(root, "pnpm-workspace.yaml"))) args.push("-w");
  console.log(chalk.cyan(`→ ${pm} ${args.join(" ")}`));
  if (runCommandSync(pm, args, { cwd: root }) !== 0) fail(`${pm} could not install ${spec}.`);

  const dir = packageDir(root, name);
  const manifest: KonManifestFile | null = readManifest(dir);
  if (!manifest) {
    fail(
      `${name} has no kon.json: it is not a kon. It stays installed; remove it with \`${pm} remove ${name}\`.`
    );
  }
  const id = konIdOf(manifest.id);
  const sdk = codeSdk(root);
  const refusal = sdk === null ? null : incompatibleSdkReason(id, manifest.sdk, sdk);
  if (refusal) fail(`${refusal}\n  ${name} stays installed but is not declared.`);

  const file = readKonsFile(root);
  const before = file.kons[id];
  if (before && (before.mode === "copy" || before.mode === "link" || before.path)) {
    fail(
      `${id} is already installed from ${before.source ?? before.path ?? "a source folder"} ` +
        `(${before.mode ?? "path"}). Remove it first: kitsuden kon remove ${id}`
    );
  }

  const declared: string[] = [];
  for (const dep of dependenciesOf(dir, manifest)) {
    if (readKonsFile(root).kons[dep]) continue;
    console.log(chalk.gray(`  ${id} needs ${dep}`));
    declared.push(...installOne(root, dep, options, chain));
  }

  const version = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version as string;
  const current = readKonsFile(root);
  current.kons[id] = {
    source: local ? local.spec : `npm:${name}`,
    version,
    ...(typeof manifest.sdk === "number" ? { sdk: manifest.sdk } : {}),
    ...(name !== `@kitsuden/${id}` ? { package: name } : {}),
    ...(options.enable
      ? { enabled: true }
      : before?.enabled !== undefined
        ? { enabled: before.enabled }
        : {}),
    installedAt: new Date().toISOString(),
  };
  writeKonsFile(root, current);
  console.log(chalk.green(`✔ ${id}@${version}`) + chalk.gray(` → kitsuden.kons.json (${name})`));
  return [...declared, id];
}

export async function installCommand(kon: string, options: InstallOptions = {}): Promise<void> {
  const root = projectRootOf(process.cwd());
  let ids: string[];
  try {
    ids = installOne(root, kon, options, options._chain ?? new Set());
  } catch (e) {
    if (e instanceof KonError || e instanceof UnsafeArgumentError) fail(e.message);
    throw e;
  }
  if (!ids.length) return;

  if (options.migrate !== false) {
    const where = locateServer(root, root);
    if (!where) {
      console.warn(
        chalk.yellow(`! ${NO_SERVER} The kon is declared; its migrations are not applied.`)
      );
    } else {
      const run = serverInvocation(
        where,
        "migrate",
        ids.flatMap((id) => ["--kon", id])
      );
      console.log(chalk.cyan(`\n→ bun ${run.args.join(" ")}`));
      if (runCommandSync("bun", run.args, { cwd: run.cwd, env: process.env }) !== 0) {
        fail(
          `The migrations failed. The kon is installed and declared; run them again with:\n` +
            `    kitsuden migrate ${ids.map((id) => `--kon ${id}`).join(" ")}`,
          2
        );
      }
    }
  }

  console.log(`
${chalk.bold("Next")}
  · Restart the API: it loads ${ids.join(", ")} from node_modules.
  · ${
    options.enable
      ? "--enable: a database that does not know the kon yet switches it on at that start; one that already has it keeps what it says (turn it on in the panel, Kons)."
      : "Turn it on in the admin panel (Kons), or install with --enable."
  }`);
}
