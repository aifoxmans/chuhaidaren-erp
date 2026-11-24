-- v0.3 Phase B: shoppable content posts made through the ERP.
CREATE TABLE IF NOT EXISTS content_posts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    creator_id UUID NOT NULL REFERENCES creators(id),
    kind TEXT NOT NULL DEFAULT 'video',
    caption TEXT NOT NULL DEFAULT '',
    product_id_external TEXT NOT NULL DEFAULT '',
    anchor_title TEXT NOT NULL DEFAULT '',
    file_id TEXT NOT NULL DEFAULT '',
    tiktok_video_id TEXT,
    status TEXT NOT NULL DEFAULT 'draft',
    precheck_task_id TEXT,
    precheck_status TEXT,
    error TEXT,
    raw_post JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_content_posts_status ON content_posts (status, updated_at);
