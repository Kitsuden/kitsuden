/**
 * `kitsuden kon eval`: the case file format, how a case is run and graded, and what the
 * command derives from a project. The instance itself (a real server) is not started here.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { konDirOf, konSources, readSuites, report } from "../dist/commands/kon-eval.js";
import { callResultOf, instanceEnv, newSecrets, serverCommand } from "../dist/evals/instance.js";
import {
  baselineProblems,
  fill,
  grade,
  needsSql,
  parseSuite,
  pick,
  runAttempt,
  summarize,
  SuiteError,
} from "../dist/evals/suite.js";

const SUITE = {
  kon: "shop",
  toolset: "sales",
  scopes: ["shop:view"],
  seed: [
    { call: "shop__create-item", args: { body: { name: "Tea" } }, save: { itemId: "data.id" } },
  ],
  cases: [
    {
      id: "rename",
      prompt: "Rename Tea to Green tea.",
      oracle: [
        { call: "shop__rename-item", args: { id: "{{itemId}}", body: { name: "Green tea" } } },
      ],
      expect: [
        {
          call: "shop__get-item",
          args: { id: "{{itemId}}" },
          path: "data.name",
          equals: "Green tea",
        },
      ],
    },
    {
      id: "how-many",
      prompt: "How many items are there?",
      oracle: [{ call: "shop__list-items", save: { first: "data[0].name" } }],
      oracleAnswer: "There is 1 item: {{first}}.",
      expect: [{ answer: true, matches: "\\b(1|one)\\b" }],
    },
  ],
};
const parsed = () => parseSuite(structuredClone(SUITE), "shop.eval.json", "shop");

/** A tiny shop in memory, behind the same interface as an instance or the internal harness. */
function shopEnv({ withSql = false } = {}) {
  const items = new Map();
  let n = 0;
  const calls = [];
  const env = {
    tools: [{ name: "shop__list-items", description: "Lists items", inputSchema: {} }],
    calls,
    async call(name, args, as) {
      calls.push({ name, as });
      if (name === "shop__create-item") {
        if (as !== "admin") return { status: 403, body: { error: "Forbidden" }, isError: true };
        const id = `i${++n}`;
        items.set(id, { id, name: args.body.name });
        return { status: 201, body: { data: items.get(id) }, isError: false };
      }
      if (name === "shop__rename-item") {
        items.get(args.id).name = args.body.name;
        return { status: 200, body: { data: items.get(args.id) }, isError: false };
      }
      if (name === "shop__get-item") {
        const item = items.get(args.id);
        return item
          ? { status: 200, body: { data: item }, isError: false }
          : { status: 404, body: { error: "Not found" }, isError: true };
      }
      if (name === "shop__list-items")
        return { status: 200, body: { data: [...items.values()] }, isError: false };
      return { status: 404, body: { error: `Unknown tool ${name}` }, isError: true };
    },
    async close() {
      env.closed = true;
    },
  };
  if (withSql) {
    env.sql = async () => [...items.values()];
    env.exec = async () => {};
  }
  return env;
}

test("a case file is read, and each case inherits the suite's tool group", () => {
  const suite = parsed();
  assert.equal(suite.name, "shop");
  assert.deepEqual(
    suite.cases.map((c) => [c.id, c.toolset]),
    [
      ["rename", "sales"],
      ["how-many", "sales"],
    ]
  );
});

test("every problem of a case file is reported at once", () => {
  const bad = {
    kon: "Shop",
    scopes: "all",
    extra: 1,
    cases: [
      { id: "A", prompt: "", oracle: [{ call: "x", sql: "y" }], expect: [{ call: "x" }] },
      { id: "a", prompt: "p", oracle: [], expect: [{ answer: true, matches: "(" }] },
      { id: "a", prompt: "p", oracle: [], expect: [{ answer: true, path: "x", equals: 1 }] },
    ],
  };
  assert.throws(
    () => parseSuite(bad, "bad.eval.json", "bad"),
    (err) => {
      assert.ok(err instanceof SuiteError);
      const all = err.problems.join("\n");
      for (const part of [
        'unknown key "extra"',
        '"kon"',
        '"scopes"',
        "cases[0].id",
        "cases[0].prompt",
        'exactly one of "call" and "sql"',
        "asserts nothing",
        "not a regular expression",
        "is used twice",
        '"path" does not apply to the answer',
      ])
        assert.ok(all.includes(part), `missing: ${part}\n${all}`);
      return true;
    }
  );
});

