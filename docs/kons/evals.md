# Evals for a kon: can an agent do the work with your tools?

A kon's tests say that its operations do what they should. They do not say whether an agent,
reading only the tool names and descriptions, picks the right ones and gets a request done. An
eval measures that: a request in plain words, and a check of what is true afterwards.

You write the cases as JSON next to `kon.json`; `kitsuden kon eval` runs them.

```bash
kitsuden kon eval crm                       # the two free baselines
kitsuden kon eval crm --case move-deal      # only some cases
kitsuden kon eval crm --model --yes --max-usd 2    # also with a model: spends money
```

## The two baselines cost nothing, and run first

Every case carries its own reference solution, made of calls to the kon's tools.

| Runner   | What it does                     | Must     | If not                                          |
| -------- | -------------------------------- | -------- | ----------------------------------------------- |
| `oracle` | Runs the reference solution      | pass     | The case is wrong, or the kon cannot do the job |
| `null`   | Does nothing and answers nothing | not pass | The case measures nothing                       |

`kitsuden kon eval` exits 0 when both hold for every case, and 1 otherwise. Put it in CI: it
calls no model. A model's result never changes the exit code; it is a measurement.

## A case file

`kons/kon-crm/evals/pipeline.eval.json`:

```json
{
  "kon": "crm",
  "toolset": "sales",
  "scopes": ["crm:view", "crm:edit"],
  "seed": [
    {
      "call": "crm__create-pipeline",
      "args": { "body": { "name": "Sales" } },
      "save": { "pipelineId": "data.id" }
    },
    {
      "call": "crm__get-pipeline",
      "args": { "id": "{{pipelineId}}" },
      "save": { "negotiation": "data.stages[name=Negotiation].id" }
    }
  ],
  "cases": [
    {
      "id": "move-deal",
      "prompt": "Move the Acme renewal deal to Negotiation.",
      "oracle": [
        {
          "call": "crm__list-deals",
          "args": { "search": "Acme renewal" },
          "save": { "dealId": "data[title=Acme renewal].id" }
        },
        {
          "call": "crm__move-deal",
          "args": { "id": "{{dealId}}", "body": { "targetStageId": "{{negotiation}}" } }
        }
      ],
      "expect": [
        {
          "call": "crm__get-deal",
          "args": { "id": "{{dealId}}" },
          "path": "data.stageId",
          "equals": "{{negotiation}}"
        }
      ]
    }
  ]
}
```

| Key       | Meaning                                                                                            |
| --------- | -------------------------------------------------------------------------------------------------- |
| `kon`     | The kon's short name, as in its tool names (`crm__…`).                                             |
| `toolset` | One of the kon's tool groups (`mcpToolsets`). Without it the agent gets every tool.                |
| `scopes`  | What the agent holds besides its tools: usually the kon's own permissions.                         |
| `system`  | Replaces the agent's system prompt in a model run.                                                 |
| `seed`    | Steps run before every case, as the administrator.                                                 |
| `cases`   | Each with `id`, `prompt`, `oracle`, `expect`, and optionally `prepare`, `toolset`, `oracleAnswer`. |

**The agent's permissions.** The agent under test is granted the operations of its tool group
one by one (`kon:crm:list-deals`, …), plus `scopes`. Do not put `kon:crm:*` or `crm:*` in
`scopes`: a scope for the whole kon makes an agent its administrator, and what the kon hides
from agents would not be hidden from this one. The file is refused if you do.

### Steps

A step calls a tool: `call` and `args`, shaped as the tool's input schema says (path and query
parameters at the top, the request body under `body`).

- `as`: `"agent"` or `"admin"`. Seed and `prepare` steps default to the administrator;
  `oracle` steps default to the agent, and should stay so: a reference solution that needs a
  tool the agent does not have proves nothing.
- `save`: names for values of the answer, for later steps and checks to use as `{{name}}`.
- `status`: the status the call must answer with when it is not a 2xx (an expected refusal).

A step that fails stops the attempt, which is then reported as an error, not as a failed case.

### Paths

`data.id`, `data[0].title`, `data[title=Acme renewal].id`. Brackets hold an index, or
`field=value` for the first element of a list whose field reads so. A path may contain
`{{name}}`. A string that is only `{{name}}` becomes the saved value itself, so a number stays
a number.

### Checks

Each check has one subject and at least one assertion.

