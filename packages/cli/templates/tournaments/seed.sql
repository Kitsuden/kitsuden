-- Sample content for the tournaments template: one game, one single-elimination
-- tournament with four approved players (seeds 1 to 4), and the first set of
-- round 1 already reported. kon-esports builds the bracket from the participants'
-- seeds and replays the reported sets on it, so only those rows are stored.
--
-- Applied by `node scripts/kitsuden.mjs setup` with the migration role, after the
-- kons' migrations. Safe to run again: existing rows are left as they are.

INSERT INTO games (id, title, slug, excerpt, status)
VALUES ('5a3f0c1e-7b2d-4c11-9a00-000000000001', 'Starfall Tactics', 'starfall-tactics',
        'Turn-based squads under a broken sky.', 'published')
ON CONFLICT (id) DO NOTHING;

INSERT INTO esports_tournaments
  (id, title, game_id, format, max_participants, status, bracket_format, seed_method, rules_text)
VALUES ('7c2e4b10-1d3a-4f5e-8b00-000000000001', 'Spring Open 2027',
        '5a3f0c1e-7b2d-4c11-9a00-000000000001', '1v1', 8, 'InProgress',
        'single_elimination', 'as_entered', 'Best of three. Finals best of five.')
ON CONFLICT (id) DO NOTHING;

INSERT INTO esports_players (id, alias, country)
VALUES
  ('7c2e4b10-1d3a-4f5e-8b00-0000000000a1', 'Kestrel', 'PA'),
  ('7c2e4b10-1d3a-4f5e-8b00-0000000000a2', 'Marlowe', 'MX'),
  ('7c2e4b10-1d3a-4f5e-8b00-0000000000a3', 'Juno', 'CL'),
  ('7c2e4b10-1d3a-4f5e-8b00-0000000000a4', 'Pike', 'ES')
ON CONFLICT (id) DO NOTHING;

INSERT INTO esports_tournament_participants (id, tournament_id, player_id, status, seed)
VALUES
  ('7c2e4b10-1d3a-4f5e-8b00-0000000000b1', '7c2e4b10-1d3a-4f5e-8b00-000000000001', '7c2e4b10-1d3a-4f5e-8b00-0000000000a1', 'Approved', 1),
  ('7c2e4b10-1d3a-4f5e-8b00-0000000000b2', '7c2e4b10-1d3a-4f5e-8b00-000000000001', '7c2e4b10-1d3a-4f5e-8b00-0000000000a2', 'Approved', 2),
  ('7c2e4b10-1d3a-4f5e-8b00-0000000000b3', '7c2e4b10-1d3a-4f5e-8b00-000000000001', '7c2e4b10-1d3a-4f5e-8b00-0000000000a3', 'Approved', 3),
  ('7c2e4b10-1d3a-4f5e-8b00-0000000000b4', '7c2e4b10-1d3a-4f5e-8b00-000000000001', '7c2e4b10-1d3a-4f5e-8b00-0000000000a4', 'Approved', 4)
ON CONFLICT (id) DO NOTHING;

-- Round 1, first set (W1M1: seed 1 against seed 4), won 2-1 by Kestrel.
INSERT INTO esports_matches
  (id, tournament_id, round, match_order, bracket_match_id, bracket_side,
   participant_1_id, participant_2_id, participant_1_score, participant_2_score, winner_id, status)
VALUES ('7c2e4b10-1d3a-4f5e-8b00-0000000000c1', '7c2e4b10-1d3a-4f5e-8b00-000000000001', 1, 1,
        'W1M1', 'winners',
        '7c2e4b10-1d3a-4f5e-8b00-0000000000b1', '7c2e4b10-1d3a-4f5e-8b00-0000000000b4', 2, 1,
        '7c2e4b10-1d3a-4f5e-8b00-0000000000b1', 'Completed')
ON CONFLICT (id) DO NOTHING;
