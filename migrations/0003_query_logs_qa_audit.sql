-- Migration 0003: Full Q&A Audit Columns on query_logs (zero PII)
ALTER TABLE query_logs ADD COLUMN message_id TEXT;
ALTER TABLE query_logs ADD COLUMN response_text TEXT;
ALTER TABLE query_logs ADD COLUMN is_fallback INTEGER NOT NULL DEFAULT 0;
ALTER TABLE query_logs ADD COLUMN disambiguated INTEGER NOT NULL DEFAULT 0;
ALTER TABLE query_logs ADD COLUMN feedback TEXT;

CREATE INDEX IF NOT EXISTS idx_query_logs_fallback ON query_logs(is_fallback);
CREATE INDEX IF NOT EXISTS idx_query_logs_disambiguated ON query_logs(disambiguated);
CREATE INDEX IF NOT EXISTS idx_query_logs_feedback ON query_logs(feedback);
CREATE INDEX IF NOT EXISTS idx_query_logs_message_id ON query_logs(message_id);
