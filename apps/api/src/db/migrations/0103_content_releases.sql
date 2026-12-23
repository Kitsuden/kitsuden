-- Migration 0103: content releases
-- ============================================================================
--
-- A release groups changes of several kons (a game's patch, its patch notes, the tier list
-- and the guide pages that go with it) and publishes them together at one time, in ONE
-- transaction, or reverts them together (lib/releases.ts, docs/releases.md).
--
-- `content_releases`: one row per release. `site` is the site's key as the sites kon names it
-- and `game` / `patch` label the patch the release ships with: plain text, because the core
-- does not know which kon (if any) owns sites or games.
--
-- `content_release_items`: one change per row. `kind` is `<kon short id>:<kind>`
-- (`blog:post`), `ref` the kon's own row, `action` what to do with it, `payload` what that
-- action needs. `snapshot` is what the kind returned when the item was applied: what
-- reverting it needs.
--
-- Under RLS both tables are for the system and the human team (rls-system-only.sql), like the
-- approval inbox: the API reads and writes them without an RLS context, after its own checks.
-- Idempotent.

CREATE TABLE IF NOT EXISTS content_releases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  description text,
  site text,
  game text,
  patch text,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'scheduled', 'publishing', 'published', 'failed', 'reverting', 'reverted')),
  scheduled_at timestamptz,
  published_at timestamptz,
  reverted_at timestamptz,
  error text,
  failed_item_id uuid,
  created_by text,
  published_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS content_releases_due_idx
  ON content_releases (scheduled_at)
  WHERE status = 'scheduled';
CREATE INDEX IF NOT EXISTS content_releases_game_idx ON content_releases (game, patch);

CREATE TABLE IF NOT EXISTS content_release_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  release_id uuid NOT NULL REFERENCES content_releases (id) ON DELETE CASCADE,
  kind text NOT NULL,
  ref text NOT NULL,
  action text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  title text,
  position integer NOT NULL DEFAULT 0,
  snapshot jsonb,
  applied_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT content_release_items_once UNIQUE (release_id, kind, ref)
);

CREATE INDEX IF NOT EXISTS content_release_items_release_idx
  ON content_release_items (release_id, position);
