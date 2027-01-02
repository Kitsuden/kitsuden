/**
 * A disposable Kitsuden for one eval attempt, and the agent's view of it
 * ============================================================================
 *
 * `kitsuden kon eval` does not mount a kon in a test: it starts the real server in lite mode
 * (an embedded PostgreSQL in a temporary folder), with the kon under test installed and
 * switched on, and talks to it the way an agent does: an agent identity with the case file's
 * scopes, its key, and MCP. What passes here passes for an agent connected to a real instance.
 *
 * NOTHING OF THE PROJECT IS TOUCHED
 *
 *   · The instance's root is the temporary folder: its database, its uploads and its logs
 *     are there, and the folder is removed when the run ends.
 *   · The server is started with an environment built here from a short allowlist, and Bun is
 *     told not to load any `.env`: no database URL, storage key or mail account of the
 *     project (or of this shell) can reach it. The only secrets passed on are a model
 *     provider's, and only for a run with a model.
 *
 * ONE DATABASE PER ATTEMPT, MIGRATED ONCE
 *
 * A template instance is migrated and given its administrator once; each attempt starts from
 * a copy of the template's data folder. The copy is of files at rest: the template server is
 * stopped first.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ServerLocation } from "../utils/server.js";

import type { Actor, CallResult, EvalEnv, Tool } from "./suite.js";

/** What of this shell the server may see. Everything else it needs is set explicitly. */
const PASSED_ON = [
  "PATH",
  "Path",
  "PATHEXT",
  "SystemRoot",
  "SYSTEMROOT",
  "windir",
  "ComSpec",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "BUN_INSTALL",
  "LANG",
  "LC_ALL",
];

/** A model provider's settings: passed on only for a run with a model. */
const MODEL_VARIABLES = [
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "OPENAI_MODEL",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_MODEL",
  "DEEPSEEK_API_KEY",
  "DEEPSEEK_MODEL",
  "OLLAMA_BASE_URL",
  "OLLAMA_MODEL",
  "KITSUDEN_LLM_PROVIDER",
  "KITSUDEN_LLM_MODEL",
  "KITSUDEN_MODEL_PRICES",
];

export interface KonSource {
  /** `kon-crm`. */
  id: string;
  /** Absolute folder of the kon (the one with `kon.json`). */
  dir: string;
}

export interface InstanceSecrets {
  authSecret: string;
  setupToken: string;
  adminEmail: string;
  adminPassword: string;
}

/** Generated for one run and never printed or written anywhere. */
export function newSecrets(): InstanceSecrets {
  return {
    authSecret: randomBytes(36).toString("base64"),
    setupToken: randomBytes(32).toString("base64url"),
    adminEmail: "eval-admin@example.com",
    adminPassword: randomBytes(18).toString("base64url"),
  };
}

/** The server's whole environment. `from` is this process's, read only through the allowlists. */
export function instanceEnv(o: {
  from: NodeJS.ProcessEnv;
  root: string;
  port: number;
  kons: KonSource[];
  secrets: InstanceSecrets;
  withModel: boolean;
}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of [...PASSED_ON, ...(o.withModel ? MODEL_VARIABLES : [])]) {
    const value = o.from[name];
    if (value !== undefined && value !== "") env[name] = value;
  }
  const origin = `http://127.0.0.1:${o.port}`;
  return {
    ...env,
    NODE_ENV: "development",
    HOST: "127.0.0.1",
    PORT: String(o.port),
    DATABASE_URL: "lite",
    KITSUDEN_LITE: "true",
    KITSUDEN_ROOT: o.root,
    KITSUDEN_LITE_DIR: join(o.root, "data"),
    BETTER_AUTH_SECRET: o.secrets.authSecret,
    BETTER_AUTH_URL: origin,
    ALLOWED_ORIGINS: origin,
    ADMIN_URL: origin,
    KITSUDEN_SETUP_TOKEN: o.secrets.setupToken,
    // Declared by path and switched on by name: the instance has these kons and no others.
    KITSUDEN_KONS: o.kons.map((k) => `${k.id}=${k.dir}`).join(","),
    KITSUDEN_ENABLE_KONS: o.kons.map((k) => k.id).join(","),
    // The runner is one client making many calls in a row; the agent's own quotas still apply.
    RATE_LIMIT_ENABLED: "false",
    // With a toolset on every connection the full tool list is always sent (no discovery mode).
    MCP_TOOLS_LIST_MAX_BYTES: "0",
  };
}

