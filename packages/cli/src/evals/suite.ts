/**
 * Kon evals: the case file, and how a case is run and graded
 * ============================================================================
 *
 * A kon author writes `evals/<name>.eval.json` next to `kon.json`: requests in plain words, the
 * reference solution with the kon's own tools, and how to tell that it was done. This file reads
 * that format and runs it against an ENVIRONMENT, which is all it knows about where the kon
 * runs. There are two:
 *
 *   · a disposable lite instance, reached over HTTP and MCP like any agent (`kitsuden kon eval`,
 *     commands/kon-eval.ts). Black box: no SQL.
 *   · the kon's router on PGlite inside a test run (the kons repository's
 *     `tests/evals/harness`). White box: SQL as the database owner.
 *
 * Both run the same cases, so a result does not depend on which one was at hand, with one
 * stated limit: a step or a check written in SQL needs an environment that has SQL, and a case
 * that uses one is reported as NOT RUN elsewhere, never as passed.
 *
 * THE TWO FREE BASELINES
 *
 *   oracle   runs the case's reference solution. It must pass: if it does not, the case or the
 *            kon is wrong, not the model.
 *   null     does nothing and answers nothing. It must fail: a case that a do-nothing agent
 *            passes measures nothing.
 *
 * A model run is the third runner, and the only one that costs money.
 *
 * No dependencies and nothing from the server: the kons repository imports this file from the
 * core checkout it is linked to.
 */

export type Actor = "agent" | "admin";

/** One tool call, or one SQL script where the environment has SQL. */
export interface Step {
  call?: string;
  args?: Record<string, unknown>;
  /** Who calls: the agent under test, or the instance's administrator. */
  as?: Actor;
  /** Names for values of the answer: `{ "dealId": "data[title=Acme renewal].id" }`. */
  save?: Record<string, string>;
  /** The status this call must answer with, when it is not a 2xx (a refusal that is expected). */
  status?: number;
  sql?: string;
}

/** One thing that must be true after the run. Its subject is a call, a query or the answer. */
export interface Check {
  call?: string;
  args?: Record<string, unknown>;
  as?: Actor;
  sql?: string;
  answer?: true;
  /** Where to look in the subject: a call's body, a query's rows. Not used with `answer`. */
  path?: string;
  status?: number;
  equals?: unknown;
  notEquals?: unknown;
  matches?: string;
  notMatches?: string;
  /** Flags of `matches` / `notMatches`. Default "i". */
  flags?: string;
  length?: number;
  exists?: boolean;
  /** What to print when it fails, instead of the generated sentence. */
  label?: string;
}

export interface EvalCase {
  id: string;
  prompt: string;
  /** Another of the kon's tool groups for this case, instead of the suite's. */
  toolset?: string;
  prepare?: Step[];
  oracle: Step[];
  /** What the reference solution answers, when the case is a question. */
  oracleAnswer?: string;
  expect: Check[];
}

export interface EvalSuite {
  /** The kon's short name, as in its tool names (`crm__…`). */
  kon: string;
  /** Name of the file without `.eval.json`. */
  name: string;
  /** One of the kon's tool groups (`mcpToolsets`); without it the agent gets every tool of the kon. */
  toolset?: string;
  /**
   * What the agent under test holds besides the operations of its tool group, which it is
   * granted one by one (`kon:crm:list-deals`…). Usually the kon's own permissions
   * (`crm:view`). Not `kon:<kon>:*` or `<kon>:*`: those make an agent the kon's administrator.
   */
  scopes: string[];
  /** Replaces the default system prompt of a model run. */
  system?: string;
  seed: Step[];
  cases: EvalCase[];
}

export interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface CallResult {
  status: number;
  body: unknown;
  isError: boolean;
}

/** Where a case runs. One per attempt: nothing is shared between attempts. */
export interface EvalEnv {
  tools: Tool[];
  call(name: string, args: Record<string, unknown>, as: Actor): Promise<CallResult>;
  /** As the database owner, outside the agent's access. Absent where there is no SQL. */
  sql?(query: string): Promise<Array<Record<string, unknown>>>;
  exec?(statements: string): Promise<void>;
  close(): Promise<void>;
}

export interface Grade {
  passed: boolean;
  failures: string[];
}

export type Vars = Record<string, unknown>;

