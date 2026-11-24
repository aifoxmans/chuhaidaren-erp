-- Performance: list pages must not scan order_items per product row.
CREATE INDEX IF NOT EXISTS idx_order_items_tt_product ON order_items (tiktok_product_id);
CREATE INDEX IF NOT EXISTS idx_products_tenant_source_updated ON products (tenant_id, source, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_tenant_status ON orders (tenant_id, status);
