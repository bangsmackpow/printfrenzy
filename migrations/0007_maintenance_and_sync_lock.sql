-- Generic short-lived distributed lock table (e.g. Wix sync concurrency guard)
CREATE TABLE IF NOT EXISTS app_locks (
  lock_key TEXT PRIMARY KEY,
  lock_token TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Composite index to serve active-batch queue queries without scanning completed/archived orders
CREATE INDEX IF NOT EXISTS idx_orders_status_order_number ON orders(status, order_number);