// ── Reading a case file ──────────────────────────────────────────────────────

export class SuiteError extends Error {
  constructor(
    readonly file: string,
    readonly problems: string[]
  ) {
    super(`${file}:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "SuiteError";
  }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const STEP_KEYS = new Set(["call", "args", "as", "save", "status", "sql"]);
const CHECK_KEYS = new Set([
  "call",
  "args",
  "as",
  "sql",
  "answer",
  "path",
  "status",
  "equals",
  "notEquals",
  "matches",
  "notMatches",
  "flags",
  "length",
  "exists",
  "label",
]);
const ASSERTIONS = [
  "status",
  "equals",
  "notEquals",
  "matches",
  "notMatches",
  "length",
  "exists",
] as const;

function regexProblem(source: unknown, flags: unknown): string | null {
  if (typeof source !== "string") return "must be a string (a regular expression)";
  try {
    new RegExp(source, typeof flags === "string" ? flags : "i");
    return null;
  } catch (err) {
    return `is not a regular expression: ${(err as Error).message}`;
  }
}

function stepProblems(step: unknown, at: string, out: string[]): void {
  if (!isObject(step)) return void out.push(`${at}: must be an object`);
  for (const k of Object.keys(step)) if (!STEP_KEYS.has(k)) out.push(`${at}: unknown key "${k}"`);
  const hasCall = typeof step.call === "string" && step.call.length > 0;
  const hasSql = typeof step.sql === "string" && step.sql.length > 0;
  if (hasCall === hasSql) out.push(`${at}: needs exactly one of "call" and "sql"`);
  if (step.args !== undefined && !isObject(step.args)) out.push(`${at}.args: must be an object`);
  if (step.as !== undefined && step.as !== "agent" && step.as !== "admin")
    out.push(`${at}.as: must be "agent" or "admin"`);
  if (step.status !== undefined && !Number.isInteger(step.status))
    out.push(`${at}.status: must be a whole number`);
  if (step.save !== undefined) {
    if (!isObject(step.save)) out.push(`${at}.save: must be an object of name → path`);
    else
      for (const [name, path] of Object.entries(step.save)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) out.push(`${at}.save: "${name}" is not a name`);
        if (typeof path !== "string") out.push(`${at}.save.${name}: must be a path`);
      }
  }
  if (hasSql && (step.args !== undefined || step.as !== undefined || step.status !== undefined))
    out.push(`${at}: "args", "as" and "status" belong to a call, not to SQL`);
}

function checkProblems(check: unknown, at: string, out: string[]): void {
  if (!isObject(check)) return void out.push(`${at}: must be an object`);
  for (const k of Object.keys(check)) if (!CHECK_KEYS.has(k)) out.push(`${at}: unknown key "${k}"`);
  const subjects = [
    typeof check.call === "string" && check.call.length > 0,
    typeof check.sql === "string" && check.sql.length > 0,
    check.answer === true,
  ].filter(Boolean).length;
  if (subjects !== 1) out.push(`${at}: needs exactly one of "call", "sql" and "answer": true`);
  if (!ASSERTIONS.some((a) => check[a] !== undefined))
    out.push(`${at}: asserts nothing (one of ${ASSERTIONS.join(", ")})`);
  if (check.answer === true) {
    for (const k of ["path", "status", "length", "exists", "args", "as"])
      if (check[k] !== undefined) out.push(`${at}: "${k}" does not apply to the answer`);
  }
  if (check.sql !== undefined && check.status !== undefined)
    out.push(`${at}: "status" does not apply to SQL`);
  if (check.path !== undefined && typeof check.path !== "string")
    out.push(`${at}.path: must be a string`);
  for (const k of ["matches", "notMatches"] as const) {
    if (check[k] === undefined) continue;
    const problem = regexProblem(check[k], check.flags);
    if (problem) out.push(`${at}.${k}: ${problem}`);
  }
  if (check.length !== undefined && !(Number.isInteger(check.length) && Number(check.length) >= 0))
    out.push(`${at}.length: must be a whole number`);
  if (check.exists !== undefined && typeof check.exists !== "boolean")
    out.push(`${at}.exists: must be true or false`);
  if (check.as !== undefined && check.as !== "agent" && check.as !== "admin")
    out.push(`${at}.as: must be "agent" or "admin"`);
}

function steps(value: unknown, at: string, out: string[], required = false): Step[] {
  if (value === undefined && !required) return [];
  if (!Array.isArray(value)) {
    out.push(`${at}: must be a list of steps`);
    return [];
  }
  value.forEach((s, i) => stepProblems(s, `${at}[${i}]`, out));
  return value as Step[];
}

/** Reads one case file. Every problem of the file is reported at once. */
export function parseSuite(raw: unknown, file: string, name: string): EvalSuite {
  const out: string[] = [];
  if (!isObject(raw)) throw new SuiteError(file, ["must be a JSON object"]);
  const known = new Set(["$schema", "kon", "toolset", "scopes", "system", "seed", "cases"]);
  for (const k of Object.keys(raw)) if (!known.has(k)) out.push(`unknown key "${k}"`);

  if (typeof raw.kon !== "string" || !/^[a-z][a-z0-9-]*$/.test(raw.kon))
    out.push(`"kon": the kon's short name, as in its tool names ("crm")`);
  if (raw.toolset !== undefined && (typeof raw.toolset !== "string" || !raw.toolset))
    out.push(`"toolset": must be the name of one of the kon's tool groups`);
  if (raw.system !== undefined && typeof raw.system !== "string")
    out.push(`"system": must be a string`);
  const scopes = raw.scopes;
  if (!Array.isArray(scopes) || scopes.some((s) => typeof s !== "string" || !s))
    out.push(`"scopes": the list of scopes the agent under test has (may be empty)`);
  else if (typeof raw.kon === "string") {
    const whole = [`${raw.kon}:*`, `kon:${raw.kon}:*`, "admin", "admin:*"];
    for (const s of scopes as string[])
      if (whole.includes(s))
        out.push(
          `"scopes": "${s}" makes the agent the kon's administrator; it already gets the operations of its tool group one by one`
        );
  }

  const seed = steps(raw.seed, "seed", out);
  const cases: EvalCase[] = [];
  if (!Array.isArray(raw.cases) || raw.cases.length === 0) out.push(`"cases": needs at least one`);
  else {
    const seen = new Set<string>();
    raw.cases.forEach((c, i) => {
      const at = `cases[${i}]`;
      if (!isObject(c)) return void out.push(`${at}: must be an object`);
      const allowed = new Set([
        "id",
        "prompt",
        "toolset",
        "prepare",
        "oracle",
        "oracleAnswer",
        "expect",
      ]);
      for (const k of Object.keys(c)) if (!allowed.has(k)) out.push(`${at}: unknown key "${k}"`);
      if (typeof c.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(c.id))
        out.push(`${at}.id: lowercase letters, digits and hyphens`);
      else if (seen.has(c.id)) out.push(`${at}.id: "${c.id}" is used twice`);
      else seen.add(c.id);
      if (typeof c.prompt !== "string" || !c.prompt.trim())
        out.push(`${at}.prompt: what the user asks, in plain words`);
      if (c.toolset !== undefined && (typeof c.toolset !== "string" || !c.toolset))
        out.push(`${at}.toolset: must be the name of one of the kon's tool groups`);
      if (c.oracleAnswer !== undefined && typeof c.oracleAnswer !== "string")
        out.push(`${at}.oracleAnswer: must be a string`);
      const prepare = steps(c.prepare, `${at}.prepare`, out);
      const oracle = steps(c.oracle, `${at}.oracle`, out, true);
      if (!Array.isArray(c.expect) || c.expect.length === 0)
        out.push(`${at}.expect: needs at least one check`);
      else c.expect.forEach((k, j) => checkProblems(k, `${at}.expect[${j}]`, out));
      cases.push({
        id: String(c.id),
        prompt: String(c.prompt ?? ""),
        toolset: (c.toolset as string | undefined) ?? (raw.toolset as string | undefined),
        prepare,
        oracle,
        oracleAnswer: c.oracleAnswer as string | undefined,
        expect: (Array.isArray(c.expect) ? c.expect : []) as Check[],
      });
    });
  }
  if (out.length) throw new SuiteError(file, out);
  return {
    kon: raw.kon as string,
    name,
    toolset: raw.toolset as string | undefined,
    scopes: scopes as string[],
    system: raw.system as string | undefined,
    seed,
    cases,
  };
}

/** Does this case (with the suite's seed) need an environment that has SQL? */
export function needsSql(suite: EvalSuite, c: EvalCase): boolean {
  return (
    suite.seed.some((s) => s.sql !== undefined) ||
    (c.prepare ?? []).some((s) => s.sql !== undefined) ||
    c.oracle.some((s) => s.sql !== undefined) ||
    c.expect.some((k) => k.sql !== undefined)
  );
}

// ── Values: `{{name}}` and paths ─────────────────────────────────────────────

/**
 * `data[0].id`, `data[title=Acme renewal].id`, `[0].stage_id`. A selector in brackets is an
 * index, or `field=value` for the first element of a list whose field reads so (compared as
 * text). A path that leads nowhere is `undefined`, never an error: a check then says so.
 */
export function pick(value: unknown, path: string): unknown {
  let at: unknown = value;
  const parts = path.match(/[^.[\]]+|\[[^\]]*\]/g) ?? [];
  for (const part of parts) {
    if (at === undefined || at === null) return undefined;
    if (part.startsWith("[")) {
      const inner = part.slice(1, -1);
      if (!Array.isArray(at)) return undefined;
      if (/^-?\d+$/.test(inner)) at = at.at(Number(inner));
      else {
        const eq = inner.indexOf("=");
        if (eq < 1) return undefined;
        const field = inner.slice(0, eq);
        const wanted = inner.slice(eq + 1);
        at = at.find((e) => isObject(e) && String(e[field]) === wanted);
      }
    } else at = isObject(at) ? at[part] : undefined;
  }
  return at;
}

export class UnknownVariable extends Error {}

/**
 * Puts saved values into a step's arguments. A string that is only `{{name}}` becomes the value
 * itself (a number stays a number); inside a longer string it is written as text.
 */
export function fill<T>(value: T, vars: Vars): T {
  if (typeof value === "string") {
    const whole = /^\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}$/.exec(value);
    if (whole) {
      if (!(whole[1]! in vars)) throw new UnknownVariable(`{{${whole[1]}}} was never saved`);
      return vars[whole[1]!] as T;
    }
    return value.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (_m, name: string) => {
      if (!(name in vars)) throw new UnknownVariable(`{{${name}}} was never saved`);
      const v = vars[name];
      return typeof v === "string" ? v : JSON.stringify(v);
    }) as T;
  }
  if (Array.isArray(value)) return value.map((v) => fill(v, vars)) as T;
  if (isObject(value))
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, vars)])) as T;
  return value;
}

