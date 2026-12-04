-- Sample content for the worlds template: the wiki of one world (three pages that
-- link to each other), its map, with two kinds of marker, and its lore: typed
-- entities linked to those pages and markers, relations between them and a timeline
-- on the world's own calendar. The map's image is site/public/maps/aldora.svg:
-- replace it with your own and edit the map in the panel.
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

-- ── Lore (kon-lore) ─────────────────────────────────────────────────────────────
-- Aldora's calendar has eight months and two eras; years are absolute (year 312 is
-- the first year of the Crowned Age). Entities point at the wiki pages and markers
-- above by id. The relation types are kon-lore's defaults, the ones a world created
-- through the API starts with.

INSERT INTO lore_worlds (id, slug, name, description, calendar)
VALUES ('a1d0a000-0000-4000-8000-000000000001', 'aldora', 'Aldora',
        'A river kingdom of salt towns and drowned bells.',
        '{"months":[{"name":"Thaw","days":40},{"name":"Seedfall","days":45},{"name":"Highsun","days":45},{"name":"Saltmonth","days":45},{"name":"Harvest","days":45},{"name":"Frostfall","days":45},{"name":"Deepwinter","days":45},{"name":"Ebb","days":55}],"weekdays":["Firstday","Tideday","Saltday","Bellday","Ferryday","Restday"],"eras":[{"slug":"age-of-tides","name":"Age of Tides","abbreviation":"AT","startYear":1,"endYear":311},{"slug":"crowned-age","name":"Crowned Age","abbreviation":"CA","startYear":312,"endYear":null}]}'::jsonb)
ON CONFLICT DO NOTHING;

INSERT INTO lore_relation_types (id, world_id, slug, label, inverse_label, is_symmetric, from_types, to_types)
VALUES
  ('a1d0a000-0000-4000-8001-000000000001', 'a1d0a000-0000-4000-8000-000000000001', 'child-of', 'child of', 'parent of', false, '{character}', '{character}'),
  ('a1d0a000-0000-4000-8001-000000000002', 'a1d0a000-0000-4000-8000-000000000001', 'sibling-of', 'sibling of', 'sibling of', true, '{character}', '{character}'),
  ('a1d0a000-0000-4000-8001-000000000003', 'a1d0a000-0000-4000-8000-000000000001', 'spouse-of', 'spouse of', 'spouse of', true, '{character}', '{character}'),
  ('a1d0a000-0000-4000-8001-000000000004', 'a1d0a000-0000-4000-8000-000000000001', 'member-of', 'member of', 'has member', false, '{character,faction}', '{faction}'),
  ('a1d0a000-0000-4000-8001-000000000005', 'a1d0a000-0000-4000-8000-000000000001', 'leader-of', 'leader of', 'led by', false, '{character}', '{faction,place}'),
  ('a1d0a000-0000-4000-8001-000000000006', 'a1d0a000-0000-4000-8000-000000000001', 'ally-of', 'ally of', 'ally of', true, '{}', '{}'),
  ('a1d0a000-0000-4000-8001-000000000007', 'a1d0a000-0000-4000-8000-000000000001', 'enemy-of', 'enemy of', 'enemy of', true, '{}', '{}'),
  ('a1d0a000-0000-4000-8001-000000000008', 'a1d0a000-0000-4000-8000-000000000001', 'located-in', 'located in', 'contains', false, '{}', '{place}'),
  ('a1d0a000-0000-4000-8001-000000000009', 'a1d0a000-0000-4000-8000-000000000001', 'owns', 'owns', 'owned by', false, '{character,faction}', '{item,place}'),
  ('a1d0a000-0000-4000-8001-000000000010', 'a1d0a000-0000-4000-8000-000000000001', 'took-part-in', 'took part in', 'involved', false, '{}', '{event}')
ON CONFLICT DO NOTHING;

