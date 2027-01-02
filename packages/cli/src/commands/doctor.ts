/**
 * `kitsuden doctor`: what this machine and this checkout still need, one line each.
 *
 *   machine   Node, git, Docker and its Compose v2 plugin, free disk
 *   checkout  .env, the active grimoire and whether its kons are installed
 *
 * Run in a project from `kitsuden init --template <grimoire>`, it reads that project's
 * .env and takes the checkout from its kitsuden.project.json; a kon counts as installed
 * there when KITSUDEN_KONS points at a folder with its kon.json.
 *   API       whether it answers, and each part /api/health reports
 *
 * It never prints a value from `.env`: only key names, and the two values it needs
 * to do its job (the API URL, with any user and password masked, and the active
 * grimoire's id). `--report` prints the same checks as a block to paste in an issue.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statfsSync } from "node:fs";
import { arch, platform, release } from "node:os";
import path from "node:path";

export type CheckStatus = "ok" | "warn" | "fail" | "skip";

export interface Check {
  group: "machine" | "checkout" | "api";
  name: string;
  status: CheckStatus;
  /** What was found. Never a secret. */
  detail: string;
  /** What to do about it, when it is not ok. */
  fix?: string;
}

export interface DoctorOptions {
  apiUrl?: string;
  report?: boolean;
  json?: boolean;
}

const MIN_NODE: [number, number] = [22, 12];
const MIN_DOCKER_MAJOR = 24;
/** Building the images needs several GB; under this, a build can fill the disk. */
const MIN_FREE_GB = 10;

// ═══════════════════════════════════════════════════════════════════════════
// HELPERS (pure, exported for the tests)
// ═══════════════════════════════════════════════════════════════════════════