// ── Running steps ────────────────────────────────────────────────────────────

export class StepFailed extends Error {}
export class SqlNotAvailable extends Error {
  constructor() {
    super("this case uses SQL, and this environment has none");
  }
}

const brief = (v: unknown): string => {
  // A string is written in quotes: "2" and 2 are different answers, and the message must show which.
  const text = JSON.stringify(v) ?? String(v);
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
};

/** Runs steps in order. `saved` values go into `vars`, which later steps and checks read. */
export async function runSteps(
  env: EvalEnv,
  list: Step[],
  vars: Vars,
  defaultActor: Actor,
  what: string
): Promise<void> {
  for (const [i, step] of list.entries()) {
    const at = `${what}[${i}]`;
    if (step.sql !== undefined) {
      if (!env.exec) throw new SqlNotAvailable();
      await env.exec(fill(step.sql, vars));
      continue;
    }
    const name = step.call!;
    const result = await env.call(name, fill(step.args ?? {}, vars), step.as ?? defaultActor);
    const ok = step.status !== undefined ? result.status === step.status : !result.isError;
    if (!ok)
      throw new StepFailed(
        `${at} ${name} answered ${result.status}` +
          (step.status !== undefined ? ` (expected ${step.status})` : "") +
          `: ${brief(result.body)}`
      );
    for (const [key, path] of Object.entries(step.save ?? {})) {
      // A path may name a saved value: `data[key={{stageId}}].count`.
      const value = pick(result.body, fill(path, vars));
      if (value === undefined)
        throw new StepFailed(`${at} ${name}: nothing at "${path}" to save as ${key}`);
      vars[key] = value;
    }
  }
}

