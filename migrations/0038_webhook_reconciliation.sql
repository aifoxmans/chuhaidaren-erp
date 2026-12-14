-- Durable, idempotent targeted reconciliation; no business rows are deleted.
ALTER TABLE sync_jobs ADD COLUMN target_id TEXT;
ALTER TABLE sync_jobs ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sync_jobs ADD COLUMN next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE webhook_events ADD COLUMN delivery_key TEXT;
ALTER TABLE webhook_events ADD COLUMN processing_error TEXT;
CREATE UNIQUE INDEX uq_webhook_delivery ON webhook_events(platform_app_id, shop_id, delivery_key)
    WHERE delivery_key IS NOT NULL AND shop_id IS NOT NULL;
CREATE INDEX idx_sync_due ON sync_jobs(next_attempt_at, created_at) WHERE status = 'pending';
ALTER TABLE products ADD COLUMN platform_update_time TIMESTAMPTZ;
ALTER TABLE products ADD COLUMN platform_fetched_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN platform_fetched_at TIMESTAMPTZ;
ALTER TABLE shops ADD COLUMN webhook_checked_at TIMESTAMPTZ;
ALTER TABLE shops ADD COLUMN webhook_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE shops ADD COLUMN webhook_error TEXT;
UPDATE webhook_events w SET processed = (j.status = 'succeeded')
FROM sync_jobs j WHERE j.id = w.sync_job_id;
