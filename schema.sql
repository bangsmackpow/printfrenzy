-- schema.sql
CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    order_number TEXT,
    source_order_number TEXT,
    customer_name TEXT,
    product_name TEXT,
    variant TEXT,
    image_url TEXT,
    image_url2 TEXT,
    image_url3 TEXT,
    image_url4 TEXT,
    status TEXT DEFAULT 'RECEIVED',
    quantity INTEGER DEFAULT 1,
    notes TEXT,
    print_name TEXT,
    is_priority INTEGER DEFAULT 0,
    priority_by TEXT,
    priority_at DATETIME,
    priority_note TEXT,
    ordered_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT DEFAULT 'USER', -- 'ADMIN', 'USER'
    theme TEXT DEFAULT 'light',
    token_version INTEGER NOT NULL DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT,
    order_number TEXT,
    user_email TEXT,
    action_type TEXT,
    action TEXT,
    details TEXT,
    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(order_id) REFERENCES orders(id)
);

CREATE TABLE IF NOT EXISTS shipments (
    id TEXT PRIMARY KEY,
    order_number TEXT,
    customer_name TEXT,
    street TEXT,
    city TEXT,
    state TEXT,
    zip TEXT,
    tracking_number TEXT,
    label_url TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Atomic guard for shipping-label purchases (see migrations/0003). The INSERT of a
-- (order_number, customer_name) row is the claim; it is deleted once the purchase
-- completes, preventing concurrent double-charges on the same order.
CREATE TABLE IF NOT EXISTS shipment_locks (
    order_number TEXT NOT NULL,
    customer_name TEXT NOT NULL,
    lock_token TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (order_number, customer_name)
);

-- Generic short-lived distributed lock table (e.g. Wix sync concurrency guard)
CREATE TABLE IF NOT EXISTS app_locks (
    lock_key TEXT PRIMARY KEY,
    lock_token TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Batch-level priority flag. One row per order_number; independent of the
-- per-item priority columns on orders. A batch is priority if this row says so
-- OR any of its items is priority.
CREATE TABLE IF NOT EXISTS batch_priorities (
    order_number TEXT PRIMARY KEY,
    is_priority INTEGER DEFAULT 0,
    priority_by TEXT,
    priority_at DATETIME,
    priority_note TEXT
);

CREATE TABLE IF NOT EXISTS notification_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_email TEXT NOT NULL,
    stage TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_email, stage)
);

CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_email TEXT NOT NULL,
    order_id TEXT,
    order_number TEXT,
    customer_name TEXT,
    product_name TEXT,
    from_stage TEXT,
    to_stage TEXT NOT NULL,
    moved_by TEXT NOT NULL,
    read INTEGER DEFAULT 0,
    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_notifications_poll ON notifications (user_email, read, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_order_id ON notifications (order_id);
CREATE INDEX IF NOT EXISTS idx_notifications_order_number ON notifications (order_number);
CREATE INDEX IF NOT EXISTS idx_notifications_read_timestamp ON notifications (read, timestamp);
CREATE INDEX IF NOT EXISTS idx_notification_subscriptions_stage ON notification_subscriptions (stage);

CREATE INDEX IF NOT EXISTS idx_orders_status ON orders (status);
CREATE INDEX IF NOT EXISTS idx_orders_status_order_number ON orders (status, order_number);
CREATE INDEX IF NOT EXISTS idx_orders_order_number ON orders (order_number);
CREATE INDEX IF NOT EXISTS idx_orders_source_order_number ON orders (source_order_number);
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_is_priority ON orders (is_priority);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email));
CREATE INDEX IF NOT EXISTS idx_audit_logs_action_type ON audit_logs (action_type);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user_email ON audit_logs (user_email);
CREATE INDEX IF NOT EXISTS idx_audit_logs_timestamp ON audit_logs (timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action_timestamp ON audit_logs (action_type, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user_timestamp ON audit_logs (user_email, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_order_id ON audit_logs (order_id);
CREATE INDEX IF NOT EXISTS idx_shipments_order_number ON shipments (order_number);
CREATE INDEX IF NOT EXISTS idx_shipments_created_at ON shipments (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shipments_order_customer_created ON shipments (order_number, customer_name, created_at DESC);

CREATE TABLE IF NOT EXISTS webhook_events (
    event_id TEXT PRIMARY KEY,
    received_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_webhook_events_received_at ON webhook_events (received_at);

CREATE TABLE IF NOT EXISTS rate_limits (
    id TEXT PRIMARY KEY,
    ip TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    timestamp INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_lookup ON rate_limits (ip, endpoint, timestamp);
CREATE INDEX IF NOT EXISTS idx_rate_limits_timestamp ON rate_limits (timestamp);