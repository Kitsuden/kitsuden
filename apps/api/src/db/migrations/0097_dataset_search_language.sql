-- 0097 — Text search in each dataset's language, with accents folded
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Since 0022 every dataset row was indexed with the `english` configuration, and the
-- search used `english` as well. With Spanish or Portuguese content that stems words with
-- English rules, keeps the Spanish stop words as terms, and makes the accent part of the
-- word: "guia" did not find "Guía".
--
-- A row does not know its language (translations live in suffixed fields of the same
-- `data`), so the language belongs to the DATASET:
--
--   · `data_sets.search_language` holds a PostgreSQL text search configuration name
--     (`english`, `spanish`, `portuguese`, …, or `simple` for no stemming). Existing
--     datasets get `english`, what they had. The API fills it from
--     `KITSUDEN_SEARCH_LANGUAGE` when a dataset is created without one.
--   · `kitsuden_<language>` is a copy of each built-in configuration whose words go through
--     `unaccent` first, so the index, the query and the headline all fold accents the same
--     way. Without the `unaccent` extension the copies keep accents: search still works.
--   · `kitsuden_search_config(language)` turns the stored name into a configuration, and
--     falls back to `simple` for a name this server does not have.
--   · The vector indexes the title (weight A) and the string and number VALUES of `data`
--     (weight B). Before, `data::text` also indexed the keys: searching "rarity" matched
--     every row that had that field.
--
-- Changing a dataset's language re-indexes its rows: the API calls
-- `kitsuden_reindex_dataset_search(id)` as the system (row security would skip the rows
-- the caller cannot see).
--
-- The column comes first and every function is written `AS $$ … $$ LANGUAGE plpgsql`: the
-- pg-mem harness of the unit tests (apps/api/src/tests/pg-mem-db.ts) strips functions by
-- that shape, and a function in another shape made it swallow the statements after it.
--
-- Re-indexes every row once at the end. Idempotent.

ALTER TABLE data_sets ADD COLUMN IF NOT EXISTS search_language varchar(20) NOT NULL DEFAULT 'english';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'data_sets_search_language_format') THEN
    ALTER TABLE data_sets ADD CONSTRAINT data_sets_search_language_format
      CHECK (search_language ~ '^[a-z][a-z_]{1,19}$');
  END IF;
END $$;

DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS unaccent;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'unaccent is not available (%): text search keeps accents', SQLERRM;
END $$;

-- One kitsuden_<name> configuration per built-in one.
DO $$
DECLARE
  c record;
  tok text;
  dicts text;
  unaccent_dict text;
  target text;
BEGIN
  SELECT d.oid::regdictionary::text INTO unaccent_dict
  FROM pg_ts_dict d WHERE d.dictname = 'unaccent' LIMIT 1;

  FOR c IN
    SELECT cfg.oid, cfg.cfgname FROM pg_ts_config cfg
    WHERE cfg.cfgnamespace = 'pg_catalog'::regnamespace
  LOOP
    target := 'kitsuden_' || c.cfgname;
    IF NOT EXISTS (
      SELECT 1 FROM pg_ts_config x
      WHERE x.cfgname = target AND x.cfgnamespace = 'public'::regnamespace
    ) THEN
      EXECUTE format('CREATE TEXT SEARCH CONFIGURATION public.%I (COPY = pg_catalog.%I)', target, c.cfgname);
    END IF;

    IF unaccent_dict IS NOT NULL THEN
      -- The token types that can carry accents; `asciiword` and friends cannot.
      FOREACH tok IN ARRAY ARRAY['word', 'hword', 'hword_part'] LOOP
        SELECT string_agg(m.mapdict::regdictionary::text, ', ' ORDER BY m.mapseqno) INTO dicts
        FROM pg_ts_config_map m
        JOIN ts_token_type('default') t ON t.tokid = m.maptokentype
        WHERE m.mapcfg = c.oid AND t.alias = tok;
        IF dicts IS NOT NULL THEN
          EXECUTE format('ALTER TEXT SEARCH CONFIGURATION public.%I ALTER MAPPING FOR %s WITH %s, %s',
                         target, tok, unaccent_dict, dicts);
        END IF;
      END LOOP;
    END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION kitsuden_search_config(p_language text)
RETURNS regconfig STABLE SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RETURN COALESCE(
    (SELECT c.oid::regconfig FROM pg_ts_config c
      WHERE c.cfgname = 'kitsuden_' || p_language AND c.cfgnamespace = 'public'::regnamespace),
    (SELECT c.oid::regconfig FROM pg_ts_config c
      WHERE c.cfgname = p_language AND c.cfgnamespace = 'pg_catalog'::regnamespace),
    'pg_catalog.simple'::regconfig
  );
END;
$$ LANGUAGE plpgsql;

-- The searchable text of an entry: its title and the string and number values of `data`.
-- What the headline is cut from.
CREATE OR REPLACE FUNCTION kitsuden_entry_search_text(p_title text, p_data jsonb)
RETURNS text IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RETURN concat_ws(' ', p_title, (
    SELECT string_agg(v #>> '{}', ' ')
    FROM jsonb_path_query(COALESCE(p_data, '{}'::jsonb), 'strict $.**') AS j(v)
    WHERE jsonb_typeof(v) IN ('string', 'number')
  ));
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION kitsuden_entry_search_vector(p_config regconfig, p_title text, p_data jsonb)
RETURNS tsvector STABLE SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RETURN setweight(to_tsvector(p_config, COALESCE(p_title, '')), 'A')
      || setweight(jsonb_to_tsvector(p_config, COALESCE(p_data, '{}'::jsonb), '["string", "numeric"]'), 'B');
END;
$$ LANGUAGE plpgsql;

-- Recomputes on insert, and on update only when the title, the data or a cleared vector
-- asks for it: changing a row's status does not re-stem its text.
CREATE OR REPLACE FUNCTION data_entries_search_update()
RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.search_vector IS NOT NULL
     AND NEW.title IS NOT DISTINCT FROM OLD.title
     AND NEW.data IS NOT DISTINCT FROM OLD.data THEN
    RETURN NEW;
  END IF;
  NEW.search_vector := kitsuden_entry_search_vector(
    kitsuden_search_config(COALESCE(
      (SELECT d.search_language FROM data_sets d WHERE d.id = NEW.data_set_id), 'english')),
    NEW.title,
    NEW.data
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Re-indexes one dataset's rows (clearing the vector makes the trigger recompute it).
-- Runs as its caller: the API calls it as the system.
CREATE OR REPLACE FUNCTION kitsuden_reindex_dataset_search(p_data_set_id uuid)
RETURNS integer AS $$
DECLARE
  n integer;
BEGIN
  UPDATE data_entries SET search_vector = NULL WHERE data_set_id = p_data_set_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$ LANGUAGE plpgsql;

UPDATE data_entries SET search_vector = NULL;
