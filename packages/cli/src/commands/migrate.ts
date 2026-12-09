/**
 * `kitsuden migrate`: the server's own migration runner, like Django's `migrate`.
 *
 *   kitsuden migrate                   apply what is pending: the core, then the active kons
 *   kitsuden migrate --status          applied and pending, touching nothing
 *   kitsuden migrate --dry-run         what would run
 *   kitsuden migrate --kon kon-wiki    also an installed kon that is not active yet
 *   kitsuden migrate --baseline        an existing database: record without running
 *
 * It runs `apps/api/scripts/migrate.ts` in a checkout, or `kitsuden-server migrate` in a project
 * with `@kitsuden/server`: one runner, one history table, the same DDL role. The SQL files
 * `kitsuden makemigrations` writes are what it applies.
 *
 * The CLI used to carry a second runner with its own `_migrations` table and `.ts` migrations
 * that nothing generated; a database migrated with both had two histories that disagreed.
 */
import chalk from "chalk";

import { findProjectRoot } from "../utils/project.js";
import { runCommandSync } from "../utils/run-command.js";
import { locateServer, NO_SERVER, serverInvocation } from "../utils/server.js";

export interface MigrateOptions {
  status?: boolean;
  dryRun?: boolean;
  baseline?: boolean;
  kon?: string[];
  allKons?: boolean;
}

/** The runner's flags for these options. */
export function migrateArgs(options: MigrateOptions): string[] {
  const args: string[] = [];
  if (options.status) args.push("--status");
  if (options.dryRun) args.push("--dry-run");
  if (options.baseline) args.push("--baseline");
  if (options.allKons) args.push("--all-kons");
  for (const kon of options.kon ?? []) args.push("--kon", kon);
  return args;
}

export async function migrateCommand(options: MigrateOptions): Promise<void> {
  const root = await findProjectRoot();
  const where = locateServer(root, process.cwd());
  if (!where) {
    console.error(chalk.red(`✗ ${NO_SERVER}`));
    process.exit(1);
  }
  const run = serverInvocation(where, "migrate", migrateArgs(options));
  process.exit(runCommandSync("bun", run.args, { cwd: run.cwd, env: process.env }));
}
