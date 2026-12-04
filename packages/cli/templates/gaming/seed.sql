-- Sample content for the gaming template: two published games, and a three-page
-- wiki for the first one (kon-wiki keeps each page's text as revisions, and the
-- [[links]] between pages in wiki_links, which is where backlinks come from).
--
-- Applied by `node scripts/kitsuden.mjs setup` with the migration role, after the
-- kons' migrations. Safe to run again: existing rows are left as they are.

INSERT INTO games (id, title, slug, subtitle, excerpt, developer, release_date, status)
VALUES
  ('5a3f0c1e-7b2d-4c11-9a00-000000000001', 'Starfall Tactics', 'starfall-tactics',
   'Turn-based squads under a broken sky',
   'Lead a squad of three across a shattered moon, one turn at a time.',
   'Lantern Bay Games', '2026-09-18', 'published'),
  ('5a3f0c1e-7b2d-4c11-9a00-000000000002', 'Moss and Lantern', 'moss-and-lantern',
   'A cosy night-garden builder',
   'Tend a garden that only grows after dark.',
   'Small Owl Studio', '2026-04-02', 'published')
ON CONFLICT (id) DO NOTHING;

INSERT INTO wikis (id, slug, title, description, game_id, game)
VALUES ('sample-starfall-wiki', 'starfall-tactics', 'Starfall Tactics Wiki',
        'Classes, missions and tips for Starfall Tactics.',
        '5a3f0c1e-7b2d-4c11-9a00-000000000001', 'starfall-tactics')
ON CONFLICT (id) DO NOTHING;

INSERT INTO wiki_pages (id, wiki_id, slug, title, current_revision)
VALUES
  ('sample-starfall-getting-started', 'sample-starfall-wiki', 'getting-started', 'Getting Started', 1),
  ('sample-starfall-classes', 'sample-starfall-wiki', 'classes', 'Classes', 1),
  ('sample-starfall-vanguard', 'sample-starfall-wiki', 'vanguard', 'Vanguard', 1)
ON CONFLICT (id) DO NOTHING;

INSERT INTO wiki_revisions (id, page_id, number, content, summary)
VALUES
  ('sample-starfall-getting-started-1', 'sample-starfall-getting-started', 1,
   E'Your first squad has one of each of the [[Classes|three classes]].\n\nPut the [[Vanguard]] in front: the others cannot take a hit.',
   'Sample content'),
  ('sample-starfall-classes-1', 'sample-starfall-classes', 1,
   E'Starfall Tactics has three classes:\n\n- [[Vanguard]]: holds the line.\n- [[Arcanist]]: hits hard from far away.\n- [[Warden]]: heals and shields.',
   'Sample content'),
  ('sample-starfall-vanguard-1', 'sample-starfall-vanguard', 1,
   E'The Vanguard carries a tower shield and takes the first hit of every fight.\n\nSee all [[Classes]].',
   'Sample content')
ON CONFLICT (id) DO NOTHING;

INSERT INTO wiki_links (id, wiki_id, from_slug, to_slug)
VALUES
  ('sample-starfall-l1', 'sample-starfall-wiki', 'getting-started', 'classes'),
  ('sample-starfall-l2', 'sample-starfall-wiki', 'getting-started', 'vanguard'),
  ('sample-starfall-l3', 'sample-starfall-wiki', 'classes', 'vanguard'),
  ('sample-starfall-l4', 'sample-starfall-wiki', 'classes', 'arcanist'),
  ('sample-starfall-l5', 'sample-starfall-wiki', 'classes', 'warden'),
  ('sample-starfall-l6', 'sample-starfall-wiki', 'vanguard', 'classes')
ON CONFLICT (id) DO NOTHING;