test("a scope for the whole kon is refused: it would make the agent the kon's administrator", () => {
  for (const scope of ["shop:*", "kon:shop:*", "admin"]) {
    assert.throws(
      () => parseSuite({ ...structuredClone(SUITE), scopes: [scope] }, "f", "f"),
      /administrator/
    );
  }
  // A scope of another kind is the author's business.
  parseSuite({ ...structuredClone(SUITE), scopes: ["shop:view", "kon:other:list"] }, "f", "f");
});

test("paths: keys, indexes, and the first element whose field reads so", () => {
  const body = {
    data: [
      { id: "a", title: "Acme renewal", n: 2 },
      { id: "b", title: "Beta" },
    ],
  };
  assert.equal(pick(body, "data[0].id"), "a");
  assert.equal(pick(body, "data[-1].id"), "b");
  assert.equal(pick(body, "data[title=Acme renewal].id"), "a");
  assert.equal(pick(body, "data[n=2].title"), "Acme renewal");
  assert.equal(pick(body, "data[title=Nope].id"), undefined);
  assert.equal(pick(body, "nothing.here[0]"), undefined);
  assert.equal(pick([{ stage: "x" }], "[0].stage"), "x");
});

test("saved values: a whole {{name}} keeps its type, inside text it is written", () => {
  const vars = { id: 7, name: "Tea", list: [1, 2] };
  assert.deepEqual(
    fill({ id: "{{id}}", body: { text: "item {{id}}: {{name}}", l: "{{list}}" } }, vars),
    {
      id: 7,
      body: { text: "item 7: Tea", l: [1, 2] },
    }
  );
  assert.throws(() => fill("{{missing}}", vars), /never saved/);
});

test("the oracle passes, and the agent's steps are made as the agent", async () => {
  const suite = parsed();
  let env;
  const a = await runAttempt(
    async () => (env = shopEnv()),
    suite,
    suite.cases[0],
    { kind: "oracle" },
    false
  );
  assert.deepEqual([a.outcome, a.failures], ["pass", []]);
  assert.equal(env.closed, true);
  assert.deepEqual(env.calls, [
    { name: "shop__create-item", as: "admin" },
    { name: "shop__rename-item", as: "agent" },
    { name: "shop__get-item", as: "admin" },
  ]);
});

test("doing nothing fails a case, and the failure says what is wrong", async () => {
  const suite = parsed();
  const a = await runAttempt(async () => shopEnv(), suite, suite.cases[0], { kind: "null" }, false);
  assert.equal(a.outcome, "fail");
  assert.match(a.failures[0], /shop__get-item at "data.name" is "Tea", expected "Green tea"/);
});

test("a question is graded by the answer, the oracle's built from what it read", async () => {
  const suite = parsed();
  const oracle = await runAttempt(
    async () => shopEnv(),
    suite,
    suite.cases[1],
    { kind: "oracle" },
    false
  );
  assert.deepEqual([oracle.outcome, oracle.answer], ["pass", "There is 1 item: Tea."]);
  const model = await runAttempt(
    async () => shopEnv(),
    suite,
    suite.cases[1],
    {
      kind: "agent",
      name: "model",
      run: async () => ({ answer: "Seven.", tokensIn: 10, tokensOut: 2, costUsd: null }),
    },
    false
  );
  assert.equal(model.outcome, "fail");
  assert.equal(model.run.tokensIn, 10);
});

