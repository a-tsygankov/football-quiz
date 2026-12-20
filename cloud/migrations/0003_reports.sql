-- Football Quiz: players report questions they think are wrong, unclear or too easy.
-- Shares the D1 database with other apps; every quiz table starts with quiz_.
CREATE TABLE quiz_question_reports (
  game_id TEXT NOT NULL,
  pack_id TEXT NOT NULL,
  episode_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  question_id TEXT NOT NULL,
  reason TEXT NOT NULL,          -- wrong | unclear | easy
  created_at TEXT NOT NULL,
  PRIMARY KEY (game_id, episode_id, question_id)
);
CREATE INDEX quiz_question_reports_by_question ON quiz_question_reports (pack_id, episode_id, version, question_id);

INSERT INTO quiz_schema_migrations (version, applied_at, description) VALUES (3, CAST(strftime('%s', 'now') AS INTEGER) * 1000, 'question reports');
