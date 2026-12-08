CREATE TABLE reference_resolver_accounts (
    tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
    mobile_enc text NOT NULL,
    password_enc text NOT NULL
);
