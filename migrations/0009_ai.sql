-- v0.4 Phase 1: AI gateway settings, async AI tasks, optimization records.
CREATE TABLE IF NOT EXISTS ai_settings (
    tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
    base_url TEXT NOT NULL DEFAULT '',
    api_key_enc TEXT NOT NULL DEFAULT '',
    text_model TEXT NOT NULL DEFAULT 'gemini-3-flash-preview',
    image_model TEXT NOT NULL DEFAULT 'gpt-image-2',
    video_model TEXT NOT NULL DEFAULT 'doubao-seedance-2-0-fast-260128',
    budget_monthly NUMERIC,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ai_tasks (
    id UUID PRIMARY KEY,
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,               -- image | video
    model TEXT NOT NULL,
    gateway_task_id TEXT,
    status TEXT NOT NULL DEFAULT 'queued',  -- queued|running|in_progress|succeeded|completed|failed
    input_ref TEXT,                   -- free-form reference (product id, purpose)
    result_url TEXT,
    result_json JSONB,
    error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ai_tasks_status ON ai_tasks (status, updated_at);
CREATE INDEX IF NOT EXISTS idx_ai_tasks_tenant ON ai_tasks (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS optimization_records (
    id UUID PRIMARY KEY,
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    product_id UUID NOT NULL,
    scope TEXT NOT NULL DEFAULT 'site',  -- site | draft
    before_json JSONB NOT NULL,
    after_json JSONB,
    status TEXT NOT NULL DEFAULT 'draft', -- draft|confirmed|applied|rolled_back
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_opt_records_product ON optimization_records (product_id, created_at DESC);