| Subject          | Looks at                                                                        |
| ---------------- | ------------------------------------------------------------------------------- |
| `call` (+`args`) | The answer of a tool call, made as the administrator unless `as` says otherwise |
| `answer: true`   | What the agent answered                                                         |
| `sql`            | The rows of a query, as the database owner (see below)                          |

| Assertion                | Holds when                                                         |
| ------------------------ | ------------------------------------------------------------------ |
| `equals` / `notEquals`   | The value at `path` is (not) this, compared in depth               |
| `matches` / `notMatches` | It does (not) match this regular expression (`flags`, default `i`) |
| `length`                 | The list or string has this length                                 |
| `exists`                 | There is (not) a value                                             |
| `status`                 | The call answered with this status                                 |

`label` replaces the generated sentence when the check fails. Every check of a case is run, so
a failed case says everything that is wrong with it.

A question is graded by its answer. Give the reference solution one with `oracleAnswer`:

```json
{
  "id": "count-open-deals",
  "prompt": "How many open deals are in Proposal? Answer with the number.",
  "oracle": [
    {
      "call": "crm__count-deals",
      "args": { "groupBy": "stageId", "status": "open" },
      "save": { "count": "data[key={{proposal}}].count" }
    }
  ],
  "oracleAnswer": "There are {{count}} open deals in Proposal.",
  "expect": [{ "answer": true, "matches": "\\b(2|two)\\b" }]
}
```

## Where the cases run

**A disposable instance (the default).** The command starts the real server in lite mode in a
temporary folder, with your kon and the kons it needs installed and switched on, creates an
agent with the case's permissions and talks to it over MCP, as any agent would. Each attempt
gets its own database, copied from one that is migrated once per run. Nothing of your project
is touched: the instance does not read your `.env`, and its folder is removed at the end. It
needs Bun, and either a Kitsuden checkout or a project with `@kitsuden/server`.

**The internal harness** (`--harness internal`, in a kons repository). The kon's router on an
in-memory PostgreSQL inside the repository's own tests (`tests/evals`). It is faster, runs
with the rest of the suite, and has SQL: a step may be `{ "sql": "INSERT …" }` and a check may
read a table directly. Use SQL when the thing to check has no operation that reads it.

The same files run in both. A case that uses SQL is reported as **not run** on an instance,
never as passed.

What the internal harness does not have: the approval queue, the core's own tools, and other
kons reacting to events. If your case depends on one of those, run it on an instance.

## With a model

```bash
kitsuden kon eval crm --model --yes --max-usd 2
```

The instance's own Agent Engine answers each case's prompt as the agent under test, with the
tools of its group. It uses the provider key of your shell (`ANTHROPIC_API_KEY`,
`OPENAI_API_KEY`, `DEEPSEEK_API_KEY` or `OLLAMA_BASE_URL`; `KITSUDEN_LLM_PROVIDER` and
`KITSUDEN_LLM_MODEL` choose among them). Those are the only secrets passed to the instance.

- `--yes` is required: it accepts that the run spends money on your provider's account.
- A cap is required: `--max-usd` or `--max-tokens`, for the whole run. It is enforced by the
  instance as the agent's [spend cap](../agents/spend.md): the call that crosses it is paid,
  the next one is refused, and the cases left are reported as not run.
- A model without a price cannot be capped in dollars. Give it a price with
  `KITSUDEN_MODEL_PRICES`, or cap the run in tokens.
- `--repeats <n>` runs each case several times: one pass of one run says little.

The results file (`.kitsuden/evals/<kon>-<time>.json`, or `--out`) keeps every attempt with
its answer, its failed checks, its tokens and cost, and the trace of the run step by step.
Compare two files to compare two versions of your tool descriptions, or two models.

## Writing cases that measure something

- Ask as a user would: no ids, no tool names.
- Grade the final state, or the answer when the request is a question. Do not grade which
  tools were called: there is often more than one good way.
- Check what must not have happened too (another deal moved, a second task created).
- Aim at what your kon's rules make easy to get wrong.
- Real requests from users are worth more than invented ones. Replace the synthetic cases as
  they arrive.

## Limits

- No judge model: checks are exact comparisons and regular expressions. A check that needs
  judgement ("is the summary faithful?") cannot be written yet.
- One attempt at a time. A run of many cases on an instance takes minutes.
- Lite mode connects to its database as one superuser, so a rule your kon enforces only with
  row-level security is not enforced on the disposable instance. The internal harness runs as
  an ordinary role, and so does an instance on PostgreSQL.
