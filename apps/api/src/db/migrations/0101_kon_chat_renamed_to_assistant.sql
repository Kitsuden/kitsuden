-- 0101 — kon-chat is now kon-assistant: what the database keeps under the old id moves to the new one
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- The owner renamed kon-chat to kon-assistant (kitsuden-kons, kon 2.0.0): "chat" read as people
-- writing to each other, which is kon-koe's job; this kon is the conversational face of the
-- core's agents (team bots, website bots with a widget, channel bots for koe's customers). Its
-- tables keep their `chat_*` names and its own migrations stay as they are. What changes is
-- every name derived from the kon id, and those the core stores:
--
--   · installed_kons, modules     the kon's row (`kon-chat` or `chat` → `kon-assistant` /
--                                 `assistant`). When both exist, the new one stays and the old
--                                 one goes, its `enabled` carried over.
--   · kitsuden_migrations         `kon-chat/0000_initial.sql` … → `kon-assistant/…`, so the
--                                 kon's migrations 0000–0004 do not run again. (The kon's
--                                 migrations/history.json says the same to a runner that meets
--                                 the old rows before this migration.)
--   · data_sets.kon_id, kitsuden_secret_columns.kon_id, knowledge_passages.owner, agent_proposals.kon_id
--   · kitsuden_outbox             queued jobs: `chat-channel-turns` → `assistant:channel-turns`,
--                                 `chat:<x>` → `assistant:<x>`, `kon-chat:<x>` → `kon-assistant:<x>`.
--                                 agent_run_resumes.reply_queue the same.
--   · scopes                      in agent_identities, agent_proposals, agent_short_tokens and the
--                                 OAuth tables: `kon:chat:<op>` → `kon:assistant:<op>`,
--                                 `chat:<x>` → `assistant:<x>` (the kon's policy is `assistant` now),
--                                 `kon-chat:<x>` → `kon-assistant:<x>`, with a leading `!` kept.
--   · agent_identities.allowed_tools   MCP tool names `chat__<op>` → `assistant__<op>`.
--   · agent_identities.mcp_settings    toolsets `kon:chat` and `kon:chat/<set>` → `kon:assistant…`.
--   · approval_settings           per-operation choices keyed `kon:chat:<op>` → `kon:assistant:<op>`.
--
-- NOT rewritten, on purpose:
--   · sealed secrets. A kon's sealed values carry the additional data `kon:<kon id>`
--     (lib/kon-secrets.ts), so renaming would make them unreadable. kon-chat never sealed one
--     (it has no `ctx.secrets` call), so there is nothing to carry.
--   · logs: secret_access_log, request traces, audit logs record what happened under the old id.
--   · a proposal's path and operation key: they are part of its hash (lib/operation-hash.ts). A
--     pending proposal still runs: the core keeps serving the kon at `/api/chat`
--     (kon.json `mount.formerPaths`) for one version.
--
-- Idempotent: every step looks for the old name first, and a database that never had kon-chat
-- changes nothing. Tables a database may lack are looked up before they are touched.

-- ── 1. The kon's own rows ────────────────────────────────────────────────────

DO $$
BEGIN
  IF to_regclass('public.installed_kons') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM installed_kons WHERE kon_id = 'kon-assistant') THEN
      UPDATE installed_kons n
         SET enabled = n.enabled OR o.enabled
        FROM installed_kons o
       WHERE n.kon_id = 'kon-assistant' AND o.kon_id = 'kon-chat';
      DELETE FROM installed_kons WHERE kon_id = 'kon-chat';
    ELSE
      UPDATE installed_kons
         SET kon_id = 'kon-assistant',
             name = CASE WHEN name IN ('Chat', 'kon-chat') THEN 'Assistant' ELSE name END,
             path = regexp_replace(path, '([\\/])kon-chat([\\/]?)$', '\1kon-assistant\2'),
             source_url = CASE WHEN source_url IS NULL THEN NULL
                               ELSE replace(source_url, 'kon-chat', 'kon-assistant') END,
             manifest = CASE WHEN jsonb_typeof(manifest) = 'object'
                             THEN manifest || '{"id": "kon-assistant"}'::jsonb ELSE manifest END,
             updated_at = now()
       WHERE kon_id = 'kon-chat';
    END IF;
  END IF;