export function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const s = createServer();
    s.once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => done(port));
    });
  });
}

/** `bun` with its arguments, for each thing the server is asked to do, in each layout. */
export function serverCommand(
  where: ServerLocation,
  what: "migrate" | "start"
): { cwd: string; args: string[] } {
  // `--no-env-file`: Bun reads `.env` from its working directory, and a checkout's is not ours.
  if (where.kind === "checkout")
    return {
      cwd: where.apiDir,
      args: ["--no-env-file", "run", what === "migrate" ? "scripts/migrate.ts" : "src/index.ts"],
    };
  return {
    cwd: where.root,
    args:
      what === "migrate"
        ? ["--no-env-file", where.bin, "migrate", "--lite"]
        : ["--no-env-file", where.bin, "start", "--lite", "--no-panel"],
  };
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

function exited(child: ChildProcess): Promise<number | null> {
  return new Promise((done) => {
    if (child.exitCode !== null || child.signalCode !== null) return done(child.exitCode);
    child.once("exit", (code) => done(code));
  });
}

export class InstanceError extends Error {
  constructor(
    message: string,
    /** The last lines the server wrote, for the person reading the failure. */
    readonly log: string
  ) {
    super(message);
    this.name = "InstanceError";
  }
}

interface Running {
  child: ChildProcess;
  base: string;
  log: () => string;
  stop: () => Promise<void>;
}

function run(cwd: string, args: string[], env: Record<string, string>) {
  let log = "";
  // An array of arguments and no shell: a path with a space or a quote is one argument.
  const child = spawn("bun", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  const keep = (b: Buffer) => (log = (log + b.toString()).slice(-40000));
  child.stdout?.on("data", keep);
  child.stderr?.on("data", keep);
  // Without a listener a missing `bun` would be an unhandled error of this process.
  child.on("error", (err) => (log += `\n${err.message}`));
  return { child, log: () => log };
}

async function migrate(where: ServerLocation, env: Record<string, string>): Promise<void> {
  const cmd = serverCommand(where, "migrate");
  const { child, log } = run(cmd.cwd, cmd.args, env);
  const code = await exited(child);
  if (code !== 0) throw new InstanceError(`the migrations did not apply (exit ${code})`, log());
}

async function start(
  where: ServerLocation,
  env: Record<string, string>,
  timeoutMs: number
): Promise<Running> {
  const cmd = serverCommand(where, "start");
  const { child, log } = run(cmd.cwd, cmd.args, env);
  const base = `http://127.0.0.1:${env.PORT}`;
  const stop = async () => {
    child.kill();
    // PGlite holds its files open: the folder can only be copied or removed once it is gone.
    await exited(child);
  };
  const deadline = Date.now() + timeoutMs;
  while (child.exitCode === null && Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/live`, { signal: AbortSignal.timeout(3000) });
      if (res.ok) return { child, base, log, stop };
    } catch {
      // Not listening yet.
    }
    await sleep(400);
  }
  const why = child.exitCode !== null ? `exited with ${child.exitCode}` : "did not answer in time";
  await stop();
  throw new InstanceError(`the server ${why}`, log());
}

// ── HTTP as the administrator ────────────────────────────────────────────────

/** A person's session: the cookies of a sign-in, sent back on every request. */
class AdminSession {
  private cookies = new Map<string, string>();
  constructor(private readonly base: string) {}

  async request(
    method: string,
    path: string,
    body?: unknown
  ): Promise<{ status: number; body: unknown }> {
    const headers: Record<string, string> = {
      // better-auth and the API's own write check both want a trusted origin from a client
      // that sends cookies; this is the instance's own.
      origin: this.base,
      accept: "application/json",
    };
    if (this.cookies.size)
      headers.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(this.base + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(600_000),
    });
    for (const line of res.headers.getSetCookie()) {
      const pair = line.split(";", 1)[0]!;
      const eq = pair.indexOf("=");
      if (eq > 0) this.cookies.set(pair.slice(0, eq), pair.slice(eq + 1));
    }
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not JSON.
    }
    return { status: res.status, body: parsed };
  }

  /** The same, but anything other than a 2xx is an error that names the step. */
  async must(what: string, method: string, path: string, body?: unknown): Promise<unknown> {
    const res = await this.request(method, path, body);
    if (res.status < 200 || res.status >= 300)
      throw new Error(`${what}: ${method} ${path} answered ${res.status} ${brief(res.body)}`);
    return res.body;
  }
}

const brief = (v: unknown): string => {
  const text = typeof v === "string" ? v : (JSON.stringify(v) ?? "");
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
};

// ── MCP as an agent ──────────────────────────────────────────────────────────

interface RpcAnswer {
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: Record<string, unknown> };
}

/**
 * A tool call's answer over MCP → what the kon answered over HTTP. The operation's status and
 * body travel in `structuredContent`; a refusal by the MCP layer itself (a tool outside the
 * agent's group or scopes) is a JSON-RPC error and reads here as a 403 or 404.
 */
export function callResultOf(answer: RpcAnswer): CallResult {
  if (answer.error) {
    const code = String(answer.error.data?.code ?? "");
    const status = code.endsWith("FORBIDDEN") ? 403 : answer.error.code === -32602 ? 404 : 500;
    return {
      status,
      body: { error: answer.error.message, code: code || undefined },
      isError: true,
    };
  }
  const result = answer.result ?? {};
  const structured = result.structuredContent as Record<string, unknown> | undefined;
  const isError = result.isError === true;
  if (structured && typeof structured.status === "number") {
    // An operation's own answer: `data` is its body. A problem has no `data`: it is the body.
    const body = isError || !("data" in structured) ? structured : structured.data;
    return { status: structured.status, body, isError: isError || structured.status >= 400 };
  }
  const content = result.content as Array<{ text?: string }> | undefined;
  const text = content?.map((c) => c.text ?? "").join("\n") ?? "";
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Text, or a result too long to keep its structure.
  }
  return { status: isError ? 500 : 200, body, isError };
}

class McpSession {
  private id = 0;
  private session: string | null = null;
  constructor(
    private readonly base: string,
    private readonly key: string,
    private readonly toolset: string
  ) {}

  private async rpc(method: string, params?: unknown): Promise<RpcAnswer> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.key}`,
      "content-type": "application/json",
      accept: "application/json",
    };
    if (this.session) headers["mcp-session-id"] = this.session;
    const url = `${this.base}/api/mcp${this.session ? "" : `?toolset=${encodeURIComponent(this.toolset)}`}`;
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: ++this.id, method, params }),
      signal: AbortSignal.timeout(120_000),
    });
    this.session ??= res.headers.get("mcp-session-id");
    const text = await res.text();
    try {
      return JSON.parse(text) as RpcAnswer;
    } catch {
      return { error: { code: res.status, message: `MCP answered ${res.status}: ${brief(text)}` } };
    }
  }

  async open(): Promise<void> {
    const hello = await this.rpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "kitsuden-kon-eval", version: "1" },
    });
    if (hello.error)
      throw new Error(`MCP would not open (${this.toolset}): ${hello.error.message}`);
  }

  async tools(): Promise<Tool[]> {
    const list = await this.rpc("tools/list");
    if (list.error) throw new Error(`MCP tools/list: ${list.error.message}`);
    const tools = (list.result?.tools ?? []) as Array<Record<string, unknown>>;
    return tools.map((t) => ({
      name: String(t.name),
      description: String(t.description ?? ""),
      inputSchema: (t.inputSchema ?? {}) as Record<string, unknown>,
    }));
  }

  async call(name: string, args: Record<string, unknown>): Promise<CallResult> {
    return callResultOf(await this.rpc("tools/call", { name, arguments: args }));
  }
}

