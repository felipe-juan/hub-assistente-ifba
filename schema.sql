CREATE TABLE IF NOT EXISTS query_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT,
  message_id TEXT,
  message TEXT NOT NULL,
  normalized_subject TEXT NOT NULL,
  intent TEXT,
  response_text TEXT,
  is_fallback INTEGER NOT NULL DEFAULT 0,
  disambiguated INTEGER NOT NULL DEFAULT 0,
  feedback TEXT,
  route TEXT,
  data_version TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_query_logs_created ON query_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_query_logs_subject ON query_logs(normalized_subject);
CREATE INDEX IF NOT EXISTS idx_query_logs_fallback ON query_logs(is_fallback);
CREATE INDEX IF NOT EXISTS idx_query_logs_disambiguated ON query_logs(disambiguated);
CREATE INDEX IF NOT EXISTS idx_query_logs_feedback ON query_logs(feedback);
CREATE INDEX IF NOT EXISTS idx_query_logs_message_id ON query_logs(message_id);

CREATE TABLE IF NOT EXISTS feedback_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT,
  message_id TEXT,
  value TEXT NOT NULL,
  reason_code TEXT,
  comment TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS feedback_radar (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  query TEXT NOT NULL,
  matched_flag INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL CHECK (source IN ('fallback', 'downvote')),
  reason TEXT,
  route TEXT,
  item_ref TEXT,
  data_version TEXT,
  reason_chip TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_feedback_radar_created ON feedback_radar(created_at);
CREATE INDEX IF NOT EXISTS idx_feedback_radar_source ON feedback_radar(source);
CREATE INDEX IF NOT EXISTS idx_feedback_radar_item_ref ON feedback_radar(item_ref);
CREATE INDEX IF NOT EXISTS idx_feedback_radar_reason ON feedback_radar(reason_chip);

CREATE TABLE IF NOT EXISTS update_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_section TEXT NOT NULL,
  description TEXT NOT NULL,
  page_path TEXT,
  route TEXT,
  item_ref TEXT,
  data_version TEXT,
  reason_chip TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_update_reports_created ON update_reports(created_at);
CREATE INDEX IF NOT EXISTS idx_update_reports_item_ref ON update_reports(item_ref);
CREATE INDEX IF NOT EXISTS idx_update_reports_reason ON update_reports(reason_chip);
