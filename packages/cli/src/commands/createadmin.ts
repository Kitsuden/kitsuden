/**
 * `kitsuden createadmin`: an administrator from the shell, like Django's `createsuperuser`.
 *
 * The work is the API's own script (`apps/api/scripts/create-admin.ts`), run with Bun where the
 * server is: a Kitsuden checkout (`apps/api`), or a project that installed `@kitsuden/server`
 * (`kitsuden-server createadmin`). The name and email can come as options; the password is typed,
 * hidden, or comes from KITSUDEN_ADMIN_PASSWORD, never from the command line.
 */
import chalk from "chalk";

import { findProjectRoot } from "../utils/project.js";
import { runCommandSync } from "../utils/run-command.js";
import { locateServer, NO_SERVER, serverInvocation } from "../utils/server.js";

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
  const where = locateServer(root, resolveFrom);
  return where ? serverInvocation(where, "createadmin") : null;
}

export async function createAdminCommand(options: CreateAdminOptions): Promise<void> {
  const root = await findProjectRoot();
  const target = locateCreateAdmin(root, process.cwd());
  if (!target) {
    console.error(chalk.red(`✗ ${NO_SERVER}`));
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
