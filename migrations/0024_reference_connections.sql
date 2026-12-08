CREATE TABLE reference_connections (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    app_id text NOT NULL REFERENCES business_app(app_id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('advertiser','tto')),
    external_id text NOT NULL,
    token_enc text NOT NULL,
    UNIQUE (tenant_id, app_id, kind, external_id)
);
