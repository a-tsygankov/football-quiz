-- YouTube links sent from the online Clip Studio (a phone). The Worker cannot download from
-- YouTube itself: Clip Studio on the author's computer claims a link, downloads it and uploads
-- the video to R2 as sources/<id>.mp4, where only a signed-in studio can read it. Rows and
-- videos are deleted a day after their last change.
CREATE TABLE quiz_studio_imports (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  -- queued, working, ready or failed
  status TEXT NOT NULL DEFAULT 'queued',
  phase TEXT NOT NULL DEFAULT '',
  percent REAL,
  title TEXT NOT NULL DEFAULT '',
  size INTEGER,
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX quiz_studio_imports_status ON quiz_studio_imports (status, created_at);

-- When the computer that downloads links last asked for work (one row, id 'computer').
CREATE TABLE quiz_studio_helpers (
  id TEXT PRIMARY KEY,
  seen_at TEXT NOT NULL
);

INSERT INTO quiz_schema_migrations (version, applied_at, description) VALUES (6, CAST(strftime('%s','now') AS INTEGER)*1000, 'YouTube links sent from the online studio');