// ── Grading ──────────────────────────────────────────────────────────────────

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => same(a[k], b[k]));
  }
  return false;
}

const asText = (v: unknown): string =>
  typeof v === "string" ? v : v === undefined ? "" : (JSON.stringify(v) ?? "");

function assert(check: Check, subject: string, value: unknown, status: number | null): string[] {
  const out: string[] = [];
  const say = (generated: string) => out.push(check.label ?? generated);
  const where = check.path ? `${subject} at "${check.path}"` : subject;
  if (check.status !== undefined && status !== check.status)
    say(`${subject} answered ${status}, expected ${check.status}`);
  if (check.exists !== undefined) {
    const there = value !== undefined && value !== null;
    if (there !== check.exists)
      say(`${where} ${there ? `is ${brief(value)}, expected nothing` : "is missing"}`);
  }
  if (check.equals !== undefined && !same(value, check.equals))
    say(`${where} is ${brief(value)}, expected ${brief(check.equals)}`);
  if (check.notEquals !== undefined && same(value, check.notEquals))
    say(`${where} is ${brief(value)}, which it must not be`);
  if (check.length !== undefined) {
    const n = Array.isArray(value) ? value.length : typeof value === "string" ? value.length : null;
    if (n !== check.length)
      say(`${where} has ${n === null ? "no length" : n}, expected ${check.length}`);
  }
  const flags = check.flags ?? "i";
  if (check.matches !== undefined && !new RegExp(check.matches, flags).test(asText(value)))
    say(`${where} is ${brief(value)}, which does not match /${check.matches}/${flags}`);
  if (check.notMatches !== undefined && new RegExp(check.notMatches, flags).test(asText(value)))
    say(`${where} is ${brief(value)}, which matches /${check.notMatches}/${flags}`);
  return out;
}

