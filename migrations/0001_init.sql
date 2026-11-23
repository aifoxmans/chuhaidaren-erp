-- chuhaidaren-erp initial schema
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS tenants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    plugin_api_key_hash TEXT,
    plugin_api_key_prefix TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'admin',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, email)
);

CREATE TABLE IF NOT EXISTS platforms (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO platforms (code, name) VALUES ('tiktok_shop', 'TikTok Shop')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS platform_apps (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    platform_id UUID NOT NULL REFERENCES platforms(id) ON DELETE CASCADE,
    region TEXT NOT NULL DEFAULT 'US',
    app_key TEXT NOT NULL,
    app_secret TEXT NOT NULL DEFAULT '',
    service_id TEXT NOT NULL DEFAULT '',
    api_base_url TEXT NOT NULL DEFAULT 'https://open-api.tiktokglobalshop.com',
    auth_base_url TEXT NOT NULL DEFAULT 'https://auth.tiktok-shops.com',
    redirect_url TEXT NOT NULL DEFAULT 'https://erp.kuaxixing.com/auth/tiktok/callback',
    scopes JSONB NOT NULL DEFAULT '[]'::jsonb,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (platform_id, region, app_key)
);

CREATE TABLE IF NOT EXISTS shops (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    platform_id UUID NOT NULL REFERENCES platforms(id),
    platform_app_id UUID REFERENCES platform_apps(id),
    shop_id_external TEXT NOT NULL,
    shop_cipher TEXT NOT NULL DEFAULT '',
    shop_name TEXT NOT NULL DEFAULT '',
    shop_code TEXT NOT NULL DEFAULT '',
    region TEXT NOT NULL DEFAULT '',
    seller_type TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'authorized',
    authorized_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, platform_id, shop_id_external)
);
CREATE INDEX IF NOT EXISTS idx_shops_tenant ON shops (tenant_id);

CREATE TABLE IF NOT EXISTS shop_tokens (
    shop_id UUID PRIMARY KEY REFERENCES shops(id) ON DELETE CASCADE,
    access_token TEXT NOT NULL DEFAULT '',
    access_token_expires_at TIMESTAMPTZ,
    refresh_token TEXT NOT NULL DEFAULT '',
    refresh_token_expires_at TIMESTAMPTZ,
    granted_scopes TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS products (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    shop_id UUID REFERENCES shops(id) ON DELETE SET NULL,
    source TEXT NOT NULL DEFAULT 'manual',           -- plugin | tiktok_sync | manual
    status TEXT NOT NULL DEFAULT 'draft',            -- draft | pending_publish | site_product
    ext_code TEXT,
    from_plat TEXT,
    source_spu_code TEXT,
    source_url TEXT,
    tiktok_product_id TEXT,
    title TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    desc_html TEXT NOT NULL DEFAULT '',
    currency TEXT NOT NULL DEFAULT 'USD',
    price_min NUMERIC(18,4),
    price_max NUMERIC(18,4),
    stock_total BIGINT NOT NULL DEFAULT 0,
    main_image_url TEXT NOT NULL DEFAULT '',
    images JSONB NOT NULL DEFAULT '[]'::jsonb,
    video_url TEXT NOT NULL DEFAULT '',
    category_id TEXT,
    category_code TEXT,
    category_name TEXT,
    brand TEXT NOT NULL DEFAULT '',
    variants JSONB NOT NULL DEFAULT '[]'::jsonb,
    package_length NUMERIC(18,4), package_width NUMERIC(18,4),
    package_height NUMERIC(18,4), package_weight NUMERIC(18,4),
    raw_payload JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_products_tenant_status ON products (tenant_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS uq_products_tenant_ext_shop
    ON products (tenant_id, ext_code, COALESCE(shop_id, '00000000-0000-0000-0000-000000000000'::uuid))
    WHERE ext_code IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_products_shop_tiktok
    ON products (shop_id, tiktok_product_id) WHERE tiktok_product_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS product_skus (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    sku_code TEXT NOT NULL DEFAULT '',
    tiktok_sku_id TEXT,
    attr_vals JSONB NOT NULL DEFAULT '[]'::jsonb,
    image_url TEXT NOT NULL DEFAULT '',
    currency TEXT NOT NULL DEFAULT 'USD',
    price_cost NUMERIC(18,4),
    price_buy NUMERIC(18,4),
    price_sale NUMERIC(18,4),
    stock BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_skus_product ON product_skus (product_id);

CREATE TABLE IF NOT EXISTS orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    tiktok_order_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT '',
    fulfillment_type TEXT NOT NULL DEFAULT '',
    currency TEXT NOT NULL DEFAULT 'USD',
    total_amount NUMERIC(18,4),
    payment_amount NUMERIC(18,4),
    buyer_uid TEXT NOT NULL DEFAULT '',
    buyer_name TEXT NOT NULL DEFAULT '',
    platform_create_time TIMESTAMPTZ,
    platform_update_time TIMESTAMPTZ,
    raw_payload JSONB,
    synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (shop_id, tiktok_order_id)
);
CREATE INDEX IF NOT EXISTS idx_orders_tenant ON orders (tenant_id, platform_create_time DESC);

CREATE TABLE IF NOT EXISTS order_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    tiktok_product_id TEXT NOT NULL DEFAULT '',
    tiktok_sku_id TEXT NOT NULL DEFAULT '',
    seller_sku TEXT NOT NULL DEFAULT '',
    product_name TEXT NOT NULL DEFAULT '',
    image_url TEXT NOT NULL DEFAULT '',
    quantity BIGINT NOT NULL DEFAULT 1,
    price NUMERIC(18,4),
    currency TEXT NOT NULL DEFAULT 'USD'
);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items (order_id);

CREATE TABLE IF NOT EXISTS sync_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    shop_id UUID REFERENCES shops(id) ON DELETE SET NULL,
    kind TEXT NOT NULL,                              -- products | orders | token_refresh
    status TEXT NOT NULL DEFAULT 'pending',          -- pending | running | succeeded | failed
    cursor_value TEXT,
    fetched_count BIGINT NOT NULL DEFAULT 0,
    upserted_count BIGINT NOT NULL DEFAULT 0,
    error TEXT,
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sync_jobs_tenant ON sync_jobs (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS plugin_submissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    product_id UUID REFERENCES products(id) ON DELETE SET NULL,
    ext_code TEXT,
    payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_plugin_sub_tenant ON plugin_submissions (tenant_id, created_at DESC);
