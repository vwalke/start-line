-- migrations/0006_boat_logs.sql
-- Additive only: four new tables, nothing existing is altered.
-- Apply to Preview first, then production BEFORE the code that reads it.

CREATE TABLE log_days (
  id TEXT PRIMARY KEY,                    -- random, 10 chars
  day TEXT NOT NULL,                      -- 'YYYY-MM-DD', US Eastern
  lat REAL NOT NULL,                      -- bucket center, rounded to 0.01 deg
  lon REAL NOT NULL,
  place TEXT NOT NULL,                    -- geocoded, e.g. 'Annapolis, MD'
  title TEXT,                             -- edited name; NULL = show place
  title_by TEXT REFERENCES users (id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX log_days_day ON log_days (day, lat, lon);

CREATE TABLE log_files (                  -- one row per uploaded .vkx
  id TEXT PRIMARY KEY,
  day_id TEXT NOT NULL REFERENCES log_days (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  sail TEXT NOT NULL,                     -- normalized sail number, typed by the uploader
  boat_class TEXT,                        -- optional, from the class list
  source_sha TEXT NOT NULL,               -- SHA-256 of the original file
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'hidden')),
  uploaded_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX log_files_sha ON log_files (source_sha);
CREATE INDEX log_files_day ON log_files (day_id);
CREATE INDEX log_files_user ON log_files (user_id, uploaded_at);

CREATE TABLE log_races (                  -- a start, as the boats' timers recorded it
  id TEXT PRIMARY KEY,
  day_id TEXT NOT NULL REFERENCES log_days (id),
  gun_ms INTEGER NOT NULL,                -- median of the boats' guns
  lat REAL NOT NULL,                      -- fleet position at the gun
  lon REAL NOT NULL,
  fleet TEXT,                             -- optional class label
  label TEXT,                             -- edited, e.g. 'Race 4'; NULL = show start time
  label_by TEXT REFERENCES users (id),
  line_json TEXT,                         -- start line from pings, cached
  feed_event TEXT,                        -- set when Vakaros access returns
  feed_div TEXT,
  feed_race TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX log_races_day ON log_races (day_id, gun_ms);

CREATE TABLE log_entries (                -- one boat in one race
  race_id TEXT NOT NULL REFERENCES log_races (id) ON DELETE CASCADE,
  file_id TEXT NOT NULL REFERENCES log_files (id) ON DELETE CASCADE,
  gun_ms INTEGER NOT NULL,                -- this boat's own gun
  r2_key TEXT NOT NULL,
  payload_sha TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  rate_hz REAL,
  t0 INTEGER NOT NULL,
  t1 INTEGER NOT NULL,
  flags TEXT,                             -- JSON: timer offset, moved by uploader, estimated end
  verified INTEGER NOT NULL DEFAULT 0,    -- 1 once checked against the feed
  PRIMARY KEY (race_id, file_id)
);
CREATE INDEX log_entries_file ON log_entries (file_id);
