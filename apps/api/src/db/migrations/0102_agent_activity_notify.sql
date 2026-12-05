-- Migration 0102: agent activity, live
-- ============================================================================
--
-- The panel could only POLL what agents do: runs (`agent_traces`) and proposals
-- (`agent_proposals`) were written by a dozen code paths and none of them told
-- anyone. These triggers announce every change of STATUS on both tables with
-- `pg_notify('kitsuden_agent_activity', …)`; the API listens on one connection
-- and puts the event on the realtime channel `agents:activity`
-- (lib/agent-activity.ts, docs/agents/activity.md).
--
-- Why a trigger and not a call in each writer:
--   · every writer is covered, the ones to come included;
--   · NOTIFY is delivered at COMMIT: a proposal created in a request that rolls
--     back is never announced.
--
-- What the notification carries is ONLY ids and statuses (the list is below and
-- the API checks it again before sending): never the body, diff, reason, path,
-- input, output, tokens, cost or error message of a row. A subscriber re-reads
-- the details over REST, with its own permissions.
--
-- Cost: a row trigger that only does work when `status` changed (WHEN clause) and
-- one NOTIFY of ~200 bytes. Idempotent: CREATE OR REPLACE, DROP TRIGGER IF EXISTS.

CREATE OR REPLACE FUNCTION kitsuden_agent_activity_run()
RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  v_type text;
  v_payload jsonb;
BEGIN
  IF NEW.status::text = 'running' THEN
    v_type := 'run.started';
  ELSIF NEW.status::text = 'success' THEN
    v_type := 'run.finished';
  ELSIF NEW.status::text IN ('error', 'cancelled') THEN
    v_type := 'run.failed';
  ELSE
    RETURN NULL; -- 'pending': nothing to show yet
  END IF;

  v_payload := jsonb_build_object(
    'v', 1,
    'type', v_type,
    'at', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'agentId', NEW.agent_id,
    'runId', NEW.id::text
  );
  IF v_type <> 'run.started' THEN
    v_payload := v_payload || jsonb_build_object(
      'status', NEW.status::text,
      'durationMs', COALESCE(
        NEW.total_duration_ms,
        CASE WHEN NEW.started_at IS NOT NULL AND NEW.completed_at IS NOT NULL
             THEN GREATEST(0, round(extract(epoch FROM (NEW.completed_at - NEW.started_at)) * 1000))::int
        END
      )
    );
  END IF;

  PERFORM pg_notify('kitsuden_agent_activity', v_payload::text);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION kitsuden_agent_activity_proposal()
RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  v_payload jsonb;
BEGIN
  v_payload := jsonb_build_object(
    'v', 1,
    'type', CASE WHEN TG_OP = 'INSERT' THEN 'proposal.created' ELSE 'proposal.decided' END,
    'at', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'agentId', NEW.agent_id,
    'proposalId', NEW.id::text,
    'status', NEW.status
  );
  IF TG_OP = 'INSERT' THEN
    v_payload := v_payload || jsonb_build_object('kon', NEW.kon_id, 'operationId', NEW.operation_id);
  END IF;

  PERFORM pg_notify('kitsuden_agent_activity', v_payload::text);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS kitsuden_agent_activity_run_insert ON agent_traces;
CREATE TRIGGER kitsuden_agent_activity_run_insert
  AFTER INSERT ON agent_traces
  FOR EACH ROW EXECUTE FUNCTION kitsuden_agent_activity_run();

DROP TRIGGER IF EXISTS kitsuden_agent_activity_run_update ON agent_traces;
CREATE TRIGGER kitsuden_agent_activity_run_update
  AFTER UPDATE OF status ON agent_traces
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION kitsuden_agent_activity_run();

DROP TRIGGER IF EXISTS kitsuden_agent_activity_proposal_insert ON agent_proposals;
CREATE TRIGGER kitsuden_agent_activity_proposal_insert
  AFTER INSERT ON agent_proposals
  FOR EACH ROW EXECUTE FUNCTION kitsuden_agent_activity_proposal();

DROP TRIGGER IF EXISTS kitsuden_agent_activity_proposal_update ON agent_proposals;
CREATE TRIGGER kitsuden_agent_activity_proposal_update
  AFTER UPDATE OF status ON agent_proposals
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION kitsuden_agent_activity_proposal();