// ── The template and its copies ──────────────────────────────────────────────

export interface AgentSetup {
  /** The kon's short name: `crm`. */
  kon: string;
  toolset?: string;
  scopes: string[];
}

export interface EngineRun {
  answer: string;
  traceId: string | null;
  tokensIn: number;
  tokensOut: number;
  /** null: the model has no price, so its cost is not known. */
  costUsd: number | null;
  turns: number;
  provider?: string;
  model?: string;
  /** Set when the instance refused or failed the run: it is then not scored. */
  refused?: string;
  steps: unknown[];
}

/** An `EvalEnv` that can also have the instance's own Agent Engine answer a prompt as the agent. */
export interface InstanceEnv extends EvalEnv {
  /** The last lines the server wrote: what to read when a call fails in a way its answer does not explain. */
  serverLog(): string;
  runAgent(o: {
    prompt: string;
    system?: string;
    maxUsd?: number;
    maxTokens?: number;
    maxSteps?: number;
  }): Promise<EngineRun>;
}

export interface Template {
  /** A fresh instance from the template, with its agent connected. */
  attempt(setup: AgentSetup): Promise<InstanceEnv>;
  /** Removes the template and anything an attempt left behind. */
  dispose(): Promise<void>;
}

/**
 * Migrates one instance with the kons under test and creates its administrator, then stops
 * it. Slow (every migration of the core and of the kons): once per run.
 */