/** Every check is run, so a failed case says everything that is wrong with it. */
export async function grade(
  env: EvalEnv,
  checks: Check[],
  vars: Vars,
  answer: string
): Promise<Grade> {
  const failures: string[] = [];
  for (const check of checks) {
    if (check.answer) {
      failures.push(...assert(check, "the answer", answer, null));
    } else if (check.sql !== undefined) {
      if (!env.sql) throw new SqlNotAvailable();
      const rows = await env.sql(fill(check.sql, vars));
      const value = check.path ? pick(rows, check.path) : rows;
      failures.push(...assert(fill(check, vars), "the query", value, null));
    } else {
      const name = check.call!;
      const result = await env.call(name, fill(check.args ?? {}, vars), check.as ?? "admin");
      // A check that does not ask for a status expects the call itself to work.
      if (check.status === undefined && result.isError) {
        failures.push(check.label ?? `${name} answered ${result.status}: ${brief(result.body)}`);
        continue;
      }
      const value = check.path ? pick(result.body, check.path) : result.body;
      failures.push(...assert(fill(check, vars), name, value, result.status));
    }
  }
  return { passed: failures.length === 0, failures };
}

// ── One attempt ──────────────────────────────────────────────────────────────

/** What a model run gives back. `spend` is whatever the runner knows; all of it is optional. */
export interface AgentRun {
  answer: string;
  /** False when the result must not count (another model answered, the run was cut short…). */
  scored?: boolean;
  note?: string;
  turns?: number;
  tokensIn?: number;
  tokensOut?: number;
  costUsd?: number | null;
  trace?: unknown;
}

export type Runner =
  | { kind: "oracle" }
  | { kind: "null" }
  | {
      kind: "agent";
      name: string;
      run: (env: EvalEnv, suite: EvalSuite, c: EvalCase) => Promise<AgentRun>;
    };

export type Outcome =
  /** The attempt ran and was graded. */
  | "pass"
  | "fail"
  /** It could not be graded: the seed, the reference solution or the environment broke. */
  | "error"
  /** It needs what this environment lacks (SQL). */
  | "not-run";

export interface Attempt {
  suite: string;
  caseId: string;
  runner: string;
  outcome: Outcome;
  failures: string[];
  answer: string;
  ms: number;
  run?: AgentRun;
}

/**
 * One case, once, in its own environment: seed, prepare, the runner, then the checks.
 * Never throws: what went wrong is the attempt's outcome.
 */
