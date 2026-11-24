-- v0.3 Phase A: Creator (affiliate) authorization alongside seller/shop auth.
-- Creator authorize links carry a server-generated, single-use `state`
-- (required by TikTok's creator auth endpoint), so issued states are stored
-- and validated on callback. oauth_callbacks gains a kind discriminator and
-- the subject's open_id (needed to resume a creator callback on retry).

ALTER TABLE oauth_callbacks ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'seller';
ALTER TABLE oauth_callbacks ADD COLUMN IF NOT EXISTS subject_open_id TEXT;

CREATE TABLE IF NOT EXISTS oauth_states (
    state TEXT PRIMARY KEY,
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    platform_app_id UUID NOT NULL REFERENCES platform_apps(id),
    kind TEXT NOT NULL DEFAULT 'creator',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    used_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS creators (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    platform_app_id UUID NOT NULL REFERENCES platform_apps(id),
    creator_open_id TEXT NOT NULL,
    username TEXT NOT NULL DEFAULT '',
    nickname TEXT NOT NULL DEFAULT '',
    avatar_url TEXT NOT NULL DEFAULT '',
    selection_region TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'authorized',
    authorized_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, platform_app_id, creator_open_id)
);

CREATE TABLE IF NOT EXISTS creator_tokens (
    creator_id UUID PRIMARY KEY REFERENCES creators(id) ON DELETE CASCADE,
    access_token TEXT NOT NULL,
    access_token_expires_at TIMESTAMPTZ NOT NULL,
    refresh_token TEXT NOT NULL,
    refresh_token_expires_at TIMESTAMPTZ NOT NULL,
    granted_scopes TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
