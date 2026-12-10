-- 0006_hardening_and_indexes.sql
ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1;

DROP INDEX IF EXISTS idx_users_email_lower;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email));

CREATE TABLE IF NOT EXISTS webhook_events (
    event_id TEXT PRIMARY KEY,
    received_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_webhook_events_received_at ON webhook_events (received_at);

CREATE INDEX IF NOT EXISTS idx_notifications_order_id ON notifications (order_id);
CREATE INDEX IF NOT EXISTS idx_notifications_order_number ON notifications (order_number);
CREATE INDEX IF NOT EXISTS idx_notifications_read_timestamp ON notifications (read, timestamp);
CREATE INDEX IF NOT EXISTS idx_shipments_created_at ON shipments (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notification_subscriptions_stage ON notification_subscriptions (stage);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action_timestamp ON audit_logs (action_type, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user_timestamp ON audit_logs (user_email, timestamp DESC);
