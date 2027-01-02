-- 0108 — Model spend per agent: caps and a count (2027-01-01)
-- ============================================================================
-- Until now an agent's quotas counted requests, writes and abstract budget
-- units (0047). What a run costs in MODEL calls was only stored on its trace,
-- and nothing stopped an agent from spending: the `token-limit` filter ends one
-- run, not a day of them.
--
-- 1. agent_identities: four caps, NULL = no cap (lib/agent-model-spend.ts).
--      tokens_per_day / tokens_per_month            input + output tokens
--      spend_micro_usd_per_day / _per_month         millionths of a US dollar
--    bigint, and money as an integer: a sum of floats drifts, and a cap is
--    compared against a sum.
-- 2. agent_quota_usage: the day's model tokens and micro-USD next to its writes
--    and units. A month is the sum of its days, so there is no second counter
--    to keep in step. Always written to Postgres, also when Valkey counts the
--    rest: a model call is rare next to a request, and Valkey's two-day keys
--    cannot hold a month.
-- 3. agent_trace_steps.cost_micro_usd: what one model call cost, so a trace
--    adds up from its steps (NULL = the model has no price set).

ALTER TABLE agent_identities ADD COLUMN IF NOT EXISTS tokens_per_day bigint;
ALTER TABLE agent_identities ADD COLUMN IF NOT EXISTS tokens_per_month bigint;
ALTER TABLE agent_identities ADD COLUMN IF NOT EXISTS spend_micro_usd_per_day bigint;
ALTER TABLE agent_identities ADD COLUMN IF NOT EXISTS spend_micro_usd_per_month bigint;

ALTER TABLE agent_quota_usage ADD COLUMN IF NOT EXISTS model_tokens bigint NOT NULL DEFAULT 0;
ALTER TABLE agent_quota_usage ADD COLUMN IF NOT EXISTS model_micro_usd bigint NOT NULL DEFAULT 0;
ALTER TABLE agent_quota_usage ADD COLUMN IF NOT EXISTS model_calls integer NOT NULL DEFAULT 0;

ALTER TABLE agent_trace_steps ADD COLUMN IF NOT EXISTS cost_micro_usd bigint;
