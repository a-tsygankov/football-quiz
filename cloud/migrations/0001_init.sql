-- Football Quiz cloud schema 1. Episodes are versioned: republishing a changed
-- episode adds a version, and answers stay tied to the version that was played.

CREATE TABLE packs (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  language TEXT,
  -- JSON array of [episodeId, version] in play order: the live content.
  episodes TEXT NOT NULL,
  published_at TEXT NOT NULL
);

CREATE TABLE episodes (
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

CREATE TABLE games (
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

CREATE TABLE plays (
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
CREATE TABLE question_stats (
  pack_id TEXT NOT NULL,
  episode_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  question_id TEXT NOT NULL,
  answered INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (pack_id, episode_id, version, question_id)
);

CREATE INDEX games_by_pack ON games (pack_id, created_at);
