-- 0100 — Agent runs that continue after a decision, filters around the model, and scores
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Three pieces of the agent engine (docs/plans/crm-agents.md, B1–B3):
--
--   · agent_run_resumes   A run whose tool call was held for a person used to end there: the
--                         agent said "I proposed it" and nobody came back. A run that asks for
--                         it now leaves a row per held proposal; when the proposal is decided
--                         (executed, failed, rejected, expired) the core runs the agent again in
--                         the same session with the decision, and tells whoever started the run
--                         through its queue (a kon's `reply_queue`).
--   · agent_identities.processors
--                         Filters the engine runs on the message before the model and on the
--                         answer after it: redact personal data, flag or block injected
--                         instructions, cap the tokens of a run. Each with a strategy: block,
--                         redact or warn.
--   · agent_identities.score_sample_rate, agent_run_scores
--                         Deterministic checks on a sample of real runs (answered, tools that
--                         worked, no retry after a refusal), kept per run so a person sees how
--                         an agent does in use, not only in a test.
--
-- System only, like the rest of the engine's bookkeeping. Idempotent.

CREATE TABLE IF NOT EXISTS agent_run_resumes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id   uuid NOT NULL UNIQUE,
  agent_id      text NOT NULL REFERENCES agent_identities(id) ON DELETE CASCADE,
  session_id    varchar(255) NOT NULL,
  trace_id      uuid,
  tool_name     text NOT NULL,
  -- Only how the run was narrowed (allowedTools, toolset, unattended, holdWrites): never its message or context.
  run_options   jsonb NOT NULL DEFAULT '{}',
  -- A kon's queue, already in the kon's namespace, and what the kon asked to get back.
  reply_queue   varchar(255),
  reply_data    jsonb,
  status        varchar(20) NOT NULL DEFAULT 'waiting'
                CHECK (status IN ('waiting', 'resuming', 'resumed', 'failed')),
  decision      varchar(20),
  resumed_trace_id uuid,
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  resumed_at    timestamptz
);
CREATE INDEX IF NOT EXISTS agent_run_resumes_agent_idx ON agent_run_resumes (agent_id, created_at DESC);

ALTER TABLE agent_run_resumes ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_run_resumes FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS agent_run_resumes_system ON agent_run_resumes;
CREATE POLICY agent_run_resumes_system ON agent_run_resumes FOR ALL TO PUBLIC
  USING (COALESCE(current_setting('app.current_user_id', true), '') = ''
         AND COALESCE(current_setting('app.current_user_role', true), '') = '')
  WITH CHECK (COALESCE(current_setting('app.current_user_id', true), '') = ''
         AND COALESCE(current_setting('app.current_user_role', true), '') = '');
DROP POLICY IF EXISTS agent_run_resumes_admin_read ON agent_run_resumes;
CREATE POLICY agent_run_resumes_admin_read ON agent_run_resumes FOR SELECT TO PUBLIC
  USING (current_setting('app.current_user_role', true) = 'admin');

ALTER TABLE agent_identities ADD COLUMN IF NOT EXISTS processors jsonb NOT NULL DEFAULT '[]';
COMMENT ON COLUMN agent_identities.processors IS
'Filters around the model: [{"id":"personal-data"|"injection"|"token-limit","strategy":"block"|"redact"|"warn","maxTokens"?:n}] (services/agent-processors.ts).';

ALTER TABLE agent_identities ADD COLUMN IF NOT EXISTS score_sample_rate real NOT NULL DEFAULT 0;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agent_identities_score_sample_rate_range') THEN
    ALTER TABLE agent_identities ADD CONSTRAINT agent_identities_score_sample_rate_range
      CHECK (score_sample_rate >= 0 AND score_sample_rate <= 1);
  END IF;
END $$;
COMMENT ON COLUMN agent_identities.score_sample_rate IS
'Share of the runs of this agent scored by the deterministic checks (0 to 1; services/agent-scores.ts).';

CREATE TABLE IF NOT EXISTS agent_run_scores (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id    text NOT NULL REFERENCES agent_identities(id) ON DELETE CASCADE,
  trace_id    uuid,
  scorer      varchar(60) NOT NULL,
  score       real NOT NULL CHECK (score >= 0 AND score <= 1),
  passed      boolean NOT NULL,
  details     jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_run_scores_agent_idx ON agent_run_scores (agent_id, created_at DESC);

ALTER TABLE agent_run_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_run_scores FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS agent_run_scores_system ON agent_run_scores;
CREATE POLICY agent_run_scores_system ON agent_run_scores FOR ALL TO PUBLIC
  USING (COALESCE(current_setting('app.current_user_id', true), '') = ''
         AND COALESCE(current_setting('app.current_user_role', true), '') = '')
  WITH CHECK (COALESCE(current_setting('app.current_user_id', true), '') = ''
         AND COALESCE(current_setting('app.current_user_role', true), '') = '');
DROP POLICY IF EXISTS agent_run_scores_admin_read ON agent_run_scores;
CREATE POLICY agent_run_scores_admin_read ON agent_run_scores FOR SELECT TO PUBLIC
  USING (current_setting('app.current_user_role', true) = 'admin');
