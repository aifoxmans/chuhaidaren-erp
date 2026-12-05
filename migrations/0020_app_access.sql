ALTER TABLE platform_apps
    ADD COLUMN name text NOT NULL DEFAULT '',
    ADD COLUMN secret_enc text NOT NULL DEFAULT '',
    ADD COLUMN proxy_enc text,
    ADD COLUMN allowed_tenants uuid[] NOT NULL DEFAULT '{}',
    ADD COLUMN allowed_shops jsonb NOT NULL DEFAULT '[]';

-- Each shop rule includes its owner and the external ID confirmed by the provider.
-- NULL shop permits seller discovery within that tenant. Empty string denotes creator OAuth.
CREATE FUNCTION app_allows(tenants uuid[], shops jsonb, tenant uuid, shop text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
    SELECT (cardinality(tenants)=0 OR tenant=ANY(tenants))
       AND (shops='[]' OR EXISTS (
           SELECT 1 FROM jsonb_array_elements(shops) r
           WHERE r->>'tenant_id'=tenant::text AND (shop IS NULL OR r->>'shop_id'=shop)
       ))
$$;

CREATE VIEW eligible_app_shops AS
SELECT s.* FROM shops s JOIN platform_apps a ON a.id=s.platform_app_id
WHERE a.status='active' AND app_allows(a.allowed_tenants,a.allowed_shops,s.tenant_id,s.shop_id_external);

CREATE VIEW eligible_app_creators AS
SELECT c.* FROM creators c JOIN platform_apps a ON a.id=c.platform_app_id
WHERE a.status='active' AND app_allows(a.allowed_tenants,a.allowed_shops,c.tenant_id,'');

ALTER TABLE business_app DROP COLUMN singleton,
    ADD PRIMARY KEY (app_id),
    ADD COLUMN name text NOT NULL DEFAULT '',
    ADD COLUMN enabled boolean NOT NULL DEFAULT true,
    ADD COLUMN allowed_tenants uuid[] NOT NULL DEFAULT '{}',
    ADD COLUMN proxy_enc text;
