-- Finished party rooms, for the results history.
CREATE TABLE quiz_room_results (
  code TEXT NOT NULL,
  pack_id TEXT NOT NULL,
  preset TEXT NOT NULL,
  players TEXT NOT NULL,        -- JSON [{name, score, bestStreak, eliminated, drank}] in final order
  episodes INTEGER NOT NULL,    -- episodes played
  created_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  PRIMARY KEY (code, finished_at)
);
CREATE INDEX quiz_room_results_by_time ON quiz_room_results (finished_at DESC);

INSERT INTO quiz_schema_migrations (version, applied_at, description) VALUES (2, CAST(strftime('%s', 'now') AS INTEGER) * 1000, 'party room results');
