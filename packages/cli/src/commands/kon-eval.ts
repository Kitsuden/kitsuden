/**
 * `kitsuden kon eval <kon>`: does an agent get this kon's work done with its tools?
 * ============================================================================
 *
 * A kon ships case files next to its `kon.json` (`evals/<name>.eval.json`; the format is in
 * evals/suite.ts and docs/kons/evals.md). This command runs them.
 *
 *   kitsuden kon eval crm                    the two free baselines, against a disposable instance
 *   kitsuden kon eval crm --case move-deal   only some cases
 *   kitsuden kon eval crm --harness internal in a kons repository: its own test harness (has SQL)
 *   kitsuden kon eval crm --model --yes --max-usd 2
 *                                            also have a model do each case; it spends money
 *
 * WHAT IT EXITS WITH
 *
 * 0 when every case's reference solution passes and no case passes with an agent that does
 * nothing; 1 otherwise, or when nothing could be run. A model's result never changes the exit
 * code: it is a measurement, written to the results file, not a test.
 *
 * A MODEL RUN NEEDS THREE THINGS SAID
 *
 * `--model` asks for it, `--yes` accepts that it spends money, and `--max-usd` (or
 * `--max-tokens`) says how much at most. The cap is enforced by the instance itself, as the
 * agent's spend cap: the run that crosses it is the last one, and the cases left are reported
 * as not run. A model without a price cannot be capped in dollars; cap it in tokens.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import chalk from "chalk";

import { createTemplate, InstanceError, type KonSource, type Template } from "../evals/instance.js";
import {
  baselineProblems,
  parseSuite,
  runAttempt,
  summarize,
  SuiteError,
  type Attempt,
  type EvalCase,
  type EvalSuite,
  type Runner,
} from "../evals/suite.js";
import {
  dependenciesOf,
  findRoot,
  konIdOf,
  readKonsFile,
  readManifest,
  shortName,
} from "../kons/installation.js";
import { locateServer, NO_SERVER, type ServerLocation } from "../utils/server.js";

export const SUFFIX = ".eval.json";

export interface KonEvalOptions {
  root?: string;
  dir?: string;
  case?: string[];
  file?: string[];
  harness?: string;
  model?: boolean;
  yes?: boolean;
  maxUsd?: string;
  maxTokens?: string;
  repeats?: string;
  out?: string;
  json?: boolean;
}

/**
 * Where a kon's folder is, looking where the server itself looks: the entry's `path` in
 * `kitsuden.kons.json`, `packages/kons/<id>`, `kons/<id>` (a kons repository), then the
 * package in node_modules. `near` is tried first for a dependency: next to the kon that needs it.
 */
export function konDirOf(root: string, id: string, near?: string): string | null {
  const candidates: string[] = [];
  if (near) candidates.push(join(dirname(near), id));
  let declared: { path?: string; package?: string } | undefined;
  try {
    declared = (readKonsFile(root).kons as Record<string, { path?: string; package?: string }>)[id];
  } catch {
    // No kons file here (a kons repository has none).
  }
  if (declared?.path)
    candidates.push(isAbsolute(declared.path) ? declared.path : resolve(root, declared.path));
  candidates.push(join(root, "packages", "kons", id), join(root, "kons", id));
  for (const dir of candidates) if (existsSync(join(dir, "kon.json"))) return resolve(dir);
  const require = createRequire(join(root, "package.json"));
  for (const name of [declared?.package, `@kitsuden/${id}`, id]) {
    if (!name) continue;
    try {
      return dirname(require.resolve(`${name}/kon.json`));
    } catch {
      // Not installed under this name.
    }
  }
  return null;
}

/** The kon and every kon it needs, each with its folder. Throws with the name of one not found. */
export function konSources(root: string, id: string, dir: string): KonSource[] {
  const out = new Map<string, KonSource>([[id, { id, dir }]]);
  const queue = [{ id, dir }];
  while (queue.length) {
    const at = queue.shift()!;
    const manifest = readManifest(at.dir);
    if (!manifest) throw new Error(`${at.dir} has no readable kon.json`);
    for (const dep of dependenciesOf(at.dir, manifest)) {
      if (out.has(dep)) continue;
      const depDir = konDirOf(root, dep, at.dir);
      if (!depDir) throw new Error(`${at.id} needs ${dep}, which is not installed here`);
      out.set(dep, { id: dep, dir: depDir });
      queue.push({ id: dep, dir: depDir });
    }
  }
  return [...out.values()];
}

