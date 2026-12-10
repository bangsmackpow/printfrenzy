-- 0005_security_and_indexes.sql
-- 1. Recreate ephemeral rate_limits table with a UUID primary key so concurrent
--    same-second requests cannot collide and bypass the limiter.
DROP TABLE IF EXISTS rate_limits;
CREATE TABLE rate_limits (
    id TEXT PRIMARY KEY,
    ip TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    timestamp INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_limits_lookup ON rate_limits (ip, endpoint, timestamp);
CREATE INDEX IF NOT EXISTS idx_rate_limits_timestamp ON rate_limits (timestamp);

-- 2. Add lock_token ownership column to shipment_locks so a timed-out worker's
--    finally block cannot delete a newer active purchase claim.
ALTER TABLE shipment_locks ADD COLUMN lock_token TEXT;

-- 3. Add missing hot-path indexes for CSV dedup, shipment status lookup, and
--    case-insensitive user email lookup.
CREATE INDEX IF NOT EXISTS idx_orders_source_order_number ON orders (source_order_number);
CREATE INDEX IF NOT EXISTS idx_shipments_order_customer_created ON shipments (order_number, customer_name, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email));
