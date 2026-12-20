-- The nightly question review (src/review.ts): calibrated difficulty from real answers, and
-- questions pulled from online play after enough "the answer is wrong" reports.
CREATE TABLE quiz_question_reviews (
  pack_id TEXT NOT NULL,
  episode_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  question_id TEXT NOT NULL,
  answered INTEGER NOT NULL,
  correct INTEGER NOT NULL,
  wrong_reports INTEGER NOT NULL,
  reports INTEGER NOT NULL,
  -- The difficulty the answers suggest (1-5), or NULL before enough answers.
  suggested INTEGER,
  pulled INTEGER NOT NULL DEFAULT 0,
  reviewed_at TEXT NOT NULL,
  PRIMARY KEY (pack_id, episode_id, version, question_id)
);

-- Questions pulled when the game started, as JSON {episodeId: [questionId]}, so a game keeps
-- the same questions until it ends even if the review changes.
ALTER TABLE quiz_games ADD COLUMN pulled TEXT NOT NULL DEFAULT '{}';

INSERT INTO quiz_schema_migrations (version, applied_at, description) VALUES (4, CAST(strftime('%s','now') AS INTEGER)*1000, 'question reviews');
