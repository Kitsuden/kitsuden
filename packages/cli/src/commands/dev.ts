/**
 * `kitsuden dev`: the development server, like Django's `runserver`.
 *
 *   · In a project with `@kitsuden/server` (`npm create kitsuden`): `kitsuden-server start
 *     --migrate` under `bun --watch`, so an edit to one of your kons (`kons/`) restarts it. With no
 *     DATABASE_URL (in the environment or `.env`) it runs in lite mode: an embedded PostgreSQL in
 *     `.kitsuden/data`, no Docker. Pending migrations are applied first, every time. When the
 *     server package ships the admin panel, the panel is opened in the browser once the server
 *     answers: its first screen creates the first administrator (`--no-open` skips that).
 *   · In a Kitsuden checkout: `pnpm dev` (API, panel and sites), or one of them with --api-only /
 *     --admin-only. The API gets DATABASE_URL=lite only when neither the environment nor
 *     `apps/api/.env` sets one.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import chalk from "chalk";

import { findProjectRoot } from "../utils/project.js";
import { openWithDefaultApp, spawnCommand } from "../utils/run-command.js";
import { locateServer, NO_SERVER } from "../utils/server.js";

interface DevOptions {
  port?: string;
  host?: string;
  apiOnly?: boolean;
  adminOnly?: boolean;
  /** commander's `--no-watch`. */
  watch?: boolean;
  /** commander's `--no-open`. */
  open?: boolean;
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

/**
 * Does the located `@kitsuden/server` ship the admin panel? `bin` is its
 * `bin/kitsuden-server.mjs`; the panel's build is `dist/panel` next to it (the server serves
 * it on its own origin). A package staged without one serves the API only.
 */
export function panelShipped(bin: string): boolean {
  return existsSync(join(dirname(bin), "..", "dist", "panel", "index.html"));
}

/**
 * Open the panel in the browser? Only when there is a panel to open and a person to see it:
 * a terminal on stdout (not a pipe, a log file or a process manager), no `CI`, and no
 * `--no-open`. An empty `CI` counts as unset, as in most tools.
 */
export function shouldOpenPanel(o: {
  panel: boolean;
  isTTY: boolean | undefined;
  env?: NodeJS.ProcessEnv;
  /** commander's `--no-open` gives `open: false`. */
  open?: boolean;
}): boolean {
  const env = o.env ?? process.env;
  return o.panel && o.open !== false && o.isTTY === true && !env.CI;
}

/**
 * The address on THIS machine where the started server answers, or null when it is not one.
 *
 * HOST and PORT come from the project's `.env`, and what they say is requested and opened in a
 * browser: the host is one of the names of this machine, never the file's text, and the port is
 * a number (`3000@example.com` in a URL is another site). `0.0.0.0` and `::` mean "every
 * address" to a server, and are not one a browser can open everywhere. `127.0.0.1` is written
 * `localhost`, as the server names its own origin: to a browser they are two.
 */
export function localAddress(host: string, port: string): string | null {
  const number = /^\d{1,5}$/.test(port.trim()) ? Number(port) : 0;
  if (number < 1 || number > 65_535) return null;
  switch (host.trim().toLowerCase()) {
    case "":
    case "localhost":
    case "127.0.0.1":
    case "0.0.0.0":
    case "::":
    case "[::]":
      return `http://localhost:${number}`;
    case "::1":
    case "[::1]":
      return `http://[::1]:${number}`;
    default:
      return null;
  }
}

/**
 * Waits until `GET url` answers 2xx: the server has migrated and is listening. Returns false
 * when `stopped()` says the server is gone (the child exited) or when `timeoutMs` passes. It
 * never throws and prints nothing: giving up only means the browser is not opened, and the
 * server's own output already says why it did not start.
 */
export async function waitUntilLive(
  url: string,
  o: {
    fetch?: (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean }>;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    stopped?: () => boolean;
    intervalMs?: number;
    timeoutMs?: number;
  } = {}
): Promise<boolean> {
  const doFetch = o.fetch ?? ((u, init) => fetch(u, init));
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const now = o.now ?? Date.now;
  const intervalMs = o.intervalMs ?? 500;
  const deadline = now() + (o.timeoutMs ?? 120_000);
  while (!o.stopped?.()) {
    try {
      // A request that hangs (the port is open, the server still starting) must not hold
      // the loop past its interval by much.
      const res = await doFetch(url, { signal: AbortSignal.timeout(3000) });
      if (res.ok) return true;
    } catch {
      // Connection refused: not listening yet.
    }
    if (now() + intervalMs > deadline) return false;
    await sleep(intervalMs);
  }
  return false;
}

/**
 * Once per CLI process. `bun --watch` restarts the SERVER inside the same child, so this
 * process, and this flag, outlive every restart: an edit to a kon does not open another tab.
 */
let panelOpened = false;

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
    const panel = panelShipped(where.bin);
    console.log(
      chalk.gray(
        panel
          ? `  Panel: ${base}/   its first screen creates the first administrator\n` +
              "  (without a browser: kitsuden createadmin)\n"
          : "  This @kitsuden/server has no admin panel. First administrator: kitsuden createadmin\n"
      )
    );
    const child = spawnCommand("bun", args, {
      cwd: where.root,
      stdio: "inherit",
      env: { ...process.env, PORT: port, HOST: host, NODE_ENV: "development" },
    });
    forward(child);
    // Bound to another address, the panel is not opened: its link is printed above.
    const local = localAddress(host, port);
    if (local && shouldOpenPanel({ panel, isTTY: process.stdout.isTTY, open: options.open })) {
      let exited = false;
      child.on("exit", () => (exited = true));
      void waitUntilLive(`${local}/live`, { stopped: () => exited }).then((live) => {
        if (!live || panelOpened) return;
        panelOpened = true;
        openWithDefaultApp(`${local}/`);
      });
    }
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