/** `KEY=value` lines of an env file. Comments and blank lines are skipped. */
export function parseEnv(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    out.set(m[1], m[2].replace(/^(['"])(.*)\1$/, "$2"));
  }
  return out;
}

/**
 * The kons KITSUDEN_KONS gives a folder for (`shop=../kons/kon-shop`), by kon id.
 * Same reading as the API's `parseEnvKons`: a value with a slash is a path.
 */
export function konPaths(value: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const chunk of value.split(/[,\s]+/)) {
    const equal = chunk.indexOf("=");
    if (equal <= 0) continue;
    const name = chunk.slice(0, equal).replace(/^@kitsuden\//, "");
    const origin = chunk.slice(equal + 1);
    if (!/[\\/]/.test(origin) || origin.startsWith("@")) continue;
    out.set(name.startsWith("kon-") ? name : `kon-${name}`, origin);
  }
  return out;
}

/** A URL with its user and password replaced, so it can be printed. */
export function maskUrl(value: string): string {
  try {
    const u = new URL(value);
    if (u.username || u.password) {
      u.username = "***";
      u.password = "";
    }
    return u.toString().replace(/\/$/, "");
  } catch {
    return "(not a URL)";
  }
}

export function versionAtLeast(found: string, min: [number, number]): boolean {
  const m = /(\d+)\.(\d+)/.exec(found);
  if (!m) return false;
  const [major, minor] = [Number(m[1]), Number(m[2])];
  return major > min[0] || (major === min[0] && minor >= min[1]);
}

/** The one line a person reads first: what is missing, or that nothing is. */
export function summaryLine(checks: Check[]): string {
  const fails = checks.filter((c) => c.status === "fail");
  const warns = checks.filter((c) => c.status === "warn");
  if (fails.length === 0 && warns.length === 0) return "Everything Kitsuden needs is here.";
  const parts: string[] = [];
  if (fails.length) parts.push(`missing: ${fails.map((c) => c.name).join(", ")}`);
  if (warns.length) parts.push(`check: ${warns.map((c) => c.name).join(", ")}`);
  return parts.join(" · ");
}

/**
 * Text that stays inside one Markdown table cell: the backslash first (so that a `\` at the
 * end cannot swallow the `\` before a pipe), then the pipes; a line break would end the row.
 */
export function tableCell(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

/** The block to paste when asking for help. Same checks, no colours, no secrets. */
export function formatReport(checks: Check[], cliVersion: string): string {
  const lines = [
    "### kitsuden doctor",
    "",
    `- CLI ${cliVersion} · Node ${process.versions.node} · ${platform()} ${release()} ${arch()}`,
    `- ${summaryLine(checks)}`,
    "",
    "| Group | Check | Status | Found |",
    "| --- | --- | --- | --- |",
    ...checks.map((c) => `| ${c.group} | ${c.name} | ${c.status} | ${tableCell(c.detail)} |`),
  ];
  return lines.join("\n");
}

// ═══════════════════════════════════════════════════════════════════════════
// CHECKS
// ═══════════════════════════════════════════════════════════════════════════

const RUN_TIMEOUT_MS = 15_000;

/** `timedOut`: the command exists but did not answer, as Docker does while it starts. */
function run(cmd: string, args: string[]): { ok: boolean; out: string; timedOut: boolean } {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    timeout: RUN_TIMEOUT_MS,
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
  });
  const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim(), timedOut };
}

/** A Docker command that did not answer in time: a warning to retry, not a missing install. */
function dockerSlow(name: string): Check {
  return {
    group: "machine",
    name,
    status: "warn",
    detail: `did not answer in ${RUN_TIMEOUT_MS / 1000} s`,
    fix: "Docker may still be starting. Run this again in a minute.",
  };
}

function machineChecks(root: string): Check[] {
  const checks: Check[] = [];

  const node = process.versions.node;
  checks.push(
    versionAtLeast(node, MIN_NODE)
      ? { group: "machine", name: "node", status: "ok", detail: node }
      : {
          group: "machine",
          name: "node",
          status: "fail",
          detail: node,
          fix: `Install Node ${MIN_NODE.join(".")} or newer.`,
        }
  );

  const git = run("git", ["--version"]);
  checks.push(
    git.ok
      ? {
          group: "machine",
          name: "git",
          status: "ok",
          detail: git.out.replace(/^git version /, ""),
        }
      : {
          group: "machine",
          name: "git",
          status: "warn",
          detail: "not found",
          fix: "Install git to clone Kitsuden and add kons.",
        }
  );

  const docker = run("docker", ["version", "--format", "{{.Server.Version}}"]);
  if (docker.ok && docker.out) {
    const major = Number(/^(\d+)/.exec(docker.out)?.[1] ?? 0);
    checks.push(
      major >= MIN_DOCKER_MAJOR
        ? { group: "machine", name: "docker", status: "ok", detail: docker.out }
        : {
            group: "machine",
            name: "docker",
            status: "fail",
            detail: docker.out,
            fix: `Update Docker Engine to ${MIN_DOCKER_MAJOR} or newer.`,
          }
    );
  } else if (docker.timedOut) {
    checks.push(dockerSlow("docker"));
  } else {
    const client = run("docker", ["--version"]);
    checks.push({
      group: "machine",
      name: "docker",
      status: "fail",
      detail: client.ok ? "installed, but the engine is not running" : "not found",
      fix: client.ok
        ? "Start Docker Desktop (or the Docker service) and run this again."
        : "Install Docker Engine 24+ or Docker Desktop.",
    });
  }

  const compose = run("docker", ["compose", "version", "--short"]);
  checks.push(
    compose.ok
      ? { group: "machine", name: "docker compose", status: "ok", detail: compose.out }
      : compose.timedOut
        ? dockerSlow("docker compose")
        : {
            group: "machine",
            name: "docker compose",
            status: "fail",
            detail: "the Compose v2 plugin is missing",
            fix: "Install the Docker Compose v2 plugin (`docker compose`, not `docker-compose`).",
          }
  );

  try {
    const fs = statfsSync(root);
    const freeGb = (fs.bavail * fs.bsize) / 1024 ** 3;
    const detail = `${freeGb.toFixed(1)} GB free`;
    checks.push(
      freeGb >= MIN_FREE_GB
        ? { group: "machine", name: "disk", status: "ok", detail }
        : {
            group: "machine",
            name: "disk",
            status: "warn",
            detail,
            fix: `Building the images needs several GB. Free at least ${MIN_FREE_GB} GB first: a full disk can stop Docker and every container with it.`,
          }
    );
  } catch {
    checks.push({ group: "machine", name: "disk", status: "skip", detail: "could not be read" });
  }

  return checks;
}

function checkoutChecks(root: string, env: Map<string, string> | null, inProject = false): Check[] {
  const checks: Check[] = [];
  const isCheckout = existsSync(path.join(root, "packages", "grimoires"));

  if (!env) {
    checks.push({
      group: "checkout",
      name: ".env",
      status: isCheckout ? "fail" : "skip",
      detail: isCheckout ? "missing" : "not in a Kitsuden checkout",
      fix: isCheckout
        ? "Run ./install.sh (Windows: install.ps1): it writes .env with generated secrets."
        : undefined,
    });
    return checks;
  }

  checks.push({ group: "checkout", name: ".env", status: "ok", detail: `${env.size} keys` });

  const grimoire = env.get("KITSUDEN_ACTIVE_GRIMOIRE") || process.env.KITSUDEN_ACTIVE_GRIMOIRE;
  if (!grimoire) {
    checks.push({ group: "checkout", name: "grimoire", status: "skip", detail: "none active" });
    return checks;
  }
  if (!/^[a-z0-9-]+$/.test(grimoire)) {
    checks.push({
      group: "checkout",
      name: "grimoire",
      status: "fail",
      detail: "KITSUDEN_ACTIVE_GRIMOIRE is not a grimoire id",
      fix: "Use the id from the grimoire's grimoire.json, such as grimoire-commerce.",
    });
    return checks;
  }

  // The same order as the API (lib/installed-kons.ts): the folder KITSUDEN_GRIMOIRES_DIR
  // names, otherwise the installed ones. The core ships no grimoire.
  const named = (
    env.get("KITSUDEN_GRIMOIRES_DIR") ||
    process.env.KITSUDEN_GRIMOIRES_DIR ||
    ""
  ).trim();
  const grimoiresDir = named ? path.resolve(root, named) : path.join(root, "packages", "grimoires");
  const manifestPath = path.join(grimoiresDir, grimoire, "grimoire.json");
  if (!existsSync(manifestPath)) {
    checks.push({
      group: "checkout",
      name: "grimoire",
      status: "fail",
      detail: `${grimoire} is not in ${named ? "KITSUDEN_GRIMOIRES_DIR" : "packages/grimoires"}`,
      fix: named
        ? "Point KITSUDEN_GRIMOIRES_DIR at the grimoires/ folder of a kitsuden-kons checkout that has it."
        : "Grimoires live in the kons repository: set KITSUDEN_GRIMOIRES_DIR to its grimoires/ folder.",
    });
    return checks;
  }

  let kons: string[] = [];
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { kons?: string[] };
    kons = Array.isArray(manifest.kons) ? manifest.kons : [];
  } catch {
    checks.push({
      group: "checkout",
      name: "grimoire",
      status: "fail",
      detail: `${grimoire}/grimoire.json is not valid JSON`,
    });
    return checks;
  }

  const fromEnv = konPaths(env.get("KITSUDEN_KONS") ?? process.env.KITSUDEN_KONS ?? "");
  const installed = (id: string) =>
    existsSync(path.join(root, "packages", "kons", id)) ||
    existsSync(path.join(root, "packages", "core", id.replace(/^kon-/, ""))) ||
    (fromEnv.has(id) && existsSync(path.join(path.resolve(root, fromEnv.get(id)!), "kon.json")));
  const missing = kons.filter((k) => !installed(k));
  checks.push(
    missing.length === 0
      ? {
          group: "checkout",
          name: "grimoire",
          status: "ok",
          detail: `${grimoire}: ${kons.length} kons installed`,
        }
      : {
          group: "checkout",
          name: "grimoire",
          status: "fail",
          detail: `${grimoire} needs ${missing.join(", ")}`,
          fix: inProject
            ? "Run node scripts/kitsuden.mjs setup: it points KITSUDEN_KONS at them."
            : `Install them: kitsuden kon add ${missing.join(" ")}`,
        }
  );

  return checks;
}

