-- 0106 — A dataset denied to an agent stays closed when it acts for a person (2026-12-30)
-- ============================================================================
-- An operation run on behalf of a person runs as that person: `app.agent_scopes` is not set, or the
-- `data_entries_agent_*` policies would add the agent's rows to the person's. But an agent's
-- denials were read only from there, so with `!datasets:<slug>:*` the agent as itself read nothing
-- of the dataset and, acting for an administrator, all of it.
--
-- The agent's scopes travel in `app.acting_agent_scopes` (packages/engine/src/rls-request.ts). This
-- policy reads only the denials in them. It is RESTRICTIVE, so it can take rows away and never give
-- any, and without that setting it asks nothing.
--
-- It lists the datasets that are allowed, not the denied ones: a dataset the subquery cannot see is
-- closed. The subquery does not depend on the row, so it is evaluated once per query.
--
-- kitsuden_acting_agent_denied comes from agent-functions.sql, which the migration runner applies
-- before any pending migration. Idempotent. rls-policies.sql holds the same policy and runs after the
-- migrations.

DROP POLICY IF EXISTS data_entries_acting_agent_denied ON data_entries;

CREATE POLICY data_entries_acting_agent_denied ON data_entries
    AS RESTRICTIVE
    FOR SELECT
    TO PUBLIC
    USING (
        COALESCE(current_setting('app.acting_agent_scopes', true), '') = ''
        OR data_set_id IN (
            SELECT ds.id FROM data_sets ds
            WHERE NOT kitsuden_acting_agent_denied('datasets:' || ds.slug || ':read')
        )
    );
