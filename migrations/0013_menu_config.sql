-- Platform-admin menu permission configuration.
-- A row means "this menu key is DISABLED for this scope"; absence = enabled.
-- scope: 'global' (all tenants/users) or a tenant UUID as text (that tenant only).
-- menu_key: 'g:<group label>' for a whole menu group, 'i:<route path>' for one item.
CREATE TABLE IF NOT EXISTS menu_config (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    scope TEXT NOT NULL,
    menu_key TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (scope, menu_key)
);
CREATE INDEX IF NOT EXISTS idx_menu_config_scope ON menu_config (scope);
