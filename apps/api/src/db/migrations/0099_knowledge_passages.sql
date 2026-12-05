-- 0099 — Knowledge: passages every kon and every dataset search the same way
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Search by meaning lived in two places. The core's `vector_documents` (0022) holds one
-- vector of a fixed 384 dimensions per document, is filled only by hand, and a long text
-- is read by its first 128 tokens. kon-chat cut documents into passages sized to the
-- model, stored the model next to each vector and searched by meaning and by words at
-- once. That search moves here, for every kon (`ctx.knowledge`) and for datasets
-- (services/knowledge.ts, docs/plans/knowledge-in-core.md).
--
--   · `owner`       who the passages belong to: a kon id, or `datasets`. The core sets it;
--                   a kon cannot read or write another owner's passages through the API.
--   · `collection`  what the owner groups by: a bot, a dataset.
--   · `source_id`   the document or entry the passages were cut from. Indexing a source
--                   replaces all of its passages.
--   · `scope`       NULL: found by every search of the collection. A value: found only by
--                   searches that name it (a file attached to one conversation).
--   · `embedding`   vector(1536). Smaller models are zero-padded (cosine similarity is
--                   unchanged), as in agent_memory (0098); `embedding_model` says which
--                   model made it ("<model>/<dimensions>") and search compares one
--                   model's rows only.
--   · `words`       the title and text in the source's language (`kitsuden_<language>`
--                   from 0097, accents folded), filled on insert by the service.
--
-- Only the system reads and writes: kons and datasets reach it through the service, which
-- runs `asSystem` after the caller was authorized. Idempotent.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS knowledge_passages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner           varchar(100) NOT NULL,
  collection      varchar(255) NOT NULL,
  source_id       varchar(255) NOT NULL,
  scope           varchar(255),
  position        integer NOT NULL,
  title           text NOT NULL DEFAULT '',
  text            text NOT NULL,
  language        varchar(20) NOT NULL DEFAULT 'simple',
  words           tsvector,
  embedding       vector(1536),
  embedding_model text,
  created_at      timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'knowledge_passages_language_format') THEN
    ALTER TABLE knowledge_passages ADD CONSTRAINT knowledge_passages_language_format
      CHECK (language ~ '^[a-z][a-z_]{1,19}$');
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS knowledge_passages_source_idx
  ON knowledge_passages (owner, collection, source_id);
CREATE INDEX IF NOT EXISTS knowledge_passages_words_idx
  ON knowledge_passages USING gin (words);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_am WHERE amname = 'hnsw') THEN
    EXECUTE $IDX$
      CREATE INDEX IF NOT EXISTS knowledge_passages_embedding_idx
      ON knowledge_passages USING hnsw (embedding vector_cosine_ops)
      WITH (m = 16, ef_construction = 64)
    $IDX$;
  ELSE
    RAISE NOTICE 'hnsw is not available (pgvector < 0.5): knowledge_passages has no vector index';
  END IF;
END $$;

ALTER TABLE knowledge_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE knowledge_passages FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS knowledge_passages_system ON knowledge_passages;
CREATE POLICY knowledge_passages_system ON knowledge_passages FOR ALL TO PUBLIC
  USING (COALESCE(current_setting('app.current_user_id', true), '') = ''
         AND COALESCE(current_setting('app.current_user_role', true), '') = '')
  WITH CHECK (COALESCE(current_setting('app.current_user_id', true), '') = ''
         AND COALESCE(current_setting('app.current_user_role', true), '') = '');

-- A dataset's entries are cut into passages only when the dataset asks for it: each
-- entry written costs a call to the embeddings model.
ALTER TABLE data_sets ADD COLUMN IF NOT EXISTS semantic_search boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN data_sets.semantic_search IS
'Entries are cut into knowledge passages and found by meaning too (datasets__search-entries mode=hybrid).';

COMMENT ON TABLE vector_documents IS
'Deprecated by knowledge_passages (0099): /api/search reads passages. Dropped in the next minor version.';

COMMENT ON TABLE knowledge_passages IS
'Passages of documents and dataset entries, searched by meaning and by words (services/knowledge.ts). System only: kons use ctx.knowledge.';
COMMENT ON COLUMN knowledge_passages.embedding_model IS
'Model that made `embedding`, as "<model>/<dimensions>". Search compares only rows of the model in use.';
