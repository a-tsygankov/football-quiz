-- Finished party rooms, for the results history.
CREATE TABLE room_results (
  code TEXT NOT NULL,
  pack_id TEXT NOT NULL,
  preset TEXT NOT NULL,
  players TEXT NOT NULL,        -- JSON [{name, score, bestStreak, eliminated, drank}] in final order
  episodes INTEGER NOT NULL,    -- episodes played
  created_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  PRIMARY KEY (code, finished_at)
);
CREATE INDEX room_results_by_time ON room_results (finished_at DESC);
