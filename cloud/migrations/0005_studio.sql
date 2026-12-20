-- The online Clip Studio (/studio/): draft packs the designer saves episodes into before
-- publishing, and the player and team catalog it learns from Wikidata. Draft clips live in
-- R2 under their SHA-256, like published ones, so publishing a draft uploads nothing.
CREATE TABLE quiz_studio_packs (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- The last publish of this draft as JSON {at, episodes: {id: version}}, or NULL.
  published TEXT
);

CREATE TABLE quiz_studio_episodes (
  pack_id TEXT NOT NULL,
  id TEXT NOT NULL,
  position INTEGER NOT NULL,
  -- The episode in pack format 1, with clip keys as media.
  data TEXT NOT NULL,
  -- How it was cut: source title, range, crop, filter, resolution and masks (like studio.json).
  studio TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (pack_id, id)
);

-- Catalog entities found on Wikidata (the seed ships with the Worker).
CREATE TABLE quiz_studio_entities (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO quiz_schema_migrations (version, applied_at, description) VALUES (5, CAST(strftime('%s','now') AS INTEGER)*1000, 'online studio drafts and catalog');
