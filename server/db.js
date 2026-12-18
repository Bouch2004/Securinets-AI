// SQLite through Node's built-in driver (no native addon to install). One process owns the file.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from './config.js';

mkdirSync(dirname(config.dbPath), { recursive: true });
export const db = new DatabaseSync(config.dbPath);

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS players (
  id             INTEGER PRIMARY KEY,          -- the CTFd user id (names can change, ids can't)
  name           TEXT NOT NULL,
  team_id        INTEGER,
  team_name      TEXT,
  quota          INTEGER,                      -- NULL: use the QUOTA setting
  used           INTEGER NOT NULL DEFAULT 0,
  cooldown_until INTEGER NOT NULL DEFAULT 0,
  disabled       INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL,
  last_login_at  INTEGER,
  key_id         TEXT                          -- short sha256 of this player's Gemini key (server/keys.js)
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash   TEXT PRIMARY KEY,               -- sha256 of the cookie value; the value itself is never stored
  player_id    INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_player ON sessions(player_id);

CREATE TABLE IF NOT EXISTS conversations (
  id         TEXT PRIMARY KEY,
  player_id  INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS conversations_player ON conversations(player_id, updated_at);

CREATE TABLE IF NOT EXISTS messages (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  player_id       INTEGER NOT NULL,
  role            TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content         TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'done', -- done | stopped
  model           TEXT,
  created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_conversation ON messages(conversation_id, created_at);

CREATE TABLE IF NOT EXISTS audit (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  at        INTEGER NOT NULL,
  player_id INTEGER,
  event     TEXT NOT NULL,
  detail    TEXT
);
CREATE INDEX IF NOT EXISTS audit_at ON audit(at);
`);

// databases made before key_id existed
if (!db.prepare('PRAGMA table_info(players)').all().some((c) => c.name === 'key_id')) {
  db.exec('ALTER TABLE players ADD COLUMN key_id TEXT');
}
db.exec('CREATE INDEX IF NOT EXISTS players_key ON players(key_id)');

const auditStmt = db.prepare('INSERT INTO audit (at, player_id, event, detail) VALUES (?, ?, ?, ?)');
export function audit(playerId, event, detail) {
  auditStmt.run(Date.now(), playerId ?? null, event, detail === undefined ? null : JSON.stringify(detail));
}

export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