END $$;

DO $$
DECLARE
  old_key text;
  new_key text;
BEGIN
  IF to_regclass('public.modules') IS NULL THEN RETURN; END IF;
  FOR old_key, new_key IN SELECT * FROM (VALUES ('kon-chat', 'kon-assistant'), ('chat', 'assistant')) AS k(o, n) LOOP
    IF NOT EXISTS (SELECT 1 FROM modules WHERE key = old_key) THEN CONTINUE; END IF;
    IF EXISTS (SELECT 1 FROM modules WHERE key = new_key) THEN
      UPDATE modules n SET enabled = n.enabled OR o.enabled FROM modules o WHERE n.key = new_key AND o.key = old_key;
      DELETE FROM modules WHERE key = old_key;
    ELSE
      UPDATE modules
         SET key = new_key,
             name = CASE WHEN name = 'Chat' THEN 'Assistant' ELSE name END,
             sidebar_path = CASE WHEN sidebar_path IS NULL THEN NULL
                                 ELSE regexp_replace(sidebar_path, '(^|/)(kon-)?chat(/|$)', '\1\2assistant\3') END
       WHERE key = old_key;
    END IF;
  END LOOP;
END $$;

-- ── 2. Migration history: the kon's files are not applied twice ──────────────

DO $$
BEGIN
  IF to_regclass('public.kitsuden_migrations') IS NULL THEN RETURN; END IF;
  UPDATE kitsuden_migrations m
     SET name = 'kon-assistant/' || substr(m.name, length('kon-chat/') + 1)
   WHERE m.name LIKE 'kon-chat/%'
     AND NOT EXISTS (
       SELECT 1 FROM kitsuden_migrations n
        WHERE n.name = 'kon-assistant/' || substr(m.name, length('kon-chat/') + 1)
     );
  -- Adopted already under the new name (the kon's history.json ran first): the old row is a duplicate.
  DELETE FROM kitsuden_migrations WHERE name LIKE 'kon-chat/%';
END $$;

-- ── 3. Other tables keyed by the kon's id ────────────────────────────────────

DO $$
BEGIN
  IF to_regclass('public.data_sets') IS NOT NULL
     AND EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'data_sets' AND column_name = 'kon_id') THEN
    UPDATE data_sets SET kon_id = 'kon-assistant' WHERE kon_id = 'kon-chat';
  END IF;
  IF to_regclass('public.kitsuden_secret_columns') IS NOT NULL THEN
    UPDATE kitsuden_secret_columns SET kon_id = 'kon-assistant' WHERE kon_id = 'kon-chat';
  END IF;
  IF to_regclass('public.knowledge_passages') IS NOT NULL THEN
    UPDATE knowledge_passages SET owner = 'kon-assistant' WHERE owner = 'kon-chat';
  END IF;
  IF to_regclass('public.agent_proposals') IS NOT NULL THEN
    UPDATE agent_proposals SET kon_id = 'kon-assistant' WHERE kon_id IN ('kon-chat', 'chat');
  END IF;
END $$;

-- ── 4. Queued jobs ───────────────────────────────────────────────────────────

