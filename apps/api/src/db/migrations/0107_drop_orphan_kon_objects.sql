-- Functions and types of tables that left the core with 0061.
--
-- The core created the search functions of `blog_posts` and `games` (0022) and the enums of the
-- blog, games and streamers tables (drizzle/0000, 0031). 0061 dropped the tables but not these. They
-- belong to the account that runs startup, so installing kon-blog or kon-games from the panel failed:
-- its limited DDL role cannot replace a function or extend a type it does not own («must be owner of…»).
-- Each kon creates its own when it is installed.
--
-- One that something still uses stays (no CASCADE): that database has the kon, or kept its tables.

DO $$
DECLARE
  v_name text;
BEGIN
  FOREACH v_name IN ARRAY ARRAY['blog_posts_search_update', 'games_search_update'] LOOP
    BEGIN
      EXECUTE format('DROP FUNCTION IF EXISTS public.%I()', v_name);
    EXCEPTION WHEN dependent_objects_still_exist THEN NULL;
    END;
  END LOOP;

  FOREACH v_name IN ARRAY ARRAY[
    'blog_status', 'games_content_status',
    'tag_category', 'games_tag_category', 'streamer_platform', 'streamers_platform'
  ] LOOP
    BEGIN
      EXECUTE format('DROP TYPE IF EXISTS public.%I', v_name);
    EXCEPTION WHEN dependent_objects_still_exist THEN NULL;
    END;
  END LOOP;
END $$;