test("a step that fails is an error of the attempt, not a failed case", async () => {
  const suite = parsed();
  suite.cases[0].oracle = [{ call: "shop__get-item", args: { id: "nope" } }];
  const a = await runAttempt(
    async () => shopEnv(),
    suite,
    suite.cases[0],
    { kind: "oracle" },
    false
  );
  assert.equal(a.outcome, "error");
  assert.match(a.failures[0], /oracle\[0\] shop__get-item answered 404/);
  // …unless the refusal is what the step expects.
  suite.cases[0].oracle = [{ call: "shop__get-item", args: { id: "nope" }, status: 404 }];
  const b = await runAttempt(
    async () => shopEnv(),
    suite,
    suite.cases[0],
    { kind: "oracle" },
    false
  );
  assert.equal(b.outcome, "fail");
});

test("an environment that does not start is an error, never a pass", async () => {
  const suite = parsed();
  const a = await runAttempt(
    async () => {
      throw new Error("port in use");
    },
    suite,
    suite.cases[0],
    { kind: "null" },
    false
  );
  assert.deepEqual(
    [a.outcome, a.failures],
    ["error", ["the environment did not start: port in use"]]
  );
});

test("a case that uses SQL is not run where there is none, and runs where there is", async () => {
  const suite = parsed();
  suite.cases[0].expect.push({ sql: "SELECT 1", length: 1 });
  assert.equal(needsSql(suite, suite.cases[0]), true);
  assert.equal(needsSql(suite, suite.cases[1]), false);
  let started = false;
  const skipped = await runAttempt(
    async () => ((started = true), shopEnv()),
    suite,
    suite.cases[0],
    { kind: "oracle" },
    false
  );
  assert.equal(skipped.outcome, "not-run");
  assert.equal(started, false);
  const ran = await runAttempt(
    async () => shopEnv({ withSql: true }),
    suite,
    suite.cases[0],
    { kind: "oracle" },
    true
  );
  assert.equal(ran.outcome, "pass");
});

test("checks: every assertion, and all of a case's failures are reported", async () => {
  const env = shopEnv();
  await env.call("shop__create-item", { body: { name: "Tea" } }, "admin");
  const ok = await grade(
    env,
    [
      { call: "shop__list-items", path: "data", length: 1 },
      { call: "shop__get-item", args: { id: "i1" }, path: "data.name", matches: "^tea$" },
      { call: "shop__get-item", args: { id: "i1" }, path: "data.price", exists: false },
      { call: "shop__get-item", args: { id: "zz" }, status: 404 },
      {
        call: "shop__get-item",
        args: { id: "{{id}}" },
        path: "data",
        equals: { id: "i1", name: "Tea" },
      },
      { answer: true, notMatches: "coffee" },
    ],
    { id: "i1" },
    "One tea."
  );
  assert.deepEqual(ok, { passed: true, failures: [] });
  const bad = await grade(
    env,
    [
      { call: "shop__list-items", path: "data", length: 2 },
      { call: "shop__get-item", args: { id: "zz" }, path: "data.name", equals: "Tea" },
      {
        call: "shop__get-item",
        args: { id: "i1" },
        path: "data.name",
        notEquals: "Tea",
        label: "the name did not change",
      },
      { answer: true, matches: "two" },
    ],
    {},
    "One tea."
  );
  assert.equal(bad.passed, false);
  assert.equal(bad.failures.length, 4);
  assert.match(bad.failures[0], /has 1, expected 2/);
  assert.match(bad.failures[1], /answered 404/);
  assert.equal(bad.failures[2], "the name did not change");
});

test("baselines: an oracle that fails and a null agent that passes are both defects", () => {
  const at = (runner, outcome, failures = []) => ({
    suite: "s",
    caseId: "c",
    runner,
    outcome,
    failures,
    answer: "",
    ms: 1,
  });
  assert.deepEqual(
    baselineProblems([at("oracle", "pass"), at("null", "fail", ["x"]), at("oracle", "not-run")]),
    []
  );
  const problems = baselineProblems([
    at("oracle", "fail", ["wrong"]),
    at("null", "pass"),
    at("oracle", "error", ["boom"]),
    at("null", "error", ["boom"]),
  ]);
  assert.equal(problems.length, 4);
  assert.match(problems[1].problem, /measures nothing/);
  // A model's result is a measurement: it is never a defect of the case file.
  assert.deepEqual(baselineProblems([at("model", "fail", ["x"])]), []);
});

