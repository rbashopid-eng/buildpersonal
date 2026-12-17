-- Skema database "Today" untuk Cloudflare D1.
-- Struktur ini identik dengan yang dibuat server.js di data/workspace.db.
--
-- Import lokal (wrangler dev):
--   npx wrangler d1 execute today-workspace --local --file=./schema.sql
-- Import ke database Cloudflare (remote):
--   npx wrangler d1 execute today-workspace --remote --file=./schema.sql

CREATE TABLE IF NOT EXISTS tasks (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL DEFAULT '',
  note       TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'todo',
  position   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tasks_status_position ON tasks (status, position);
