# What an agent's runs cost: traces and spend caps

Kitsuden runs agents for you (a kon's `ctx.agents.run`, an action of type `agent`, the
playground). Each of those runs makes one or more calls to a model, and each call costs tokens
and money. This page covers what is recorded about them and how to cap it.

It does not cover an agent outside Kitsuden that calls a model with its own key: that spend never
passes through this API, so it can be neither counted nor capped here.

## A trace per run, a step per model call

Every run has a trace (`agent_traces`) with its steps (`agent_trace_steps`), in the order they
happened (`step_order`):

| Step         | What it holds                                                                                                                                                                                         |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `user_input` | the message                                                                                                                                                                                           |
| `llm_call`   | one model call: `tokens_in`, `tokens_out`, `duration_ms`, `cost_micro_usd`, and in `metadata` the `provider`, the `model` that answered, `finishReason` and how many tools it asked for (`toolCalls`) |
| `tool_call`  | one tool call: its name, arguments, result and duration                                                                                                                                               |
| `system`     | what a filter matched or blocked                                                                                                                                                                      |

- The steps add up to the trace: `tokens_in`, `tokens_out` and `estimated_cost` (US dollars) of a
  trace are the sums over its `llm_call` steps.
- The answer is on the last `llm_call` step.
- A model call that fails is a step too, with `error_message` and no tokens.
- **A run that fails closes its trace** as `error`, with the reason and what it had already spent.
- A cached answer calls no model: its trace has 0 tokens and a cost of 0, and one `memory_read`
  step whose `metadata` says what the answer cost the run that wrote it (`savedTokensIn`,
  `savedTokensOut`).
- On behalf of a person, steps hold no text, errors included: only what kind of error it was.

Panel: **Activity → Agents** lists the traces; a trace shows its duration, tokens, cost and steps,
and each model call shows its own tokens, cost and model. API: `GET /api/v1/traces` and
`GET /api/v1/traces/:id` (admin).

## Prices

Cost is counted in micro-USD (millionths of a US dollar), from a price per model:

1. **Your table**, in `KITSUDEN_MODEL_PRICES`: JSON, US dollars per **million** tokens.

   ```bash
   KITSUDEN_MODEL_PRICES='{"anthropic:claude-opus-5-5":{"in":4,"out":20},"openai:*":{"in":0.15,"out":0.6}}'
   ```

   Keys are `provider:model`. A model matches its own key, or a key it starts with followed by
   `-` (providers answer with a dated version of the model you asked for). `provider:*` covers the
   models of that provider the table does not name. The longest key wins. A table that does not
   parse is ignored whole, with a warning in the log.

2. **Built in**: only the default model of each cloud provider. Prices change and Kitsuden does
   not follow them: if you cap spend in dollars, set your own table.
3. **Ollama** is 0: it runs on your machine.

A model with no price has an **unknown** cost, which is not the same as free: its trace shows no
cost, and an agent with a dollar cap is refused the call (below).

## Spend caps

Four optional caps per agent, with its other [quotas](permissions.md#quotas). Panel: **Agents →
(an agent) → Limits & approval → Quotas → Model spend**. API: `PUT /api/v1/agents/:id/quotas`.

| Cap                  | Field in the API        | Counts                         |
| -------------------- | ----------------------- | ------------------------------ |
| Tokens per day       | `modelTokensPerDay`     | input + output tokens, UTC day |
| Tokens per month     | `modelTokensPerMonth`   | the same, UTC calendar month   |
| US dollars per day   | `modelSpendUsdPerDay`   | the cost of its calls (≥ 0.01) |
| US dollars per month | `modelSpendUsdPerMonth` | the same, UTC calendar month   |

`null` lifts a cap. `GET /api/v1/agents/:id/quotas` answers the caps under `limits` and what was
spent under `modelSpend` (tokens, US dollars and calls, today and this month).

**A cap stops the next call, not the one that crosses it.** What a call costs is only known when
the provider answers, so Kitsuden checks before each call whether a cap is already reached, and
adds the call's cost after it. The call that crosses the cap is paid; runs in parallel can each
make one such call. Set a cap with that margin: it is a brake, not a prepaid balance.

When a cap is reached:

- **Before the run's first model call**, the run does not start. Whoever ran it gets the error
  `KITSUDEN_E_QUOTA_EXCEEDED` (the playground answers **429** `application/problem+json`): `quota`
  says which cap (`tokens_per_day`, `tokens_per_month`, `spend_usd_per_day`,
  `spend_usd_per_month`), `limit` its value and `spent` what was used, in tokens or micro-USD;
  `retry_after` is the seconds until the day or month ends (UTC). The run's trace is closed as
  `error` and says why.
- **In the middle of a run**, it stops before its next model call and answers with what it did so
  far: the result carries `blocked: { processor: "spend-cap" }`, like a run stopped by the
  `token-limit` filter, and the tool calls it already made are in its trace.
- **With a dollar cap and a model that has no price**, the call is refused with
  `quota: "unpriced_model"` and `retryable: false`: set the price in `KITSUDEN_MODEL_PRICES`.

A cap is read at every call, so raising or lowering it takes effect on the run's next call.

The count is kept in Postgres (`agent_quota_usage`, one row per agent and UTC day), also when
Valkey counts the other quotas, and survives restarts. If it cannot be read, an agent with a cap
is refused and one without is not affected.

### Limits

- Embeddings are not counted yet.
- A run that continues after a human approval and meets a reached cap is marked failed, like any
  other error in a continuation: it is not retried when the window opens.
- `token-limit` (a filter) ends one run past a number of tokens; a spend cap is across runs. Use
  both.
