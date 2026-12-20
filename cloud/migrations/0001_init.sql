-- Football Quiz cloud schema 1.
-- The database is shared with other apps (fc26-preview, later football-apps-db), so every
-- quiz table starts with quiz_, wrangler records applied files in quiz_d1_migrations
-- (migrations_table in wrangler.jsonc), and quiz_schema_migrations holds the quiz's own
-- schema version. Other apps keep their own tables and versions.
-- Episodes are versioned: republishing a changed
-- episode adds a version, and answers stay tied to the version that was played.

CREATE TABLE quiz_packs (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  language TEXT,
  -- JSON array of [episodeId, version] in play order: the live content.
  episodes TEXT NOT NULL,
  published_at TEXT NOT NULL
);

CREATE TABLE quiz_episodes (
  pack_id TEXT NOT NULL,
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  -- SHA-256 of the episode JSON, to skip unchanged episodes on republish.
  hash TEXT NOT NULL,
  -- The full pack-format episode, including correct answers. Never sent before lock-in.
  data TEXT NOT NULL,
  published_at TEXT NOT NULL,
  PRIMARY KEY (pack_id, id, version)
);

CREATE TABLE quiz_games (
  id TEXT PRIMARY KEY,
  pack_id TEXT NOT NULL,
  player TEXT NOT NULL,
  -- JSON array of [episodeId, version] frozen at game start.
  episodes TEXT NOT NULL,
  total INTEGER NOT NULL DEFAULT 0,
  streak INTEGER NOT NULL DEFAULT 0,
  best_streak INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE quiz_plays (
  game_id TEXT NOT NULL,
  episode_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  -- JSON: {"fiftyFifty": {questionId: [removed option ids]}, "era": true}
  hints TEXT NOT NULL DEFAULT '{}',
  answers TEXT,
  result TEXT,
  locked_at TEXT,
  PRIMARY KEY (game_id, episode_id)
);

-- Per-question answer counts for difficulty calibration in a later phase.
CREATE TABLE quiz_question_stats (
  pack_id TEXT NOT NULL,
  episode_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  question_id TEXT NOT NULL,
  answered INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (pack_id, episode_id, version, question_id)
);

CREATE INDEX quiz_games_by_pack ON quiz_games (pack_id, created_at);

CREATE TABLE quiz_schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at INTEGER NOT NULL,  -- Unix milliseconds
  description TEXT NOT NULL
);
INSERT INTO quiz_schema_migrations (version, applied_at, description) VALUES (1, CAST(strftime('%s', 'now') AS INTEGER) * 1000, 'initial schema');