INSERT INTO lore_entities (id, world_id, type, slug, name, summary, fields, wiki_page_id, map_marker_id)
VALUES
  ('a1d0a000-0000-4000-8002-000000000001', 'a1d0a000-0000-4000-8000-000000000001', 'character', 'queen-ysolde', 'Queen Ysolde',
   'Third queen of the River Kingdom. She has never seen the sea.',
   '{"occupation":"Queen of Aldora","status":"alive","custom":{"seat":"Highwater"}}', 'sample-aldora-ysolde', NULL),
  ('a1d0a000-0000-4000-8002-000000000002', 'a1d0a000-0000-4000-8000-000000000001', 'character', 'queen-maelis', 'Queen Maelis',
   'Second queen of the River Kingdom, who led Saltmarsh out of the Great Flood as a girl.',
   '{"occupation":"Queen of Aldora","status":"dead"}', NULL, NULL),
  ('a1d0a000-0000-4000-8002-000000000003', 'a1d0a000-0000-4000-8000-000000000001', 'place', 'the-river-kingdom', 'The River Kingdom',
   'One river from the hills to the sea, and every town along it.',
   '{"kind":"kingdom","government":"monarchy"}', 'sample-aldora-kingdom', NULL),
  ('a1d0a000-0000-4000-8002-000000000004', 'a1d0a000-0000-4000-8000-000000000001', 'place', 'saltmarsh', 'Saltmarsh',
   'A town built on salt flats at the mouth of the river.',
   '{"kind":"town","population":4200,"climate":"wet and windy"}', 'sample-aldora-saltmarsh', 'sample-aldora-m1'),
  ('a1d0a000-0000-4000-8002-000000000005', 'a1d0a000-0000-4000-8000-000000000001', 'place', 'highwater', 'Highwater',
   'The capital, where the river is still narrow enough to bridge.',
   '{"kind":"capital"}', NULL, 'sample-aldora-m2'),
  ('a1d0a000-0000-4000-8002-000000000006', 'a1d0a000-0000-4000-8000-000000000001', 'faction', 'the-salt-guild', 'The Salt Guild',
   'The pans, the boats and the ledgers of Saltmarsh.',
   '{"kind":"guild","motto":"Salt before coin","status":"active"}', NULL, NULL),
  ('a1d0a000-0000-4000-8002-000000000007', 'a1d0a000-0000-4000-8000-000000000001', 'item', 'the-drowned-bell', 'The Drowned Bell',
   'A temple bell under the tide line. Fishermen say it still rings at the spring ebb.',
   '{"kind":"temple bell","material":"bronze","status":"lost"}', NULL, 'sample-aldora-m3'),
  ('a1d0a000-0000-4000-8002-000000000008', 'a1d0a000-0000-4000-8000-000000000001', 'event', 'the-great-flood', 'The Great Flood',
   'The winter the sea came up the river and took the old temple.',
   '{"kind":"disaster","outcome":"Saltmarsh rebuilt on the flats"}', NULL, NULL)
ON CONFLICT DO NOTHING;

-- A symmetric relation (ally of) is stored once, with the lower id as from_id.
INSERT INTO lore_relations (id, world_id, type_id, from_id, to_id, note)
VALUES
  ('a1d0a000-0000-4000-8003-000000000001', 'a1d0a000-0000-4000-8000-000000000001', 'a1d0a000-0000-4000-8001-000000000001',
   'a1d0a000-0000-4000-8002-000000000001', 'a1d0a000-0000-4000-8002-000000000002', ''),
  ('a1d0a000-0000-4000-8003-000000000002', 'a1d0a000-0000-4000-8000-000000000001', 'a1d0a000-0000-4000-8001-000000000005',
   'a1d0a000-0000-4000-8002-000000000001', 'a1d0a000-0000-4000-8002-000000000003', 'Crowned in 60 CA'),
  ('a1d0a000-0000-4000-8003-000000000003', 'a1d0a000-0000-4000-8000-000000000001', 'a1d0a000-0000-4000-8001-000000000008',
   'a1d0a000-0000-4000-8002-000000000004', 'a1d0a000-0000-4000-8002-000000000003', ''),
  ('a1d0a000-0000-4000-8003-000000000004', 'a1d0a000-0000-4000-8000-000000000001', 'a1d0a000-0000-4000-8001-000000000008',
   'a1d0a000-0000-4000-8002-000000000005', 'a1d0a000-0000-4000-8002-000000000003', ''),
  ('a1d0a000-0000-4000-8003-000000000005', 'a1d0a000-0000-4000-8000-000000000001', 'a1d0a000-0000-4000-8001-000000000008',
   'a1d0a000-0000-4000-8002-000000000006', 'a1d0a000-0000-4000-8002-000000000004', ''),
  ('a1d0a000-0000-4000-8003-000000000006', 'a1d0a000-0000-4000-8000-000000000001', 'a1d0a000-0000-4000-8001-000000000008',
   'a1d0a000-0000-4000-8002-000000000007', 'a1d0a000-0000-4000-8002-000000000004', 'Under the tide line, off the flats'),
  ('a1d0a000-0000-4000-8003-000000000007', 'a1d0a000-0000-4000-8000-000000000001', 'a1d0a000-0000-4000-8001-000000000010',
   'a1d0a000-0000-4000-8002-000000000002', 'a1d0a000-0000-4000-8002-000000000008', ''),
  ('a1d0a000-0000-4000-8003-000000000008', 'a1d0a000-0000-4000-8000-000000000001', 'a1d0a000-0000-4000-8001-000000000006',
   'a1d0a000-0000-4000-8002-000000000001', 'a1d0a000-0000-4000-8002-000000000006', 'Paid in salt, not in coin')
