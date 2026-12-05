CREATE TABLE business_app (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    app_id text NOT NULL,
    secret_enc text NOT NULL,
    authorize_url text NOT NULL
);

CREATE TABLE business_oauth_states (
    nonce uuid PRIMARY KEY,
    browser_id uuid NOT NULL,
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    app_id text NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes'
);

CREATE TABLE business_accounts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    app_id text NOT NULL,
    open_id text NOT NULL,
    access_enc text NOT NULL,
    refresh_enc text NOT NULL,
    expires_at timestamptz NOT NULL,
    refresh_until timestamptz NOT NULL,
    scopes text[] NOT NULL,
    profile jsonb NOT NULL DEFAULT '{}',
    profile_at timestamptz,
    UNIQUE (tenant_id, app_id, open_id)
);

CREATE TABLE business_posts (
    id uuid PRIMARY KEY,
    account_id uuid NOT NULL REFERENCES business_accounts(id) ON DELETE CASCADE,
    kind text NOT NULL,
    caption text NOT NULL,
    video_url text,
    draft boolean NOT NULL,
    status text NOT NULL DEFAULT 'SUBMITTING',
    share_id text,
    next_status_at timestamptz NOT NULL DEFAULT now() + interval '1 minute',
    post_ids jsonb NOT NULL DEFAULT '[]',
    reason text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX business_posts_account_created ON business_posts(account_id,created_at DESC);
CREATE INDEX business_posts_next_check ON business_posts(next_status_at) WHERE share_id IS NOT NULL AND status NOT IN ('PUBLISH_COMPLETE','FAILED','SEND_TO_USER_INBOX');
