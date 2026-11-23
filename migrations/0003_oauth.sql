-- Durable OAuth callbacks: the authorization code (and, once exchanged, the
-- tokens) are persisted BEFORE any TikTok call is made, so a failure midway
-- (e.g. the shops fetch) no longer loses the authorization — the server
-- retries completion in the background without the user's browser.
CREATE TABLE IF NOT EXISTS oauth_callbacks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    platform_app_id UUID NOT NULL REFERENCES platform_apps(id) ON DELETE CASCADE,
    auth_code TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'received',  -- received | processing | succeeded | failed
    error TEXT,
    access_token TEXT,
    access_token_expires_at TIMESTAMPTZ,
    refresh_token TEXT,
    refresh_token_expires_at TIMESTAMPTZ,
    granted_scopes TEXT NOT NULL DEFAULT '',
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_oauth_cb_retry ON oauth_callbacks (status, updated_at);
CREATE INDEX IF NOT EXISTS idx_oauth_cb_tenant ON oauth_callbacks (tenant_id, created_at DESC);