export async function createTemplate(o: {
  where: ServerLocation;
  kons: KonSource[];
  withModel: boolean;
  env?: NodeJS.ProcessEnv;
  bootTimeoutMs?: number;
}): Promise<Template> {
  const from = o.env ?? process.env;
  const timeout = o.bootTimeoutMs ?? 180_000;
  const secrets = newSecrets();
  const home = mkdtempSync(join(tmpdir(), "kitsuden-eval-"));
  const templateRoot = join(home, "template");
  mkdirSync(templateRoot, { recursive: true });
  const envOf = (root: string, port: number) =>
    instanceEnv({ from, root, port, kons: o.kons, secrets, withModel: o.withModel });
  const live = new Set<Running>();
  let n = 0;

  try {
    const env = envOf(templateRoot, await freePort());
    await migrate(o.where, env);
    const server = await start(o.where, env, timeout);
    try {
      const admin = new AdminSession(server.base);
      await admin.must("creating the administrator", "POST", "/api/system/setup", {
        name: "Eval Admin",
        email: secrets.adminEmail,
        password: secrets.adminPassword,
        setupToken: secrets.setupToken,
      });
    } catch (err) {
      throw new InstanceError((err as Error).message, server.log());
    } finally {
      await server.stop();
    }
  } catch (err) {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    throw err;
  }

  return {
    async attempt(setup) {
      const root = join(home, `attempt-${++n}`);
      mkdirSync(root, { recursive: true });
      cpSync(join(templateRoot, "data"), join(root, "data"), { recursive: true });
      // The template's lock names a process that is gone; a copy of it would only be taken over.
      rmSync(join(root, "data.lock"), { force: true });
      const server = await start(o.where, envOf(root, await freePort()), timeout);
      live.add(server);
      const close = async () => {
        live.delete(server);
        await server.stop();
        if (existsSync(root))
          rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
      };
      try {
        return await connect(server, secrets, setup, close);
      } catch (err) {
        const log = server.log();
        await close();
        throw new InstanceError((err as Error).message, log);
      }
    },
    async dispose() {
      for (const server of [...live]) await server.stop();
      rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    },
  };
}

