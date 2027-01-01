-- 0107 — What the kon tables left behind leaves the core too (2027-01-01)
-- ============================================================================
-- 0061 dropped the tables that were core tables before kons existed. Their enum types and their
-- search trigger functions stayed: the base migration and 0022/0031 create them, and on a fresh
-- core nothing uses them.
--
-- They are not harmless. Startup creates them as the administrator, and a kon installed from the
-- panel's catalog applies its migrations with the limited DDL role (docker/start-with-check.sh),
-- which only owns what it creates. kon-blog and kon-games then stop at
--
--     CREATE OR REPLACE FUNCTION blog_posts_search_update() — must be owner of function
--     ALTER TYPE blog_status ADD VALUE 'archived'           — must be owner of type
--
-- and the kon cannot be installed on a production server without a restart. With the leftovers
-- gone the kon creates its own, and owns them.
--
-- Nothing is taken from a database that uses them: a kon's group is left alone if that kon has
-- applied a migration, and each object is dropped only when nothing depends on it (RESTRICT: a
-- column of that type, or a trigger that runs that function, keeps it). Idempotent.

DO $$
DECLARE
  v_group record;
  v_object text;
  v_in_use boolean;
BEGIN
  FOR v_group IN
    SELECT * FROM (VALUES
      ('kon-blog', ARRAY['blog_posts_search_update()'], ARRAY['blog_status']),
      ('kon-games', ARRAY['games_search_update()'], ARRAY['games_content_status', 'tag_category']),
      ('kon-streamers', ARRAY[]::text[], ARRAY['streamer_platform', 'streamers_platform'])
    ) AS g(kon, functions, types)
  LOOP
    SELECT EXISTS (SELECT 1 FROM kitsuden_migrations WHERE name LIKE '%' || v_group.kon || '%') INTO v_in_use;
    CONTINUE WHEN v_in_use;

    FOREACH v_object IN ARRAY v_group.functions LOOP
      BEGIN
        EXECUTE 'DROP FUNCTION IF EXISTS public.' || v_object || ' RESTRICT';
      EXCEPTION WHEN dependent_objects_still_exist THEN
        NULL; -- a trigger runs it: someone keeps the table by hand
      END;
    END LOOP;

    FOREACH v_object IN ARRAY v_group.types LOOP
      BEGIN
        EXECUTE format('DROP TYPE IF EXISTS public.%I RESTRICT', v_object);
      EXCEPTION WHEN dependent_objects_still_exist THEN
        NULL; -- a column has that type
      END;
    END LOOP;
  END LOOP;
END $$;
