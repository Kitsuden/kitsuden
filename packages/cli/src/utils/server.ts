/**
 * Where the Kitsuden server of this project is, and how to run one of its scripts.
 *
 * Two layouts:
 *   · a Kitsuden checkout: the API's scripts are in `apps/api/scripts/`, run with `bun run` there;
 *   · a project that installed `@kitsuden/server`: `kitsuden-server <command>` runs the same scripts
 *     from the package, with the project as its working directory (its `.env`, its
 *     `kitsuden.kons.json`, its lite database).
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

export type ServerLocation =
  | { kind: "checkout"; root: string; apiDir: string }
  | { kind: "package"; root: string; bin: string };

/** The server's script for each `kitsuden-server` subcommand. */
const SCRIPTS = { migrate: "migrate.ts", createadmin: "create-admin.ts" } as const;
export type ServerCommand = keyof typeof SCRIPTS;

/** The checkout at `root`, else the `@kitsuden/server` that `resolveFrom` sees, else null. */
export function locateServer(root: string, resolveFrom: string = root): ServerLocation | null {
  const apiDir = join(root, "apps", "api");
  if (existsSync(join(apiDir, "scripts"))) return { kind: "checkout", root, apiDir };
  try {
    const pkg = createRequire(join(resolveFrom, "package.json")).resolve(
      "@kitsuden/server/package.json"
    );
    return {
      kind: "package",
      root: resolve(resolveFrom),
      bin: join(dirname(pkg), "bin", "kitsuden-server.mjs"),
    };
  } catch {
    return null;
  }
}

/** `bun <args>` in `cwd`: how to run a server command where it is. */
export function serverInvocation(
  where: ServerLocation,
  command: ServerCommand,
  args: string[] = []
): { cwd: string; args: string[] } {
  if (where.kind === "checkout") {
    return { cwd: where.apiDir, args: ["run", `scripts/${SCRIPTS[command]}`, ...args] };
  }
  return { cwd: where.root, args: [where.bin, command, ...args] };
}

export const NO_SERVER =
  "No Kitsuden server here: run it in a Kitsuden checkout or in a project with @kitsuden/server installed.";