DO $$
BEGIN
  IF to_regclass('public.kitsuden_outbox') IS NOT NULL THEN
    UPDATE kitsuden_outbox o
       SET queue = CASE
             WHEN o.queue = 'chat-channel-turns' THEN 'assistant:channel-turns'
             WHEN o.queue LIKE 'kon-chat:%' THEN 'kon-assistant:' || substr(o.queue, length('kon-chat:') + 1)
             ELSE 'assistant:' || substr(o.queue, length('chat:') + 1)
           END
     WHERE (o.queue = 'chat-channel-turns' OR o.queue LIKE 'chat:%' OR o.queue LIKE 'kon-chat:%')
       -- A job deduplicated under the same key on the new queue keeps the new one.
       AND NOT (o.dedupe_key IS NOT NULL AND o.status IN ('pending', 'running') AND EXISTS (
         SELECT 1 FROM kitsuden_outbox n
          WHERE n.dedupe_key = o.dedupe_key AND n.status IN ('pending', 'running')
            AND n.queue = CASE
                  WHEN o.queue = 'chat-channel-turns' THEN 'assistant:channel-turns'
                  WHEN o.queue LIKE 'kon-chat:%' THEN 'kon-assistant:' || substr(o.queue, length('kon-chat:') + 1)
                  ELSE 'assistant:' || substr(o.queue, length('chat:') + 1)
                END));
    -- What stayed under an old name is a pending duplicate of a job already on the new queue: it is
    -- closed as dead (kept, with the reason) instead of waiting forever on a queue nobody handles.
    UPDATE kitsuden_outbox
       SET status = 'dead', finished_at = now(),
           last_error = 'duplicate of a job on the renamed queue (0101: kon-chat is kon-assistant)'
     WHERE status = 'pending'
       AND (queue = 'chat-channel-turns' OR queue LIKE 'chat:%' OR queue LIKE 'kon-chat:%');
  END IF;
  IF to_regclass('public.agent_run_resumes') IS NOT NULL THEN
    UPDATE agent_run_resumes
       SET reply_queue = CASE
             WHEN reply_queue LIKE 'kon-chat:%' THEN 'kon-assistant:' || substr(reply_queue, length('kon-chat:') + 1)
             ELSE 'assistant:' || substr(reply_queue, length('chat:') + 1)
           END
     WHERE reply_queue LIKE 'chat:%' OR reply_queue LIKE 'kon-chat:%';
  END IF;
END $$;

-- ── 5. Scopes, tool names, toolsets and approval choices ─────────────────────
-- Element by element, so a scope that merely contains "chat" (`kon:koe:webchat…`) is untouched.

DO $$
DECLARE
  v_table text;
  v_column text;
  scope_sql CONSTANT text :=
    $s$regexp_replace(regexp_replace(regexp_replace(e,
         '^(!?)kon:(kon-)?chat(:|/|$)', '\1kon:assistant\3'),
         '^(!?)chat:', '\1assistant:'),
         '^(!?)kon-chat:', '\1kon-assistant:')$s$;
BEGIN
  FOR v_table, v_column IN
    SELECT c.table_name::text, c.column_name::text FROM information_schema.columns c
     WHERE c.table_schema = 'public'
       AND (c.table_name::text, c.column_name::text) IN (
         ('agent_identities', 'scopes'), ('agent_proposals', 'scopes'), ('agent_short_tokens', 'scopes'),
         ('oauth_authorization_requests', 'requested_scopes'), ('oauth_codes', 'scopes'),
         ('oauth_grants', 'scopes'), ('oauth_tokens', 'scopes'))
  LOOP
    EXECUTE format(
      $f$UPDATE %1$I SET %2$I = (
           SELECT coalesce(jsonb_agg(to_jsonb(%3$s) ORDER BY ord), '[]'::jsonb)
             FROM jsonb_array_elements_text(%2$I) WITH ORDINALITY AS x(e, ord))
         WHERE jsonb_typeof(%2$I) = 'array' AND %2$I::text ~ '"!?(kon:(kon-)?chat[:/"]|chat:|kon-chat:)'$f$,
      v_table, v_column, scope_sql
    );
  END LOOP;

  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'agent_identities' AND column_name = 'allowed_tools') THEN
    UPDATE agent_identities
       SET allowed_tools = (
         SELECT coalesce(jsonb_agg(to_jsonb(regexp_replace(e, '^chat__', 'assistant__')) ORDER BY ord), '[]'::jsonb)
           FROM jsonb_array_elements_text(allowed_tools) WITH ORDINALITY AS x(e, ord))
     WHERE jsonb_typeof(allowed_tools) = 'array' AND allowed_tools::text ~ '"chat__';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'agent_identities' AND column_name = 'mcp_settings') THEN
    UPDATE agent_identities
       SET mcp_settings = regexp_replace(mcp_settings::text, 'kon:(kon-)?chat(/|,|"|\s)', 'kon:assistant\2', 'g')::jsonb
     WHERE mcp_settings::text ~ 'kon:(kon-)?chat(/|,|"|\s)';
  END IF;

  IF to_regclass('public.approval_settings') IS NOT NULL THEN
    UPDATE approval_settings
       SET value = regexp_replace(value::text, '"kon:(kon-)?chat:', '"kon:assistant:', 'g')::jsonb
     WHERE value::text ~ '"kon:(kon-)?chat:';
  END IF;
END $$;
