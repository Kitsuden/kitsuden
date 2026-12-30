-- 0105 — Per-agent run settings (2026-12-30)
-- ============================================================================
-- `agent_identities.run_settings` holds what an admin sets for the agent's
-- runs: maxSteps, maxOutputTokens, temperature, provider, model and toolset
-- (lib/run-settings.ts). `{}` = the engine's usual values.
--
-- They are part of the agent's definition, so they are versioned and restored:
-- the version's `model` is the one set here, and `config` carries `runSettings`
-- only when there is something to carry. An agent without settings therefore
-- keeps the hash it had under 0074, and no new version appears for it.

ALTER TABLE agent_identities ADD COLUMN IF NOT EXISTS run_settings jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE OR REPLACE FUNCTION kitsuden_agent_definition(p_agent_id text)
RETURNS TABLE (system_prompt text, model text, config jsonb, hash text)
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT a.system_prompt,
         a.run_settings->>'model',
         d.config,
         encode(sha256(convert_to(
           coalesce(a.system_prompt, '') || chr(10) || '' || chr(10) || d.config::text, 'UTF8'
         )), 'hex')
    FROM agent_identities a
   CROSS JOIN LATERAL (
     SELECT jsonb_build_object(
       'type', a.type,
       'allowedTools', coalesce(a.allowed_tools, '[]'::jsonb),
       'capabilities', coalesce(a.capabilities, '[]'::jsonb),
       'scopes', coalesce(a.scopes, '[]'::jsonb),
       'mcpSettings', coalesce(a.mcp_settings, '{}'::jsonb)
     ) || CASE
       WHEN a.run_settings <> '{}'::jsonb THEN jsonb_build_object('runSettings', a.run_settings)
       ELSE '{}'::jsonb
     END AS config
   ) d
   WHERE a.id = p_agent_id;
$$;