/** Reads `<dir>/evals/*.eval.json`. Every bad file is reported, not only the first. */
export function readSuites(dir: string, short: string, only: string[] = []): EvalSuite[] {
  const folder = join(dir, "evals");
  if (!existsSync(folder)) return [];
  const suites: EvalSuite[] = [];
  const problems: string[] = [];
  for (const name of readdirSync(folder)
    .filter((f) => f.endsWith(SUFFIX))
    .sort()) {
    const stem = name.slice(0, -SUFFIX.length);
    if (only.length && !only.includes(stem)) continue;
    try {
      const suite = parseSuite(JSON.parse(readFileSync(join(folder, name), "utf8")), name, stem);
      if (suite.kon !== short)
        throw new SuiteError(name, [`"kon" is "${suite.kon}", but this kon is "${short}"`]);
      suites.push(suite);
    } catch (err) {
      problems.push(err instanceof SuiteError ? err.message : `${name}: ${(err as Error).message}`);
    }
  }
  if (problems.length) throw new Error(problems.join("\n"));
  return suites;
}

const MARK: Record<Attempt["outcome"], string> = {
  pass: "pass",
  fail: "FAIL",
  error: "ERROR",
  "not-run": "not run",
};

/** The table a person reads: one line per case and runner, then what is wrong, then totals. */
export function report(attempts: Attempt[], nameWidth = 0): string {
  const lines: string[] = [];
  const width = Math.max(4, nameWidth, ...attempts.map((a) => `${a.suite}/${a.caseId}`.length));
  // An agent that does nothing is MEANT to fail: say so, or the table reads as a list of defects.
  const mark = (a: Attempt) =>
    a.runner !== "null"
      ? MARK[a.outcome]
      : a.outcome === "fail"
        ? "fails, as it must"
        : a.outcome === "pass"
          ? "PASSES: the case measures nothing"
          : MARK[a.outcome];
  for (const a of attempts) {
    const spend = a.run
      ? `  ${a.run.tokensIn ?? 0}+${a.run.tokensOut ?? 0} tokens` +
        (a.run.costUsd === null || a.run.costUsd === undefined
          ? ", cost unknown"
          : `, $${a.run.costUsd.toFixed(4)}`) +
        (a.run.scored === false ? "  (not scored)" : "")
      : "";
    lines.push(
      `  ${`${a.suite}/${a.caseId}`.padEnd(width)}  ${a.runner.padEnd(6)}  ${mark(a).padEnd(17)}  ${(a.ms / 1000).toFixed(1)}s${spend}`
    );
    // The null agent is expected to fail: its failures are the checks doing their job.
    if (a.outcome !== "pass" && a.runner !== "null")
      for (const f of a.failures) lines.push(`      ${f}`);
    if (a.run?.note) lines.push(`      ${a.run.note}`);
  }
  lines.push("");
  for (const s of summarize(attempts)) {
    const parts = [`${s.passed}/${s.cases - s.notRun - s.unscored} pass`];
    if (s.errors) parts.push(`${s.errors} could not be graded`);
    if (s.notRun) parts.push(`${s.notRun} not run`);
    if (s.unscored) parts.push(`${s.unscored} not scored`);
    if (s.tokensIn || s.tokensOut)
      parts.push(
        `${s.tokensIn}+${s.tokensOut} tokens`,
        s.costUsd === null ? "cost unknown" : `$${s.costUsd.toFixed(4)}`
      );
    lines.push(`  ${s.runner}: ${parts.join(", ")}`);
  }
  return lines.join("\n");
}

function fail(message: string): never {
  console.error(chalk.red(`✗ ${message}`));
  process.exit(1);
}

