-- "Sign in with a code" in the online Clip Studio: a browser shows a short code, and Clip Studio
-- on the author's computer, which holds the studio token, approves it. A row lives 10 minutes and
-- is deleted when the browser signs in. The browser's own secret is stored only as a hash.
CREATE TABLE quiz_studio_logins (
  code TEXT PRIMARY KEY,
  secret_hash TEXT NOT NULL UNIQUE,
  approved INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

INSERT INTO quiz_schema_migrations (version, applied_at, description) VALUES (7, CAST(strftime('%s','now') AS INTEGER)*1000, 'online studio sign-in with a code');