export async function runAttempt(
  makeEnv: (suite: EvalSuite, c: EvalCase) => Promise<EvalEnv>,
  suite: EvalSuite,
  c: EvalCase,
  runner: Runner,
  hasSql: boolean
): Promise<Attempt> {
  const started = Date.now();
  const name = runner.kind === "agent" ? runner.name : runner.kind;
  const base = { suite: suite.name, caseId: c.id, runner: name, answer: "" };
  const done = (outcome: Outcome, failures: string[], more: Partial<Attempt> = {}): Attempt => ({
    ...base,
    outcome,
    failures,
    ms: Date.now() - started,
    ...more,
  });
  if (!hasSql && needsSql(suite, c))
    return done("not-run", ["uses SQL: run it with the internal harness"]);

  let env: EvalEnv;
  try {
    env = await makeEnv(suite, c);
  } catch (err) {
    return done("error", [`the environment did not start: ${(err as Error).message}`]);
  }
  try {
    const vars: Vars = {};
    await runSteps(env, suite.seed, vars, "admin", "seed");
    await runSteps(env, c.prepare ?? [], vars, "admin", "prepare");
    let answer = "";
    let run: AgentRun | undefined;
    if (runner.kind === "oracle") {
      await runSteps(env, c.oracle, vars, "agent", "oracle");
      answer = fill(c.oracleAnswer ?? "", vars);
    } else if (runner.kind === "agent") {
      run = await runner.run(env, suite, c);
      answer = run.answer;
    }
    const result = await grade(env, c.expect, vars, answer);
    return done(result.passed ? "pass" : "fail", result.failures, { answer, run });
  } catch (err) {
    if (err instanceof SqlNotAvailable) return done("not-run", [err.message]);
    return done("error", [(err as Error).message]);
  } finally {
    await env.close().catch(() => {});
  }
}

// ── What a run of baselines means ────────────────────────────────────────────

export interface BaselineProblem {
  suite: string;
  caseId: string;
  problem: string;
}

/**
 * The oracle must pass every case and the null agent must pass none. Anything else is a defect
 * of the case file (or of the kon), and is what `kitsuden kon eval` exits non-zero for.
 */
export function baselineProblems(attempts: Attempt[]): BaselineProblem[] {
  const out: BaselineProblem[] = [];
  for (const a of attempts) {
    const at = { suite: a.suite, caseId: a.caseId };
    if (a.runner === "oracle" && a.outcome !== "pass" && a.outcome !== "not-run")
      out.push({
        ...at,
        problem: `the reference solution does not pass: ${a.failures.join("; ")}`,
      });
    if (a.runner === "null" && a.outcome === "pass")
      out.push({ ...at, problem: "an agent that does nothing passes it: it measures nothing" });
    if (a.runner === "null" && a.outcome === "error")
      out.push({ ...at, problem: `it could not be graded: ${a.failures.join("; ")}` });
  }
  return out;
}

export interface Summary {
  runner: string;
  cases: number;
  passed: number;
  failed: number;
  errors: number;
  notRun: number;
  /** Attempts whose result does not count (a model run that was not scored). */
  unscored: number;
  tokensIn: number;
  tokensOut: number;
  /** null when at least one attempt has no known cost. */
  costUsd: number | null;
}

export function summarize(attempts: Attempt[]): Summary[] {
  const by = new Map<string, Attempt[]>();
  for (const a of attempts) by.set(a.runner, [...(by.get(a.runner) ?? []), a]);
  return [...by.entries()].map(([runner, list]) => {
    const scored = list.filter((a) => a.run?.scored !== false);
    const runs = list.map((a) => a.run).filter((r): r is AgentRun => Boolean(r));
    const unknownCost = runs.some((r) => r.costUsd === null || r.costUsd === undefined);
    return {
      runner,
      cases: list.length,
      passed: scored.filter((a) => a.outcome === "pass").length,
      failed: scored.filter((a) => a.outcome === "fail").length,
      errors: scored.filter((a) => a.outcome === "error").length,
      notRun: scored.filter((a) => a.outcome === "not-run").length,
      unscored: list.length - scored.length,
      tokensIn: runs.reduce((n, r) => n + (r.tokensIn ?? 0), 0),
      tokensOut: runs.reduce((n, r) => n + (r.tokensOut ?? 0), 0),
      costUsd:
        runs.length === 0 ? 0 : unknownCost ? null : runs.reduce((n, r) => n + r.costUsd!, 0),
    };
  });
}