/** A kons repository has no server of its own: the checkout it is linked to has. */
function serverFor(root: string): ServerLocation | null {
  return (
    locateServer(root) ??
    (existsSync(join(root, ".kitsuden")) ? locateServer(join(root, ".kitsuden")) : null)
  );
}

function internalHarness(root: string, id: string, o: KonEvalOptions): never {
  const test = join(root, "tests", "evals", "baselines.test.ts");
  if (!existsSync(test))
    fail(
      "--harness internal runs a kons repository's own test harness (tests/evals), and this folder has none.\n" +
        "  Without it, the cases run against a disposable instance: drop --harness."
    );
  if (o.model)
    fail(
      "With --harness internal a model run is the repository's own: see tests/evals/model.test.ts."
    );
  const env = { ...process.env, KON_EVAL_KONS: id, KON_EVAL_CASES: (o.case ?? []).join(",") };
  const r = spawnSync("pnpm", ["exec", "vitest", "run", relative(root, test).replace(/\\/g, "/")], {
    cwd: root,
    env,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  process.exit(r.status ?? 1);
}

export async function konEvalCommand(name: string, o: KonEvalOptions): Promise<void> {
  const root = resolve(o.root ?? findRoot(process.cwd()) ?? process.cwd());
  const id = konIdOf(name);
  const short = shortName(id);
  const harness = o.harness ?? "lite";
  if (harness !== "lite" && harness !== "internal")
    fail(`--harness is "lite" or "internal", not "${harness}"`);
  if (harness === "internal") internalHarness(root, id, o);

  const dir = o.dir ? resolve(o.dir) : konDirOf(root, id);
  if (!dir || !existsSync(join(dir, "kon.json")))
    fail(`${id} is not installed here. Install it, or point at its folder with --dir.`);

  let suites: EvalSuite[];
  try {
    suites = readSuites(dir, short, o.file);
  } catch (err) {
    fail(`${id} has a case file that cannot be read:\n${(err as Error).message}`);
  }
  if (!suites.length)
    fail(
      `${id} has no case files (${join(dir, "evals")}${"/*"}${SUFFIX}). docs/kons/evals.md shows how to write one.`
    );

  const wanted = new Set(o.case ?? []);
  const work: Array<{ suite: EvalSuite; c: EvalCase }> = [];
  for (const suite of suites)
    for (const c of suite.cases) if (!wanted.size || wanted.has(c.id)) work.push({ suite, c });
  if (!work.length) fail(`No case is named ${[...wanted].join(", ")}.`);

  const number = (text: string | undefined, flag: string): number | undefined => {
    if (text === undefined) return undefined;
    const n = Number(text);
    if (!Number.isFinite(n) || n <= 0) fail(`${flag} must be a number above zero`);
    return n;
  };
  const maxUsd = number(o.maxUsd, "--max-usd");
  const maxTokens = number(o.maxTokens, "--max-tokens");
  const repeats = Math.floor(number(o.repeats, "--repeats") ?? 1);
  if (o.model) {
    if (!o.yes) fail("A model run spends money on your provider's account. Say so with --yes.");
    if (maxUsd === undefined && maxTokens === undefined)
      fail(
        "A model run needs a cap: --max-usd <dollars> or --max-tokens <tokens> for the whole run."
      );
  }

  const where = serverFor(root);
  if (!where) fail(NO_SERVER);
  let kons: KonSource[];
  try {
    kons = konSources(root, id, dir);
  } catch (err) {
    fail((err as Error).message);
  }

  const say = (line: string) => !o.json && console.log(line);
  say(
    chalk.cyan(`⚡ ${id}: ${work.length} case(s), in a disposable instance`) +
      chalk.gray(" (migrating it once…)")
  );

  let template: Template;
  try {
    template = await createTemplate({ where, kons, withModel: Boolean(o.model) });
  } catch (err) {
    const log =
      err instanceof InstanceError && err.log
        ? `\n${chalk.gray(err.log.trim().split("\n").slice(-25).join("\n"))}`
        : "";
    fail(`The instance did not start: ${(err as Error).message}${log}`);
  }
  // Ctrl+C must not leave a server and a temporary database behind.
  let stopping = false;
  const interrupt = () => {
    if (stopping) return;
    stopping = true;
    void template.dispose().finally(() => process.exit(130));
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);

  const attempts: Attempt[] = [];
  const nameWidth = Math.max(...work.map((w) => `${w.suite.name}/${w.c.id}`.length));
  try {
    const makeEnv = (suite: EvalSuite, c: EvalCase) =>
      template.attempt({ kon: suite.kon, toolset: c.toolset, scopes: suite.scopes });
    const one = async (suite: EvalSuite, c: EvalCase, runner: Runner) => {
      const a = await runAttempt(makeEnv, suite, c, runner, false);
      attempts.push(a);
      say(report([a], nameWidth).split("\n").slice(0, -2).join("\n"));
      return a;
    };

    for (const { suite, c } of work) {
      await one(suite, c, { kind: "oracle" });
      await one(suite, c, { kind: "null" });
    }

    if (o.model) {
      let usd = 0;
      let tokens = 0;
      let unknownCost = false;
      const left = () => ({
        usd: maxUsd === undefined ? undefined : maxUsd - usd,
        tokens: maxTokens === undefined ? undefined : maxTokens - tokens,
      });
      const spent = () => {
        const l = left();
        return (l.usd !== undefined && l.usd < 0.01) || (l.tokens !== undefined && l.tokens < 1);
      };
      for (let n = 1; n <= repeats; n++) {
        for (const { suite, c } of work) {
          if (spent()) {
            attempts.push({
              suite: suite.name,
              caseId: c.id,
              runner: "model",
              outcome: "not-run",
              failures: ["the cap of this run was reached"],
              answer: "",
              ms: 0,
            });
            continue;
          }
          await one(suite, c, {
            kind: "agent",
            name: "model",
            run: async (env) => {
              const l = left();
              const r = await (env as Awaited<ReturnType<Template["attempt"]>>).runAgent({
                prompt: c.prompt,
                system: suite.system,
                maxUsd: l.usd,
                maxTokens: l.tokens,
              });
              tokens += r.tokensIn + r.tokensOut;
              if (r.costUsd === null) unknownCost = true;
              else usd += r.costUsd;
              return {
                answer: r.answer,
                scored: !r.refused,
                note: r.refused ?? (r.model ? `${r.provider}/${r.model}` : undefined),
                turns: r.turns,
                tokensIn: r.tokensIn,
                tokensOut: r.tokensOut,
                costUsd: r.costUsd,
                trace: { traceId: r.traceId, steps: r.steps },
              };
            },
          });
        }
      }
      if (unknownCost && maxUsd !== undefined)
        say(
          chalk.yellow(
            "  ! a model without a price was used: its cost is unknown and --max-usd could not count it"
          )
        );
    }
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
    await template.dispose();
  }

  const problems = baselineProblems(attempts);
  const ran = attempts.filter((a) => a.runner === "oracle" && a.outcome !== "not-run").length;
  const result = {
    kon: id,
    at: new Date().toISOString(),
    summary: summarize(attempts),
    problems,
    attempts,
  };
  const outDir = resolve(o.out ?? join(root, ".kitsuden", "evals"));
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `${id}-${result.at.replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, JSON.stringify(result, null, 2));

  if (o.json)
    console.log(
      JSON.stringify(
        {
          ...result,
          attempts: attempts.map(({ run, ...a }) => ({
            ...a,
            run: run && { ...run, trace: undefined },
          })),
          file,
        },
        null,
        2
      )
    );
  else {
    console.log(`\n${report(attempts).split("\n").slice(-summarize(attempts).length).join("\n")}`);
    for (const p of problems) console.log(chalk.red(`  ✗ ${p.suite}/${p.caseId}: ${p.problem}`));
    const skipped = attempts.filter((a) => a.runner === "oracle" && a.outcome === "not-run").length;
    if (skipped)
      console.log(
        chalk.yellow(
          `  ! ${skipped} case(s) use SQL and were not run here: --harness internal runs them in a kons repository`
        )
      );
    console.log(chalk.gray(`  results: ${file}`));
  }
  if (!ran) fail("No case could be run here.");
  process.exit(problems.length ? 1 : 0);
}
