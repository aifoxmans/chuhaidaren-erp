-- 商机中心收藏/提报 + 优化工具 AI 开关（本地状态；官方无对应开放 API）
CREATE TABLE IF NOT EXISTS opportunity_favorites (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,             -- product | keyword | submission | ai_enabled
    item_key TEXT NOT NULL,         -- 平台商品 ID / 关键词文本 / 本地商品 ID
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    status TEXT,                    -- 提报状态（审核中 等），其余 kind 为空
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, kind, item_key)
);
CREATE INDEX IF NOT EXISTS idx_opp_fav_tenant_kind ON opportunity_favorites (tenant_id, kind, created_at DESC);
