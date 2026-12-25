-- Migration 0004: Context-aware telemetry & priority radar columns (zero PII)
-- Additive-only migration for hub-assistente-db

ALTER TABLE update_reports ADD COLUMN route TEXT;
ALTER TABLE update_reports ADD COLUMN item_ref TEXT;
ALTER TABLE update_reports ADD COLUMN data_version TEXT;
ALTER TABLE update_reports ADD COLUMN reason_chip TEXT;

ALTER TABLE feedback_radar ADD COLUMN route TEXT;
ALTER TABLE feedback_radar ADD COLUMN item_ref TEXT;
ALTER TABLE feedback_radar ADD COLUMN data_version TEXT;
ALTER TABLE feedback_radar ADD COLUMN reason_chip TEXT;

ALTER TABLE query_logs ADD COLUMN route TEXT;
ALTER TABLE query_logs ADD COLUMN data_version TEXT;

CREATE INDEX IF NOT EXISTS idx_update_reports_item_ref ON update_reports(item_ref);
CREATE INDEX IF NOT EXISTS idx_update_reports_reason ON update_reports(reason_chip);
CREATE INDEX IF NOT EXISTS idx_feedback_radar_item_ref ON feedback_radar(item_ref);
CREATE INDEX IF NOT EXISTS idx_feedback_radar_reason ON feedback_radar(reason_chip);