test("summary: unscored runs do not count, and one unknown cost makes the total unknown", () => {
  const run = (outcome, r) => ({
    suite: "s",
    caseId: "c",
    runner: "model",
    outcome,
    failures: [],
    answer: "",
    ms: 1,
    run: { answer: "", ...r },
  });
  const [s] = summarize([
    run("pass", { tokensIn: 100, tokensOut: 10, costUsd: 0.01 }),
    run("fail", { tokensIn: 50, tokensOut: 5, costUsd: 0.02 }),
    run("fail", { tokensIn: 5, tokensOut: 0, costUsd: 0, scored: false }),
  ]);
  assert.deepEqual([s.passed, s.failed, s.unscored, s.tokensIn, s.tokensOut], [1, 1, 1, 155, 15]);
  assert.ok(Math.abs(s.costUsd - 0.03) < 1e-9);
  assert.equal(summarize([run("pass", { costUsd: null })])[0].costUsd, null);
  const text = report([run("pass", { tokensIn: 100, tokensOut: 10, costUsd: null })]);
  assert.match(text, /cost unknown/);
});

test("the report says that a null agent failing is what should happen", () => {
  const at = (runner, outcome) => ({
    suite: "s",
    caseId: "c",
    runner,
    outcome,
    failures: ["a check"],
    answer: "",
    ms: 1200,
  });
  const text = report([at("oracle", "pass"), at("null", "fail"), at("null", "pass")]);
  assert.match(text, /null\s+fails, as it must/);
  assert.match(text, /PASSES: the case measures nothing/);
  // The null agent's failed checks are not listed as defects.
  assert.equal(text.includes("a check"), false);
});

test("the instance's environment comes from an allowlist: no database, storage or mail of the shell", () => {
  const from = {
    PATH: "/bin",
    DATABASE_URL: "postgres://prod",
    POSTGRES_PASSWORD: "x",
    VALKEY_URL: "redis://prod",
    S3_SECRET_ACCESS_KEY: "x",
    SMTP_PASSWORD: "x",
    KITSUDEN_API_TOKEN: "x",
    ANTHROPIC_API_KEY: "model-key",
    KITSUDEN_MODEL_PRICES: "{}",
  };
  const o = {
    from,
    root: "/tmp/e",
    port: 4010,
    kons: [
      { id: "kon-shop", dir: "/k/kon-shop" },
      { id: "kon-tax", dir: "/k/kon-tax" },
    ],
    secrets: newSecrets(),
  };
  const env = instanceEnv({ ...o, withModel: false });
  assert.equal(env.PATH, "/bin");
  assert.equal(env.DATABASE_URL, "lite");
  assert.equal(env.KITSUDEN_ROOT, "/tmp/e");
  assert.equal(env.KITSUDEN_KONS, "kon-shop=/k/kon-shop,kon-tax=/k/kon-tax");
  assert.equal(env.KITSUDEN_ENABLE_KONS, "kon-shop,kon-tax");
  assert.equal(env.ALLOWED_ORIGINS, "http://127.0.0.1:4010");
  for (const name of [
    "POSTGRES_PASSWORD",
    "VALKEY_URL",
    "S3_SECRET_ACCESS_KEY",
    "SMTP_PASSWORD",
    "KITSUDEN_API_TOKEN",
    "ANTHROPIC_API_KEY",
    "KITSUDEN_MODEL_PRICES",
  ])
    assert.equal(name in env, false, name);
  // A model provider's settings are passed on only for a run with a model.
  const withModel = instanceEnv({ ...o, withModel: true });
  assert.equal(withModel.ANTHROPIC_API_KEY, "model-key");
  assert.equal(withModel.KITSUDEN_MODEL_PRICES, "{}");
  assert.equal("VALKEY_URL" in withModel, false);
  // Two runs never share their secrets.
  assert.notEqual(newSecrets().adminPassword, newSecrets().adminPassword);
});

