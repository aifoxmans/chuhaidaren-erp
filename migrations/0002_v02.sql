-- v0.2: audit logs, webhooks, scheduler state, platform super admin

-- Every outbound call to a third-party platform API (and its result) is
-- recorded here for audit. request/response bodies are stored truncated.
CREATE TABLE IF NOT EXISTS platform_api_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID REFERENCES tenants(id) ON DELETE SET NULL,
    shop_id UUID REFERENCES shops(id) ON DELETE SET NULL,
    platform_app_id UUID REFERENCES platform_apps(id) ON DELETE SET NULL,
    direction TEXT NOT NULL DEFAULT 'outbound',   -- outbound | webhook_inbound
    endpoint TEXT NOT NULL DEFAULT '',
    method TEXT NOT NULL DEFAULT '',
    trigger_source TEXT NOT NULL DEFAULT 'manual', -- manual | scheduled | webhook | auth | token_refresh | system
    platform_code INTEGER,
    http_status INTEGER,
    success BOOLEAN NOT NULL DEFAULT FALSE,
    duration_ms BIGINT NOT NULL DEFAULT 0,
    request_body JSONB,
    response_body JSONB,
    error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_api_logs_tenant_time ON platform_api_logs (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_api_logs_shop_time ON platform_api_logs (shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_api_logs_time ON platform_api_logs (created_at DESC);

-- Raw inbound webhook deliveries from platforms (TikTok), kept for audit and
-- replay; processed ones link to the sync job they triggered.
CREATE TABLE IF NOT EXISTS webhook_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    platform_app_id UUID REFERENCES platform_apps(id) ON DELETE SET NULL,
    tenant_id UUID REFERENCES tenants(id) ON DELETE SET NULL,
    shop_id UUID REFERENCES shops(id) ON DELETE SET NULL,
    event_type TEXT NOT NULL DEFAULT '',
    shop_id_external TEXT NOT NULL DEFAULT '',
    signature_valid BOOLEAN NOT NULL DEFAULT FALSE,
    processed BOOLEAN NOT NULL DEFAULT FALSE,
    sync_job_id UUID REFERENCES sync_jobs(id) ON DELETE SET NULL,
    payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_webhook_events_time ON webhook_events (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_webhook_events_tenant ON webhook_events (tenant_id, created_at DESC);

-- sync jobs gain a trigger source so manual / scheduled / webhook runs are
-- distinguishable in audit views.
ALTER TABLE sync_jobs ADD COLUMN IF NOT EXISTS trigger_source TEXT NOT NULL DEFAULT 'manual';

-- scheduler bookkeeping on shops
ALTER TABLE shops ADD COLUMN IF NOT EXISTS last_product_sync_at TIMESTAMPTZ;
ALTER TABLE shops ADD COLUMN IF NOT EXISTS last_order_sync_at TIMESTAMPTZ;

-- platform super admin flag (a user of the seeded "platform" tenant)
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_platform_admin BOOLEAN NOT NULL DEFAULT FALSE;
