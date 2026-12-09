CREATE TABLE video_model_catalogs (
    tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
    config_hash TEXT NOT NULL,
    models JSONB,
    synced_at TIMESTAMPTZ,
    duration_ms BIGINT,
    refresh_id UUID,
    refresh_started TIMESTAMPTZ,
    last_error TEXT
);
