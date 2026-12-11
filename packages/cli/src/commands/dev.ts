/**
 * `kitsuden dev`: the development server, like Django's `runserver`.
 *
 *   · In a project with `@kitsuden/server` (`npm create kitsuden`): `kitsuden-server start
 *     --migrate` under `bun --watch`, so an edit to one of your kons (`kons/`) restarts it. With no
 *     DATABASE_URL (in the environment or `.env`) it runs in lite mode: an embedded PostgreSQL in
 *     `.kitsuden/data`, no Docker. Pending migrations are applied first, every time.
 *   · In a Kitsuden checkout: `pnpm dev` (API, panel and sites), or one of them with --api-only /
 *     --admin-only. The API gets DATABASE_URL=lite only when neither the environment nor
 *     `apps/api/.env` sets one.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import chalk from "chalk";

import { findProjectRoot } from "../utils/project.js";
import { spawnCommand } from "../utils/run-command.js";
import { locateServer, NO_SERVER } from "../utils/server.js";

interface DevOptions {
  port?: string;
  host?: string;
  apiOnly?: boolean;
  adminOnly?: boolean;
  /** commander's `--no-watch`. */
  watch?: boolean;
}

/** A value of a `.env` file, or undefined. Callers never print a secret one. */
export function envFileValue(file: string, key: string): string | undefined {
  if (!existsSync(file)) return undefined;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/);
    if (m?.[1] === key) return m[2].replace(/^["']|["']$/g, "").trim() || undefined;
  }
  return undefined;
}

/** Lite unless a database is configured: in the environment, or in one of these `.env` files. */
export function wantsLite(envFiles: string[], env: NodeJS.ProcessEnv = process.env): boolean {
  const fromEnv = env.DATABASE_URL?.trim();
  if (fromEnv) return fromEnv === "lite";
  // Only compared with "lite": a real URL (with its password) is never printed.
  for (const file of envFiles) {
    const value = envFileValue(file, "DATABASE_URL");
    if (value) return value === "lite";
  }
  return true;
}

function forward(child: ReturnType<typeof spawnCommand>): void {
  const stop = () => child.kill("SIGINT");
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  child.on("exit", (code) => process.exit(code ?? 0));
}

export async function devCommand(options: DevOptions): Promise<void> {
  const root = await findProjectRoot();
  const where = locateServer(root, process.cwd());
  if (!where) {
    console.error(chalk.red(`✗ ${NO_SERVER}`));
    process.exit(1);
  }
  // The flag, else the environment, else the project's .env, else 3000.
  const dotenv = join(where.kind === "package" ? where.root : where.apiDir, ".env");
  const port = options.port ?? process.env.PORT ?? envFileValue(dotenv, "PORT") ?? "3000";
  const host = options.host ?? process.env.HOST ?? envFileValue(dotenv, "HOST") ?? "localhost";

  if (where.kind === "package") {
    const lite = wantsLite([join(where.root, ".env")]);
    const args = [
      ...(options.watch === false ? [] : ["--watch"]),
      where.bin,
      "start",
      "--migrate",
      ...(lite ? ["--lite"] : []),
    ];
    const base = `http://${host}:${port}`;
    console.log(
      chalk.blue(`\nKitsuden on ${base}`) +
        chalk.gray(lite ? "  (lite: embedded PostgreSQL in .kitsuden/data)" : "  (DATABASE_URL)")
    );
    console.log(chalk.gray(`  Agents: ${base}/llms.txt   MCP: ${base}/api/mcp`));
    console.log(chalk.gray("  First administrator: kitsuden createadmin\n"));
    forward(
      spawnCommand("bun", args, {
        cwd: where.root,
        stdio: "inherit",
        env: { ...process.env, PORT: port, HOST: host, NODE_ENV: "development" },
      })
    );
    return;
  }

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: port,
    HOST: host,
    NODE_ENV: "development",
  };
  if (wantsLite([join(where.apiDir, ".env"), join(root, ".env")])) {
    env.DATABASE_URL = "lite";
    env.KITSUDEN_LITE = "true";
    console.log(chalk.gray("No DATABASE_URL: the API runs in lite mode (embedded PostgreSQL)."));
  }
  const args = options.apiOnly
    ? ["--filter", "@kitsuden/api", "dev"]
    : options.adminOnly
      ? ["--filter", "@kitsuden/admin", "dev"]
      : ["dev"];
  console.log(chalk.blue(`\n→ pnpm ${args.join(" ")}\n`));
  forward(spawnCommand("pnpm", args, { cwd: root, stdio: "inherit", env }));
}
