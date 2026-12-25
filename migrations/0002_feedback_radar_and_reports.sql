-- Migration 0002: Anonymous Assistant Feedback Radar & HUB Update/Error Reports
CREATE TABLE IF NOT EXISTS feedback_radar (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  query TEXT NOT NULL,
  matched_flag INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL CHECK (source IN ('fallback', 'downvote')),
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_feedback_radar_created ON feedback_radar(created_at);
CREATE INDEX IF NOT EXISTS idx_feedback_radar_source ON feedback_radar(source);

CREATE TABLE IF NOT EXISTS update_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_section TEXT NOT NULL,
  description TEXT NOT NULL,
  page_path TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_update_reports_created ON update_reports(created_at);
