-- Task contoh (opsional), sepadan dengan seed di server.js.
-- Aman dijalankan berulang: id tetap + INSERT OR IGNORE.
--
--   npx wrangler d1 execute today-workspace --local --file=./seed.sql
--   npx wrangler d1 execute today-workspace --remote --file=./seed.sql

INSERT OR IGNORE INTO tasks (id, title, note, status, position) VALUES
  ('sample-01', 'Review Q4 design tokens', 'Audit the colour and type scales before handoff.', 'todo', 0),
  ('sample-02', 'Outline onboarding email sequence', 'Five touchpoints, warm and concise.', 'todo', 1),
  ('sample-03', 'Book studio time for the shoot', '', 'todo', 2),
  ('sample-04', 'Refresh the landing page hero', 'Waiting on the final copy pass.', 'progress', 0),
  ('sample-05', 'Sync with the growth team', 'Align on the launch timeline.', 'progress', 1),
  ('sample-06', 'Ship the analytics dashboard', '', 'done', 0),
  ('sample-07', 'Publish changelog v2.4', '', 'done', 1);

INSERT INTO meta (key, value) VALUES ('seeded', '1') ON CONFLICT(key) DO NOTHING;