async function connect(
  server: Running,
  secrets: InstanceSecrets,
  setup: AgentSetup,
  close: () => Promise<void>
): Promise<InstanceEnv> {
  const admin = new AdminSession(server.base);
  await admin.must("signing in", "POST", "/api/auth/sign-in/email", {
    email: secrets.adminEmail,
    password: secrets.adminPassword,
  });
  const toolset = setup.toolset ? `kon:${setup.kon}/${setup.toolset}` : `kon:${setup.kon}`;
  const newAgent = async (name: string, scopes: string[]) => {
    const made = (await admin.must(`creating the agent "${name}"`, "POST", "/api/admin/agents", {
      name,
      type: "custom",
      scopes,
      rateLimit: 100_000,
      expiresInDays: 1,
    })) as { data?: { agent?: { id?: string }; apiKey?: string } };
    const id = made.data?.agent?.id;
    const key = made.data?.apiKey;
    if (!id || !key) throw new Error(`creating the agent "${name}": no id or key in the answer`);
    return { id, key };
  };

  // Seeds and checks see the kon as its administrator would: every tool of the kon.
  const grader = await newAgent("eval-grader", ["mcp:connect", "admin"]);
  const asAdmin = new McpSession(server.base, grader.key, `kon:${setup.kon}`);
  await asAdmin.open();

  // The agent under test is granted the operations of its tool group ONE BY ONE, plus the case
  // file's scopes. Never the kon as a whole (`kon:crm:*`): that scope makes an agent the kon's
  // administrator, and what the kon hides from agents would not be hidden from this one.
  const group = new McpSession(server.base, grader.key, toolset);
  await group.open();
  const prefix = `${setup.kon}__`;
  const operations = (await group.tools())
    .filter((t) => t.name.startsWith(prefix))
    .map((t) => `kon:${setup.kon}:${t.name.slice(prefix.length)}`);
  if (!operations.length) throw new Error(`${toolset} offers no tool of ${setup.kon}`);
  const agent = await newAgent("eval-agent", [
    ...new Set(["mcp:connect", ...operations, ...setup.scopes]),
  ]);
  const asAgent = new McpSession(server.base, agent.key, toolset);
  await asAgent.open();
  const tools = await asAgent.tools();

  return {
    tools: tools.filter((t) => t.name.startsWith(`${setup.kon}__`)),
    async call(name: string, args: Record<string, unknown>, as: Actor) {
      return (as === "agent" ? asAgent : asAdmin).call(name, args);
    },
    close,
    serverLog: () => server.log(),
    async runAgent(run) {
      const caps: Record<string, number> = {};
      if (run.maxUsd !== undefined)
        caps.modelSpendUsdPerDay = Math.max(0.01, Number(run.maxUsd.toFixed(2)));
      if (run.maxTokens !== undefined)
        caps.modelTokensPerDay = Math.max(1, Math.floor(run.maxTokens));
      if (Object.keys(caps).length)
        await admin.must("setting the spend cap", "PUT", `/api/v1/agents/${agent.id}/quotas`, caps);
      await admin.must(
        "choosing the agent's tools",
        "PUT",
        `/api/v1/agents/${agent.id}/run-settings`,
        {
          toolset,
          maxSteps: run.maxSteps ?? 15,
          temperature: 0,
        }
      );
      if (run.system !== undefined)
        await admin.must("setting the system prompt", "PUT", `/api/admin/agents/${agent.id}`, {
          systemPrompt: run.system,
        });
      const res = await admin.request("POST", `/api/admin/agents/${agent.id}/chat`, {
        message: run.prompt,
        sessionId: `eval-${randomBytes(6).toString("hex")}`,
        enableMemory: false,
        enableBrainSearch: false,
      });
      const body = (res.body ?? {}) as Record<string, unknown>;
      const empty = {
        answer: "",
        traceId: null,
        tokensIn: 0,
        tokensOut: 0,
        costUsd: 0,
        turns: 0,
        steps: [],
      };
      if (res.status !== 200)
        return {
          ...empty,
          refused: `the run was refused (${res.status}): ${brief(body.detail ?? body.error ?? body)}`,
        };
      const traceId = typeof body.traceId === "string" ? body.traceId : null;
      const out: EngineRun = {
        ...empty,
        answer: String(body.response ?? ""),
        traceId,
        tokensIn: Number(body.tokensIn ?? 0),
        tokensOut: Number(body.tokensOut ?? 0),
        costUsd: null,
        provider: body.provider as string | undefined,
        model: body.model as string | undefined,
      };
      if (traceId) {
        const trace = await admin.request("GET", `/api/v1/traces/${traceId}?expand=steps`);
        const t = ((trace.body as { data?: unknown })?.data ?? trace.body ?? {}) as Record<
          string,
          unknown
        >;
        const steps = (t.steps ?? []) as Array<Record<string, unknown>>;
        out.steps = steps;
        out.turns = steps.filter((s) => s.stepType === "llm_call").length;
        const cost = t.estimatedCost;
        out.costUsd = cost === null || cost === undefined ? null : Number(cost);
        if (t.status === "error") out.refused = `the run failed: ${brief(t.errorMessage)}`;
      }
      return out;
    },
  };
}
