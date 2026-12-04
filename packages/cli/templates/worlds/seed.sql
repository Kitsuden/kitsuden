-- Sample content for the worlds template: the wiki of one world (three pages that
-- link to each other) and its map, with two kinds of marker. The map's image is
-- site/public/maps/aldora.svg: replace it with your own and edit the map in the panel.
--
-- Applied by `node scripts/kitsuden.mjs setup` with the migration role, after the
-- kons' migrations. Safe to run again: existing rows are left as they are.

INSERT INTO wikis (id, slug, title, description)
VALUES ('sample-aldora', 'aldora', 'Aldora',
        'A river kingdom of salt towns and drowned bells.')
ON CONFLICT (id) DO NOTHING;

INSERT INTO wiki_pages (id, wiki_id, slug, title, current_revision)
VALUES
  ('sample-aldora-kingdom', 'sample-aldora', 'the-river-kingdom', 'The River Kingdom', 1),
  ('sample-aldora-saltmarsh', 'sample-aldora', 'saltmarsh', 'Saltmarsh', 1),
  ('sample-aldora-ysolde', 'sample-aldora', 'queen-ysolde', 'Queen Ysolde', 1)
ON CONFLICT (id) DO NOTHING;

INSERT INTO wiki_revisions (id, page_id, number, content, summary)
VALUES
  ('sample-aldora-kingdom-1', 'sample-aldora-kingdom', 1,
   E'Aldora follows one river from the hills to the sea. [[Queen Ysolde]] rules it from Highwater.\n\nIts richest town is [[Saltmarsh]].',
   'Sample content'),
  ('sample-aldora-saltmarsh-1', 'sample-aldora-saltmarsh', 1,
   E'A town built on salt flats at the mouth of the river.\n\nIt pays its tithe to [[Queen Ysolde]] in salt, not in coin.',
   'Sample content'),
  ('sample-aldora-ysolde-1', 'sample-aldora-ysolde', 1,
   E'Third queen of [[The River Kingdom]]. She has never seen the sea.',
   'Sample content')
ON CONFLICT (id) DO NOTHING;

INSERT INTO wiki_links (id, wiki_id, from_slug, to_slug)
VALUES
  ('sample-aldora-l1', 'sample-aldora', 'the-river-kingdom', 'queen-ysolde'),
  ('sample-aldora-l2', 'sample-aldora', 'the-river-kingdom', 'saltmarsh'),
  ('sample-aldora-l3', 'sample-aldora', 'saltmarsh', 'queen-ysolde'),
  ('sample-aldora-l4', 'sample-aldora', 'queen-ysolde', 'the-river-kingdom')
ON CONFLICT (id) DO NOTHING;

INSERT INTO game_maps (id, slug, name, definition)
VALUES ('sample-aldora-map', 'aldora', 'Aldora',
        '{"id":"sample-aldora-map","name":"Aldora","imageUrl":"/maps/aldora.svg","aspectRatio":1.5,"layers":[{"id":"surface","name":"Surface"}]}'::jsonb)
ON CONFLICT (id) DO NOTHING;

INSERT INTO map_categories (id, map_id, category_id, name, icon, color)
VALUES
  ('sample-aldora-towns', 'sample-aldora-map', 'town', 'Towns', NULL, '#2563eb'),
  ('sample-aldora-landmarks', 'sample-aldora-map', 'landmark', 'Landmarks', NULL, '#d97706')
ON CONFLICT (id) DO NOTHING;

INSERT INTO map_markers (id, map_id, layer_id, category_id, x, y, title, body)
VALUES
  ('sample-aldora-m1', 'sample-aldora-map', 'surface', 'town', 0.78, 0.62, 'Saltmarsh', 'Salt town at the river mouth.'),
  ('sample-aldora-m2', 'sample-aldora-map', 'surface', 'town', 0.30, 0.30, 'Highwater', 'Seat of Queen Ysolde.'),
  ('sample-aldora-m3', 'sample-aldora-map', 'surface', 'landmark', 0.60, 0.80, 'The Drowned Bell', 'A temple bell under the tide line.')
ON CONFLICT (id) DO NOTHING;