async function apiChecks(apiUrl: string): Promise<Check[]> {
  const shown = maskUrl(apiUrl);
  let res: Response;
  try {
    res = await fetch(new URL("/api/health", apiUrl), { signal: AbortSignal.timeout(5_000) });
  } catch {
    return [
      {
        group: "api",
        name: "api",
        status: "fail",
        detail: `${shown} does not answer`,
        fix: "Start it (docker compose up -d, or ./install.sh) or pass --api-url with the right address.",
      },
    ];
  }

  let body: { status?: string; checks?: Record<string, { status?: string }> } = {};
  try {
    body = (await res.json()) as typeof body;
  } catch {
    // not JSON: reported below by its status alone
  }

  const checks: Check[] = [
    {
      group: "api",
      name: "api",
      status: res.ok && body.status === "ok" ? "ok" : res.ok ? "warn" : "fail",
      detail: `${shown} answered ${res.status}${body.status ? ` (${body.status})` : ""}`,
    },
  ];

  for (const [part, c] of Object.entries(body.checks ?? {})) {
    const s = c?.status;
    checks.push({
      group: "api",
      name: part,
      status: s === "ok" ? "ok" : s === "warning" ? "warn" : "fail",
      detail: s ?? "no status",
      fix:
        s === "ok" ? undefined : `See ${shown}/api/health and the API log (kitsuden logs -s api).`,
    });
  }

  return checks;
}

