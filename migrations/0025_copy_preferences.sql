CREATE TABLE copy_preferences (
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    field_key text NOT NULL,
    system_prompt text NOT NULL,
    context_changes jsonb NOT NULL,
    PRIMARY KEY (tenant_id,user_id,field_key)
);
