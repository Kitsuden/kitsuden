/**
 * `kitsuden createadmin`: an administrator from the shell, like Django's `createsuperuser`.
 *
 * The work is the API's own script (`apps/api/scripts/create-admin.ts`), run with Bun where the
 * server is: a Kitsuden checkout (`apps/api`), or a project that installed `@kitsuden/server`
 * (`kitsuden-server createadmin`). The name and email can come as options; the password is typed,
 * hidden, or comes from KITSUDEN_ADMIN_PASSWORD, never from the command line.
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import chalk from "chalk";

import { findProjectRoot } from "../utils/project.js";
import { runCommandSync } from "../utils/run-command.js";

export interface CreateAdminOptions {
  name?: string;
  email?: string;
  /** commander's `--no-input`: `input` is false when it is given. */
  input?: boolean;
}

/** Where the server is, and how to run its create-admin script there. */
export function locateCreateAdmin(
  root: string,
  resolveFrom: string = root
): { cwd: string; args: string[] } | null {
  const apiDir = join(root, "apps", "api");
  if (existsSync(join(apiDir, "scripts", "create-admin.ts"))) {
    return { cwd: apiDir, args: ["run", "scripts/create-admin.ts"] };
  }
  try {
    const pkg = createRequire(join(resolveFrom, "package.json")).resolve(
      "@kitsuden/server/package.json"
    );
    return {
      cwd: resolveFrom,
      args: [join(dirname(pkg), "bin", "kitsuden-server.mjs"), "createadmin"],
    };
  } catch {
    return null;
  }
}

export async function createAdminCommand(options: CreateAdminOptions): Promise<void> {
  const root = await findProjectRoot();
  const target = locateCreateAdmin(root, process.cwd());
  if (!target) {
    console.error(
      chalk.red(
        "✗ No Kitsuden server here: run it in a Kitsuden checkout or in a project with @kitsuden/server installed."
      )
    );
    process.exit(1);
  }
  if (runCommandSync("bun", ["--version"], { stdio: "ignore" }) !== 0) {
    console.error(
      chalk.red("✗ createadmin runs the server's code, which needs Bun: https://bun.sh")
    );
    process.exit(1);
  }
  const args = [...target.args];
  if (options.name) args.push("--name", options.name);
  if (options.email) args.push("--email", options.email);
  if (options.input === false) args.push("--no-input");
  process.exit(runCommandSync("bun", args, { cwd: target.cwd, env: process.env }));
}