// ═══════════════════════════════════════════════════════════════════════════
// COMMAND
// ═══════════════════════════════════════════════════════════════════════════

function readEnv(root: string): Map<string, string> | null {
  const file = path.join(root, ".env");
  if (!existsSync(file)) return null;
  try {
    return parseEnv(readFileSync(file, "utf8"));
  } catch {
    return new Map();
  }
}

function cliVersion(): string {
  try {
    const pkg = JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8")
    ) as { version?: string };
    return pkg.version ?? "unknown";
  } catch {
    return "unknown";
  }
}

/** The checkout a template project names in kitsuden.project.json, or `root` itself. */
function checkoutOf(root: string): string {
  const file = path.join(root, "kitsuden.project.json");
  if (!existsSync(file)) return root;
  try {
    const project = JSON.parse(readFileSync(file, "utf8")) as { kitsuden?: unknown };
    return typeof project.kitsuden === "string" ? path.resolve(root, project.kitsuden) : root;
  } catch {
    return root;
  }
}

export async function runDoctor(root: string, options: DoctorOptions = {}): Promise<Check[]> {
  const env = readEnv(root);
  const checkout = checkoutOf(root);
  const port = env?.get("API_PORT");
  const apiUrl =
    options.apiUrl ||
    process.env.KITSUDEN_API_URL ||
    env?.get("KITSUDEN_API_URL") ||
    `http://localhost:${port && /^\d+$/.test(port) ? port : "3000"}`;

  return [
    ...machineChecks(root),
    ...checkoutChecks(checkout, env, checkout !== root),
    ...(await apiChecks(apiUrl)),
  ];
}

const MARK: Record<CheckStatus, string> = { ok: "ok  ", warn: "warn", fail: "FAIL", skip: "--  " };

export async function doctorCommand(options: DoctorOptions = {}) {
  const checks = await runDoctor(process.cwd(), options);
  const failed = checks.some((c) => c.status === "fail");

  if (options.json) {
    console.log(JSON.stringify({ summary: summaryLine(checks), checks }, null, 2));
  } else if (options.report) {
    console.log(formatReport(checks, cliVersion()));
  } else {
    let group = "";
    for (const c of checks) {
      if (c.group !== group) {
        group = c.group;
        console.log(`\n${group}`);
      }
      console.log(`  ${MARK[c.status]}  ${c.name.padEnd(16)} ${c.detail}`);
      if (c.fix) console.log(`        ${c.fix}`);
    }
    console.log(`\n${summaryLine(checks)}`);
    if (failed || checks.some((c) => c.status === "warn")) {
      console.log("To ask for help, paste the output of: kitsuden doctor --report");
    }
  }

  process.exitCode = failed ? 1 : 0;
}