test("the server is always started without reading a .env file", () => {
  const checkout = { kind: "checkout", root: "/r", apiDir: "/r/apps/api" };
  const pkg = {
    kind: "package",
    root: "/p",
    bin: "/p/node_modules/@kitsuden/server/bin/kitsuden-server.mjs",
  };
  for (const where of [checkout, pkg])
    for (const what of ["migrate", "start"])
      assert.equal(serverCommand(where, what).args[0], "--no-env-file");
  assert.deepEqual(serverCommand(checkout, "start"), {
    cwd: "/r/apps/api",
    args: ["--no-env-file", "run", "src/index.ts"],
  });
  assert.deepEqual(serverCommand(pkg, "start").args.slice(1), [
    pkg.bin,
    "start",
    "--lite",
    "--no-panel",
  ]);
});

test("an MCP answer reads as the kon's HTTP answer", () => {
  assert.deepEqual(
    callResultOf({ result: { structuredContent: { status: 201, data: { data: { id: "a" } } } } }),
    {
      status: 201,
      body: { data: { id: "a" } },
      isError: false,
    }
  );
  const problem = { code: "KITSUDEN_E_NOT_FOUND", status: 404, detail: "No such deal" };
  assert.deepEqual(callResultOf({ result: { isError: true, structuredContent: problem } }), {
    status: 404,
    body: problem,
    isError: true,
  });
  // Held for approval: nothing ran, and it is not an error.
  const held = {
    code: "KITSUDEN_E_APPROVAL_REQUIRED",
    status: 202,
    detail: "Needs approval",
    proposal: { id: "p" },
  };
  assert.deepEqual(callResultOf({ result: { isError: false, structuredContent: held } }), {
    status: 202,
    body: held,
    isError: false,
  });
  // A tool outside the agent's group or scopes is refused by the MCP layer itself.
  assert.equal(
    callResultOf({ error: { code: -32602, message: "no", data: { code: "KITSUDEN_E_FORBIDDEN" } } })
      .status,
    403
  );
  assert.equal(callResultOf({ error: { code: -32602, message: "Unknown tool" } }).status, 404);
  // A result too long to keep its structure is still read.
  assert.deepEqual(callResultOf({ result: { content: [{ text: '{"data":[]}' }] } }), {
    status: 200,
    body: { data: [] },
    isError: false,
  });
});

test("a kon's folder and the kons it needs are found where the server looks", () => {
  const root = mkdtempSync(join(tmpdir(), "kon-eval-"));
  try {
    const kon = (id, deps = []) => {
      const dir = join(root, "kons", id);
      mkdirSync(join(dir, "evals"), { recursive: true });
      writeFileSync(
        join(dir, "kon.json"),
        JSON.stringify({ id, name: id, version: "1.0.0", dependencies: { kons: deps } })
      );
      return dir;
    };
    const shop = kon("kon-shop", ["kon-tax"]);
    const tax = kon("kon-tax", ["kon-ledger"]);
    assert.equal(konDirOf(root, "kon-shop"), shop);
    assert.equal(konDirOf(root, "kon-nope"), null);
    assert.throws(
      () => konSources(root, "kon-shop", shop),
      /kon-tax needs kon-ledger, which is not installed here/
    );
    const ledger = kon("kon-ledger");
    assert.deepEqual(konSources(root, "kon-shop", shop), [
      { id: "kon-shop", dir: shop },
      { id: "kon-tax", dir: tax },
      { id: "kon-ledger", dir: ledger },
    ]);

    writeFileSync(join(shop, "evals", "a.eval.json"), JSON.stringify(SUITE));
    writeFileSync(join(shop, "evals", "notes.txt"), "not a case file");
    assert.deepEqual(
      readSuites(shop, "shop").map((s) => s.name),
      ["a"]
    );
    assert.deepEqual(readSuites(shop, "shop", ["other"]), []);
    assert.deepEqual(readSuites(tax, "tax"), []);
    // A file of another kon, and a file that is not JSON: both named, in one error.
    writeFileSync(join(shop, "evals", "b.eval.json"), JSON.stringify({ ...SUITE, kon: "crm" }));
    writeFileSync(join(shop, "evals", "c.eval.json"), "{");
    assert.throws(
      () => readSuites(shop, "shop"),
      (err) => /b\.eval\.json/.test(err.message) && /c\.eval\.json/.test(err.message)
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