ON CONFLICT DO NOTHING;

INSERT INTO lore_events (id, world_id, title, summary, start_year, start_month, start_day, end_year, end_month, end_day, entity_id)
VALUES
  ('a1d0a000-0000-4000-8004-000000000001', 'a1d0a000-0000-4000-8000-000000000001', 'The Great Flood',
   'The sea comes up the river for five weeks. The old temple and its bell are lost.',
   287, 6, 4, 287, 7, 12, 'a1d0a000-0000-4000-8002-000000000008'),
  ('a1d0a000-0000-4000-8004-000000000002', 'a1d0a000-0000-4000-8000-000000000001', 'The Crowning at Highwater',
   'The river towns swear to one crown. The Crowned Age begins.',
   312, 1, 1, NULL, NULL, NULL, NULL),
  ('a1d0a000-0000-4000-8004-000000000003', 'a1d0a000-0000-4000-8000-000000000001', 'The Salt Guild is chartered',
   'Saltmarsh''s pan owners write one ledger and one price.',
   330, 4, NULL, NULL, NULL, NULL, NULL),
  ('a1d0a000-0000-4000-8004-000000000004', 'a1d0a000-0000-4000-8000-000000000001', 'Ysolde is crowned',
   'Maelis''s granddaughter takes the crown at Highwater.',
   371, 3, 20, NULL, NULL, NULL, NULL),
  ('a1d0a000-0000-4000-8004-000000000005', 'a1d0a000-0000-4000-8000-000000000001', 'The salt tithe',
   'Saltmarsh pays its tithe to the queen in salt, not in coin.',
   374, NULL, NULL, NULL, NULL, NULL, NULL)
ON CONFLICT DO NOTHING;

INSERT INTO lore_event_entities (id, event_id, entity_id, role)
VALUES
  ('a1d0a000-0000-4000-8005-000000000001', 'a1d0a000-0000-4000-8004-000000000001', 'a1d0a000-0000-4000-8002-000000000002', 'led the evacuation'),
  ('a1d0a000-0000-4000-8005-000000000002', 'a1d0a000-0000-4000-8004-000000000001', 'a1d0a000-0000-4000-8002-000000000004', 'flooded'),
  ('a1d0a000-0000-4000-8005-000000000003', 'a1d0a000-0000-4000-8004-000000000001', 'a1d0a000-0000-4000-8002-000000000007', 'lost'),
  ('a1d0a000-0000-4000-8005-000000000004', 'a1d0a000-0000-4000-8004-000000000002', 'a1d0a000-0000-4000-8002-000000000003', 'founded'),
  ('a1d0a000-0000-4000-8005-000000000005', 'a1d0a000-0000-4000-8004-000000000002', 'a1d0a000-0000-4000-8002-000000000005', 'capital'),
  ('a1d0a000-0000-4000-8005-000000000006', 'a1d0a000-0000-4000-8004-000000000003', 'a1d0a000-0000-4000-8002-000000000006', 'chartered'),
  ('a1d0a000-0000-4000-8005-000000000007', 'a1d0a000-0000-4000-8004-000000000004', 'a1d0a000-0000-4000-8002-000000000001', 'crowned'),
  ('a1d0a000-0000-4000-8005-000000000008', 'a1d0a000-0000-4000-8004-000000000004', 'a1d0a000-0000-4000-8002-000000000005', ''),
  ('a1d0a000-0000-4000-8005-000000000009', 'a1d0a000-0000-4000-8004-000000000005', 'a1d0a000-0000-4000-8002-000000000001', 'receives the tithe'),
  ('a1d0a000-0000-4000-8005-000000000010', 'a1d0a000-0000-4000-8004-000000000005', 'a1d0a000-0000-4000-8002-000000000004', 'pays the tithe'),
  ('a1d0a000-0000-4000-8005-000000000011', 'a1d0a000-0000-4000-8004-000000000005', 'a1d0a000-0000-4000-8002-000000000006', '')
ON CONFLICT DO NOTHING;
