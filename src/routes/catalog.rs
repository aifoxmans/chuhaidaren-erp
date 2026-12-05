use crate::{
    auth::{tenant_from_plugin_key, AuthUser},
    error::{ok, ApiError, ApiResult},
    tiktok,
    AppState,
};
use axum::{
    extract::{Path, Query, State},
    http::request::Parts,
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

// ---------- shared helpers ----------

fn s(v: &Value, key: &str) -> String {
    v.get(key).and_then(|x| x.as_str()).unwrap_or_default().to_string()
}
fn f(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(|x| x.as_f64().or_else(|| x.as_str().and_then(|s| s.parse().ok())))
}
fn i(v: &Value, key: &str) -> i64 {
    v.get(key).and_then(|x| x.as_i64().or_else(|| x.as_f64().map(|f| f as i64))).unwrap_or(0)
}

#[derive(sqlx::FromRow)]
struct ProductRow {
    id: Uuid,
    shop_id: Option<Uuid>,
    source: String,
    status: String,
    title: String,
    description: String,
    desc_html: String,
    currency: String,
    price_min: Option<f64>,
    price_max: Option<f64>,
    stock_total: i64,
    main_image_url: String,
    images: Value,
    video_url: String,
    category_id: Option<String>,
    category_code: Option<String>,
    category_name: Option<String>,
    brand: String,
    package_length: Option<f64>,
    package_width: Option<f64>,
    package_height: Option<f64>,
    package_weight: Option<f64>,
    variants: Value,
    shop_name: String,
    raw_payload: Option<Value>,
    tiktok_product_id: Option<String>,
    ext_code: Option<String>,
    from_plat: Option<String>,
    updated_at: chrono::DateTime<chrono::Utc>,
}

async fn product_json(state: &AppState, tenant_id: Uuid, id: Uuid) -> ApiResult<Value> {
    let row: Option<ProductRow> = sqlx::query_as(
        "SELECT id, shop_id, source, status, title, description, desc_html, currency,
                price_min::float8 AS price_min, price_max::float8 AS price_max, stock_total,
                main_image_url, images, video_url, category_id, category_code, category_name,
                brand, package_length::float8 AS package_length, package_width::float8 AS package_width,
                package_height::float8 AS package_height, package_weight::float8 AS package_weight,
                variants,
                COALESCE((SELECT shop_name FROM shops WHERE id = products.shop_id),'') AS shop_name,
                raw_payload, tiktok_product_id, ext_code, from_plat, updated_at
         FROM products WHERE id = $1 AND tenant_id = $2",
    )
    .bind(id)
    .bind(tenant_id)
    .fetch_optional(&state.pool)
    .await?;
    let r = row.ok_or_else(|| ApiError::not_found("product not found"))?;
    let skus: Vec<(Uuid, String, Value, String, Option<f64>, Option<f64>, Option<f64>, i64)> = sqlx::query_as(
        "SELECT id, sku_code, attr_vals, image_url, price_cost::float8, price_buy::float8, price_sale::float8, stock FROM product_skus WHERE product_id = $1 ORDER BY created_at",
    )
    .bind(id)
    .fetch_all(&state.pool)
    .await?;
    let description = if !r.desc_html.is_empty() { r.desc_html.clone() }
        else if !r.description.is_empty() { r.description.clone() }
        else { r.raw_payload.as_ref().and_then(|v| v.get("description")).and_then(Value::as_str).unwrap_or("").to_string() };
    Ok(json!({
        "id": r.id, "shop_id": r.shop_id, "source": r.source, "status": r.status, "title": r.title,
        "description": description, "desc_html": description, "currency": r.currency, "price_min": r.price_min, "price_max": r.price_max,
        "tiktok_product_id": r.tiktok_product_id, "ext_code": r.ext_code, "from_plat": r.from_plat, "updated_at": r.updated_at,
        "stock_total": r.stock_total, "main_image_url": r.main_image_url, "images": r.images, "video_url": r.video_url,
        "category_id": r.category_id, "category_code": r.category_code, "category_name": r.category_name,
        "brand": r.brand,
        "package": {"length": r.package_length, "width": r.package_width, "height": r.package_height, "weight": r.package_weight},
        "variants": r.variants, "shop_name": r.shop_name,
        "raw_payload": r.raw_payload,
        "skus": skus.iter().map(|k| json!({
            "id": k.0, "sku_code": k.1, "attr_vals": k.2, "image_url": k.3,
            "price_cost": k.4, "price_buy": k.5, "price_sale": k.6, "stock": k.7
        })).collect::<Vec<_>>()
    }))
}

// ---------- products (admin) ----------

#[derive(Deserialize)]
pub struct ListQuery {
    pub status: Option<String>,
    /// Official-style lifecycle tab over TikTok-synced products:
    /// live | review | attention | deactivated | tikdraft | deleted | all
    pub tab: Option<String>,
    pub shop_id: Option<Uuid>,
    pub q: Option<String>,
    pub page: Option<i64>,
    pub page_size: Option<i64>,
    /// Official 排序依据： updated_desc | updated_asc | sold_desc | sold_asc |
    /// price_desc | price_asc
    pub sort: Option<String>,
    /// Official 筛选条件 stock filter: soldout (stock_total = 0) |
    /// low (1..=10; ERP approximation of the per-SKU alert threshold)
    pub stock: Option<String>,
    pub price_min: Option<f64>,
    pub price_max: Option<f64>,
    /// Official 筛选条件 quality filter （低质|一般|优质）, computed with the
    /// same local rules as the optimizer: images < 3 / title < 40 chars /
    /// description < 100 chars count as issues; 0 = 优质， 1 = 一般， 2+ = 低质.
    pub quality: Option<String>,
}

/// Map an official lifecycle tab to the raw TikTok product statuses it covers.
fn tab_statuses(tab: &str) -> Option<Vec<&'static str>> {
    match tab {
        "live" => Some(vec!["ACTIVATE"]),
        "review" => Some(vec!["PENDING"]),
        "attention" => Some(vec!["FAILED", "FREEZE"]),
        "deactivated" => Some(vec!["SELLER_DEACTIVATED", "PLATFORM_DEACTIVATED"]),
        "tikdraft" => Some(vec!["DRAFT"]),
        "deleted" => Some(vec!["DELETED"]),
        _ => None,
    }
}

pub async fn list_products(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<ListQuery>,
) -> ApiResult<Json<Value>> {
    let page = q.page.unwrap_or(1).max(1);
    let size = q.page_size.unwrap_or(100).clamp(1, 100);
    let offset = (page - 1) * size;
    let like = format!("%{}%", q.q.clone().unwrap_or_default());

    // Official-style tab mode: TikTok-synced site products by raw lifecycle status.
    if let Some(tab) = q.tab.clone() {
        let statuses = tab_statuses(&tab);
        let raw_q = q.q.clone().unwrap_or_default();
        let sort_key = q.sort.clone().unwrap_or_else(|| "updated_desc".to_string());
        // Page rows: scalar columns only. The promo fallback (min SKU sale
        // price inside the raw payload) is computed in SQL so the whole
        // raw_payload blob is not shipped for 100 rows, and sales aggregates
        // come from ONE grouped query for the page (below) instead of two
        // per-row subqueries scanning order_items.
        let rows: Vec<(Uuid, String, String, String, Option<String>, Option<String>, Option<f64>, Option<f64>, i64, String, chrono::DateTime<chrono::Utc>, Option<f64>, Option<f64>)> =
            sqlx::query_as(
                "SELECT p.id, p.title, p.main_image_url, p.currency, p.tiktok_product_id,
                        p.raw_payload->>'status', p.price_min::float8, p.price_max::float8, p.stock_total,
                        COALESCE(s.shop_name, '') AS shop_name,
                        p.updated_at, p.promo_price::float8,
                        (SELECT MIN((sk->'price'->>'sale_price')::float8)
                           FROM jsonb_array_elements(
                             CASE WHEN jsonb_typeof(p.raw_payload->'skus') = 'array'
                                  THEN p.raw_payload->'skus' ELSE '[]'::jsonb END) AS sk
                          WHERE sk->'price'->>'sale_price' ~ '^[0-9]+(\\.[0-9]+)?$')
                 FROM products p
                 LEFT JOIN shops s ON s.id = p.shop_id
                 LEFT JOIN (
                     SELECT oi.tiktok_product_id AS tt_id, SUM(oi.quantity)::bigint AS qty
                     FROM order_items oi JOIN orders o ON o.id = oi.order_id
                     WHERE o.tenant_id = $1 GROUP BY 1
                 ) sales ON sales.tt_id = p.tiktok_product_id
                 WHERE p.tenant_id = $1 AND (p.source = 'tiktok_sync' OR p.status = 'site_product')
                   AND ($2::text[] IS NULL OR p.raw_payload->>'status' = ANY($2))
                   AND ($3::uuid IS NULL OR p.shop_id = $3)
                   AND (p.title ILIKE $4 OR p.tiktok_product_id = $10
                        OR EXISTS (SELECT 1 FROM product_skus ps WHERE ps.product_id = p.id
                                   AND (ps.sku_code ILIKE $4 OR ps.tiktok_sku_id = $10)))
                   AND ($7::float8 IS NULL OR p.price_min >= $7)
                   AND ($8::float8 IS NULL OR p.price_min <= $8)
                   AND ($9::text IS NULL
                        OR ($9 = 'soldout' AND p.stock_total = 0)
                        OR ($9 = 'low' AND p.stock_total > 0 AND p.stock_total <= 10))
                   AND ($12::text IS NULL OR
                        CASE WHEN ((CASE WHEN jsonb_typeof(p.images) = 'array' THEN jsonb_array_length(p.images) ELSE 0 END < 3)::int
                                 + (char_length(p.title) < 40)::int
                                 + (char_length(btrim(regexp_replace(COALESCE(NULLIF(p.desc_html, ''), NULLIF(p.description, ''), p.raw_payload->>'description', ''), '<[^>]*>', ' ', 'g'))) < 100)::int) = 0 THEN '优质'
                             WHEN ((CASE WHEN jsonb_typeof(p.images) = 'array' THEN jsonb_array_length(p.images) ELSE 0 END < 3)::int
                                 + (char_length(p.title) < 40)::int
                                 + (char_length(btrim(regexp_replace(COALESCE(NULLIF(p.desc_html, ''), NULLIF(p.description, ''), p.raw_payload->>'description', ''), '<[^>]*>', ' ', 'g'))) < 100)::int) = 1 THEN '一般'
                             ELSE '低质' END = $12)
                 ORDER BY
                   CASE WHEN $11 = 'updated_asc' THEN p.updated_at END ASC,
                   CASE WHEN $11 = 'price_desc' THEN p.price_min END DESC NULLS LAST,
                   CASE WHEN $11 = 'price_asc' THEN p.price_min END ASC NULLS LAST,
                   CASE WHEN $11 = 'sold_desc' THEN sales.qty END DESC NULLS LAST,
                   CASE WHEN $11 = 'sold_asc' THEN sales.qty END ASC NULLS LAST,
                   p.updated_at DESC
                 LIMIT $5 OFFSET $6",
            )
            .bind(user.tenant_id)
            .bind(statuses)
            .bind(q.shop_id)
            .bind(&like)
            .bind(size)
            .bind(offset)
            .bind(q.price_min)
            .bind(q.price_max)
            .bind(q.stock.clone())
            .bind(&raw_q)
            .bind(&sort_key)
            .bind(q.quality.clone())
            .fetch_all(&state.pool)
            .await?;
        // Sold count / sales amount for exactly this page's products, one pass.
        let tt_ids: Vec<String> = rows.iter().filter_map(|r| r.4.clone()).collect();
        let sales_rows: Vec<(String, i64, Option<f64>)> = if tt_ids.is_empty() {
            Vec::new()
        } else {
            sqlx::query_as(
                "SELECT oi.tiktok_product_id, COALESCE(SUM(oi.quantity), 0)::bigint,
                        SUM(oi.price::float8 * oi.quantity)
                 FROM order_items oi
                 JOIN orders o ON o.id = oi.order_id
                 WHERE o.tenant_id = $1 AND oi.tiktok_product_id = ANY($2)
                 GROUP BY 1",
            )
            .bind(user.tenant_id)
            .bind(&tt_ids)
            .fetch_all(&state.pool)
            .await?
        };
        let sales_map: std::collections::HashMap<String, (i64, Option<f64>)> =
            sales_rows.into_iter().map(|(k, c, a)| (k, (c, a))).collect();
        let total: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM products p WHERE p.tenant_id = $1 AND (p.source = 'tiktok_sync' OR p.status = 'site_product')
               AND ($2::text[] IS NULL OR p.raw_payload->>'status' = ANY($2))
               AND ($3::uuid IS NULL OR p.shop_id = $3)
               AND (p.title ILIKE $4 OR p.tiktok_product_id = $5
                    OR EXISTS (SELECT 1 FROM product_skus ps WHERE ps.product_id = p.id
                               AND (ps.sku_code ILIKE $4 OR ps.tiktok_sku_id = $5)))
               AND ($6::float8 IS NULL OR p.price_min >= $6)
               AND ($7::float8 IS NULL OR p.price_min <= $7)
               AND ($8::text IS NULL
                    OR ($8 = 'soldout' AND p.stock_total = 0)
                    OR ($8 = 'low' AND p.stock_total > 0 AND p.stock_total <= 10))
               AND ($9::text IS NULL OR
                    CASE WHEN ((CASE WHEN jsonb_typeof(p.images) = 'array' THEN jsonb_array_length(p.images) ELSE 0 END < 3)::int
                             + (char_length(p.title) < 40)::int
                             + (char_length(btrim(regexp_replace(COALESCE(NULLIF(p.desc_html, ''), NULLIF(p.description, ''), p.raw_payload->>'description', ''), '<[^>]*>', ' ', 'g'))) < 100)::int) = 0 THEN '优质'
                         WHEN ((CASE WHEN jsonb_typeof(p.images) = 'array' THEN jsonb_array_length(p.images) ELSE 0 END < 3)::int
                             + (char_length(p.title) < 40)::int
                             + (char_length(btrim(regexp_replace(COALESCE(NULLIF(p.desc_html, ''), NULLIF(p.description, ''), p.raw_payload->>'description', ''), '<[^>]*>', ' ', 'g'))) < 100)::int) = 1 THEN '一般'
                         ELSE '低质' END = $9)",
        )
        .bind(user.tenant_id)
        .bind(tab_statuses(&tab))
        .bind(q.shop_id)
        .bind(&like)
        .bind(&raw_q)
        .bind(q.price_min)
        .bind(q.price_max)
        .bind(q.stock.clone())
        .bind(q.quality.clone())
        .fetch_one(&state.pool)
        .await?;
        // 售罄 chip count: sold-out products inside the same tab/shop/search scope
        let soldout_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM products p WHERE p.tenant_id = $1 AND (p.source = 'tiktok_sync' OR p.status = 'site_product')
               AND ($2::text[] IS NULL OR p.raw_payload->>'status' = ANY($2))
               AND ($3::uuid IS NULL OR p.shop_id = $3)
               AND (p.title ILIKE $4 OR p.tiktok_product_id = $5
                    OR EXISTS (SELECT 1 FROM product_skus ps WHERE ps.product_id = p.id
                               AND (ps.sku_code ILIKE $4 OR ps.tiktok_sku_id = $5)))
               AND p.stock_total = 0",
        )
        .bind(user.tenant_id)
        .bind(tab_statuses(&tab))
        .bind(q.shop_id)
        .bind(&like)
        .bind(&raw_q)
        .fetch_one(&state.pool)
        .await?;
        // tab counts across the tenant's synced products (shop filter applies)
        let count_rows: Vec<(String, i64)> = sqlx::query_as(
            "SELECT COALESCE(raw_payload->>'status',''), COUNT(*) FROM products
             WHERE tenant_id = $1 AND (source = 'tiktok_sync' OR status = 'site_product') AND ($2::uuid IS NULL OR shop_id = $2)
             GROUP BY 1",
        )
        .bind(user.tenant_id)
        .bind(q.shop_id)
        .fetch_all(&state.pool)
        .await?;
        let count_for = |names: &[&str]| -> i64 {
            count_rows.iter().filter(|(st, _)| names.contains(&st.as_str())).map(|(_, c)| *c).sum()
        };
        let tab_counts = json!({
            "live": count_for(&["ACTIVATE"]),
            "review": count_for(&["PENDING"]),
            "attention": count_for(&["FAILED", "FREEZE"]),
            "deactivated": count_for(&["SELLER_DEACTIVATED", "PLATFORM_DEACTIVATED"]),
            "tikdraft": count_for(&["DRAFT"]),
            "deleted": count_for(&["DELETED"]),
            "all": count_rows.iter().map(|(_, c)| *c).sum::<i64>(),
        });
        // SKUs for the page's products (expandable rows); also gives sku_count.
        let ids: Vec<Uuid> = rows.iter().map(|r| r.0).collect();
        let sku_rows: Vec<(Uuid, Uuid, String, Option<String>, Value, Option<f64>, i64, String)> = if ids.is_empty() {
            Vec::new()
        } else {
            sqlx::query_as(
                "SELECT product_id, id, sku_code, tiktok_sku_id, attr_vals, price_sale::float8, stock, image_url
                 FROM product_skus WHERE product_id = ANY($1) ORDER BY created_at",
            )
            .bind(&ids)
            .fetch_all(&state.pool)
            .await?
        };
        let mut sku_map: std::collections::HashMap<Uuid, Vec<Value>> = std::collections::HashMap::new();
        for sk in &sku_rows {
            sku_map.entry(sk.0).or_default().push(json!({
                "id": sk.1, "sku_code": sk.2, "tiktok_sku_id": sk.3, "attr_vals": sk.4,
                "price_sale": sk.5, "stock": sk.6, "image_url": sk.7
            }));
        }
        let items: Vec<Value> = rows
            .iter()
            .map(|r| {
                // promotional price: synced activity price wins; otherwise the
                // min sku sale_price from the raw payload when below list price
                let promo = r.11.or(r.12).filter(|p| r.6.map_or(false, |min| *p < min));
                let (sold, sales) = r
                    .4
                    .as_ref()
                    .and_then(|tt| sales_map.get(tt))
                    .map(|(c, a)| (*c, *a))
                    .unwrap_or((0, None));
                let skus = sku_map.get(&r.0).cloned().unwrap_or_default();
                json!({
                    "id": r.0, "title": r.1, "main_image_url": r.2, "currency": r.3,
                    "tiktok_product_id": r.4, "tiktok_status": r.5,
                    "price_min": r.6, "price_max": r.7, "stock_total": r.8, "shop_name": r.9,
                    "updated_at": r.10, "sku_count": skus.len(), "sold_count": sold, "sales_amount": sales,
                    "promo_price": promo,
                    "skus": skus
                })
            })
            .collect();
                return Ok(ok(json!({
            "total": total, "page": page, "page_size": size, "tab_counts": tab_counts,
            "soldout_count": soldout_count, "items": items
        })));
    }

    let rows: Vec<(Uuid, String, String, String, String, Option<f64>, Option<f64>, i64, String, Option<String>, Option<String>, String, chrono::DateTime<chrono::Utc>, i64)> =
        sqlx::query_as(
            "SELECT p.id, p.title, p.main_image_url, p.currency, p.status, p.price_min::float8, p.price_max::float8, p.stock_total,
                    p.source, p.ext_code, p.from_plat, COALESCE((SELECT shop_name FROM shops WHERE id = p.shop_id),'') AS shop_name,
                    p.updated_at, (SELECT COUNT(*) FROM product_skus WHERE product_id = p.id)
             FROM products p
             WHERE p.tenant_id = $1
               AND ($2::text IS NULL OR p.status = $2)
               AND ($3::uuid IS NULL OR p.shop_id = $3)
               AND p.title ILIKE $4
             ORDER BY p.updated_at DESC LIMIT $5 OFFSET $6",
        )
        .bind(user.tenant_id)
        .bind(q.status.clone())
        .bind(q.shop_id)
        .bind(&like)
        .bind(size)
        .bind(offset)
        .fetch_all(&state.pool)
        .await?;
    let total: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM products WHERE tenant_id = $1 AND ($2::text IS NULL OR status = $2) AND ($3::uuid IS NULL OR shop_id = $3) AND title ILIKE $4",
    )
    .bind(user.tenant_id)
    .bind(q.status.clone())
    .bind(q.shop_id)
    .bind(&like)
    .fetch_one(&state.pool)
    .await?;
    Ok(ok(json!({
        "total": total, "page": page, "page_size": size,
        "items": rows.iter().map(|r| json!({
            "id": r.0, "title": r.1, "main_image_url": r.2, "currency": r.3, "status": r.4,
            "price_min": r.5, "price_max": r.6, "stock_total": r.7, "source": r.8,
            "ext_code": r.9, "from_plat": r.10, "shop_name": r.11, "updated_at": r.12, "sku_count": r.13
        })).collect::<Vec<_>>()
    })))
}

/// Official 商品管理 row action 复制： clone a product (site or draft) into a
/// NEW local draft, SKUs included. Purely local — the copy goes live only
/// through the normal draft publish flow.
pub async fn clone_product(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let src = sqlx::query_as::<_, (Uuid, String, String, Option<String>, Value, Option<String>, Option<f64>, Option<f64>, String, i64, Value)>(
        "SELECT shop_id, title, COALESCE(description, ''), desc_html, images, main_image_url, price_min::float8, price_max::float8, currency, stock_total, raw_payload
         FROM products WHERE id = $1 AND tenant_id = $2",
    )
    .bind(id)
    .bind(user.tenant_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| crate::error::ApiError::not_found("product not found"))?;
    let (shop_id, title, description, desc_html, images, main_image_url, price_min, price_max, currency, stock_total, raw_payload) = src;
    let new_id = Uuid::new_v4();
    let mut raw = raw_payload.clone();
    if let Some(obj) = raw.as_object_mut() {
        obj.remove("status");
        obj.remove("tiktok_create");
    }
    let skus = sqlx::query_as::<_, (Option<String>, Option<f64>, Option<f64>, Option<f64>, String, i64, Value, Option<String>)>(
        "SELECT sku_code, price_cost::float8, price_buy::float8, price_sale::float8, currency, stock, attr_vals, image_url FROM product_skus WHERE product_id = $1",
    )
    .bind(id)
    .fetch_all(&state.pool)
    .await?;
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "INSERT INTO products (id, tenant_id, shop_id, source, status, title, description, desc_html, images, main_image_url, price_min, price_max, currency, stock_total, raw_payload)
         VALUES ($1, $2, $3, 'erp_clone', 'draft', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)",
    )
    .bind(new_id)
    .bind(user.tenant_id)
    .bind(shop_id)
    .bind(format!("{title}（副本）"))
    .bind(&description)
    .bind(&desc_html)
    .bind(&images)
    .bind(&main_image_url)
    .bind(price_min)
    .bind(price_max)
    .bind(&currency)
    .bind(stock_total)
    .bind(&raw)
    .execute(&mut *tx)
    .await?;
    for (sku_code, price_cost, price_buy, price_sale, sku_currency, stock, attr_vals, image_url) in skus {
        sqlx::query(
            "INSERT INTO product_skus (id, product_id, sku_code, price_cost, price_buy, price_sale, currency, stock, attr_vals, image_url)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
        )
        .bind(Uuid::new_v4())
        .bind(new_id)
        .bind(&sku_code)
        .bind(price_cost)
        .bind(price_buy)
        .bind(price_sale)
        .bind(&sku_currency)
        .bind(stock)
        .bind(&attr_vals)
        .bind(&image_url)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(ok(json!({ "id": new_id, "status": "draft" })))
}

pub async fn get_product(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    Ok(ok(product_json(&state, user.tenant_id, id).await?))
}

// ---------- 商品编辑（官方商品编辑页的保存通道） ----------

#[derive(Deserialize, Clone)]
pub struct EditSkuReq {
    pub sku_id: Uuid,
    pub price: Option<f64>,
    pub stock: Option<i64>,
}

#[derive(Deserialize)]
pub struct EditProductReq {
    pub title: Option<String>,
    pub description: Option<String>,
    /// Rich-text HTML from the editor; when present it is the description
    /// sent to the platform and stored in desc_html.
    pub description_html: Option<String>,
    pub skus: Option<Vec<EditSkuReq>>,
    pub attributes: Option<Vec<EditAttrReq>>,
    pub package: Option<EditPackageReq>,
    /// Compliance answers ({contains_chemical, contains_carcinogen,
    /// is_dangerous_good}); the platform exposes no compliance write-back
    /// API, so these are stored locally in raw_payload.compliance.
    pub compliance: Option<Value>,
    /// true = 只存本地（官方编辑页的「另存为草稿」语义）；false = 回写 TikTok。
    pub local_only: Option<bool>,
}

#[derive(Deserialize, Clone)]
pub struct EditAttrVal {
    pub id: Option<String>,
    pub name: String,
}

#[derive(Deserialize, Clone)]
pub struct EditAttrReq {
    pub id: String,
    pub name: Option<String>,
    pub values: Vec<EditAttrVal>,
}

#[derive(Deserialize, Clone)]
pub struct EditPackageReq {
    pub weight_value: Option<String>,
    pub weight_unit: Option<String>,
    pub length: Option<String>,
    pub width: Option<String>,
    pub height: Option<String>,
    pub dim_unit: Option<String>,
}

/// POST /api/products/:id/edit — title/description + SKU price/stock editing.
///
/// Products with a platform ID write back per part, independently:
/// title/description and SKU prices go through partial_edit (202509), SKU
/// stock through the inventory update endpoint (202309). A part that fails
/// upstream is reported in `results` with the platform error verbatim and is
/// NOT mirrored locally; succeeded parts are mirrored. Draft/local products
/// (and local_only saves) apply everything locally. First production use
/// verifies the sku-price / inventory body shapes via platform_api_logs.
pub async fn edit_product(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(req): Json<EditProductReq>,
) -> ApiResult<Json<Value>> {
    let prow: Option<(Option<Uuid>, String, String, String, String, Option<String>)> =
        sqlx::query_as(
            "SELECT shop_id, source, title, description, currency, tiktok_product_id
             FROM products WHERE id = $1 AND tenant_id = $2",
        )
        .bind(id)
        .bind(user.tenant_id)
        .fetch_optional(&state.pool)
        .await?;
    let (shop_id, _source, cur_title, cur_desc, currency, tt_id) =
        prow.ok_or_else(|| ApiError::not_found("product not found"))?;
    let local_only = req.local_only.unwrap_or(false);
    if let Some(title) = &req.title {
        if title.trim().is_empty() || title.chars().count() > 255 {
            return Err(ApiError::bad("商品名称需为 1–255 个字符"));
        }
    }
    if let Some(pkg) = &req.package {
        for value in [&pkg.weight_value, &pkg.length, &pkg.width, &pkg.height].into_iter().flatten() {
            if !value.trim().is_empty() && !value.parse::<f64>().map_or(false, |v| v.is_finite() && v > 0.0) {
                return Err(ApiError::bad("包裹重量和尺寸必须大于 0"));
            }
        }
    }
    // A published plugin draft also has a platform binding. Its original
    // ingestion source must not silently turn subsequent edits into local-only saves.
    let is_site = tt_id.as_deref().map_or(false, |t| !t.is_empty()) && !local_only;

    // Resolve requested SKU edits against the product's own SKUs.
    let sku_reqs = req.skus.clone().unwrap_or_default();
    let mut sku_rows: std::collections::HashMap<Uuid, (Option<String>, Option<f64>, i64)> =
        std::collections::HashMap::new();
    if !sku_reqs.is_empty() {
        let rows: Vec<(Uuid, Option<String>, Option<f64>, i64)> = sqlx::query_as(
            "SELECT id, tiktok_sku_id, price_sale::float8, stock FROM product_skus WHERE product_id = $1",
        )
        .bind(id)
        .fetch_all(&state.pool)
        .await?;
        for r in rows {
            sku_rows.insert(r.0, (r.1, r.2, r.3));
        }
        for sr in &sku_reqs {
            if !sku_rows.contains_key(&sr.sku_id) {
                return Err(ApiError::bad("sku_id does not belong to this product"));
            }
            if let Some(st) = sr.stock {
                if st < 0 {
                    return Err(ApiError::bad("stock cannot be negative"));
                }
            }
            if let Some(pr) = sr.price {
                if pr < 0.0 {
                    return Err(ApiError::bad("price cannot be negative"));
                }
            }
        }
    }

    let mut results: Vec<Value> = Vec::new();
    let mut part = |name: &str, r: Result<(), String>| {
        results.push(match r {
            Ok(()) => json!({"part": name, "ok": true}),
            Err(e) => json!({"part": name, "ok": false, "error": e}),
        });
    };

    // Shop context is only needed for site write-backs.
    let ctx = if is_site {
        let sid = shop_id.ok_or_else(|| ApiError::bad("product has no shop"))?;
        Some((sid, crate::routes::analytics::load_shop_ctx(&state, user.tenant_id, sid).await?))
    } else {
        None
    };
    let tt = tt_id.clone().unwrap_or_default();
    let call = |method: &'static str, path: String, body: Value| {
        let state = &state;
        let user = &user;
        let ctx = &ctx;
        async move {
            let (sid, c) = ctx.as_ref().expect("site ctx");
            let log = crate::routes::analytics::shop_log(state, user.tenant_id, *sid, c.app_id);
            let query = vec![("shop_cipher".to_string(), c.cipher.clone())];
            tiktok::api_call(&state.http, &c.app, &c.token, method, &path, &query, Some(body), Some(&log))
                .await
                .map(|_| ())
                .map_err(|e| e.to_string())
        }
    };

    // Part 1: title / description (rich-text HTML wins when provided).
    if req.title.is_some() || req.description.is_some() || req.description_html.is_some() {
        let new_title = req.title.clone().unwrap_or(cur_title.clone());
        let new_desc = req
            .description_html
            .clone()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| req.description.clone())
            .unwrap_or(cur_desc.clone());
        let r: Result<(), String> = if new_title.trim().is_empty() {
            Err("title is empty".to_string())
        } else if is_site {
            call(
                "POST",
                format!("/product/202509/products/{tt}/partial_edit"),
                json!({"title": new_title, "description": new_desc}),
            )
            .await
        } else {
            Ok(())
        };
        let ok_flag = r.is_ok();
        part("title_description", r);
        if ok_flag {
            sqlx::query(
                "UPDATE products SET title = $3, description = $4,
                   desc_html = CASE WHEN $5 THEN $4 ELSE desc_html END,
                   raw_payload = CASE WHEN raw_payload IS NOT NULL AND jsonb_typeof(raw_payload) = 'object'
                                      THEN jsonb_set(jsonb_set(raw_payload, '{title}', to_jsonb($3::text)), '{description}', to_jsonb($4::text))
                                      ELSE raw_payload END,
                   updated_at = now()
                 WHERE id = $1 AND tenant_id = $2",
            )
            .bind(id)
            .bind(user.tenant_id)
            .bind(&new_title)
            .bind(&new_desc)
            .bind(req.description_html.is_some() || req.description.is_some())
            .execute(&state.pool)
            .await?;
        }
    }

    // Part 2: SKU prices.
    let price_edits: Vec<&EditSkuReq> = sku_reqs.iter().filter(|s| s.price.is_some()).collect();
    if !price_edits.is_empty() {
        let missing: Vec<Uuid> = price_edits
            .iter()
            .filter(|s| sku_rows.get(&s.sku_id).and_then(|r| r.0.clone()).is_none())
            .map(|s| s.sku_id)
            .collect();
        let r: Result<(), String> = if is_site && !missing.is_empty() {
            Err(format!("SKU 缺少 TikTok SKU ID，未回写价格: {missing:?}"))
        } else if is_site {
            let skus_json: Vec<Value> = price_edits
                .iter()
                .map(|s| {
                    json!({
                        "id": sku_rows.get(&s.sku_id).and_then(|r| r.0.clone()).unwrap_or_default(),
                        "price": {"amount": format!("{:.2}", s.price.unwrap()), "currency": currency}
                    })
                })
                .collect();
            call(
                "POST",
                format!("/product/202509/products/{tt}/partial_edit"),
                json!({"skus": skus_json}),
            )
            .await
        } else {
            Ok(())
        };
        let ok_flag = r.is_ok();
        part("sku_price", r);
        if ok_flag {
            for s in &price_edits {
                sqlx::query("UPDATE product_skus SET price_sale = $2 WHERE id = $1")
                    .bind(s.sku_id)
                    .bind(s.price)
                    .execute(&state.pool)
                    .await?;
            }
        }
    }

    // Part 3: SKU stock.
    let stock_edits: Vec<&EditSkuReq> = sku_reqs.iter().filter(|s| s.stock.is_some()).collect();
    if !stock_edits.is_empty() {
        let missing: Vec<Uuid> = stock_edits
            .iter()
            .filter(|s| sku_rows.get(&s.sku_id).and_then(|r| r.0.clone()).is_none())
            .map(|s| s.sku_id)
            .collect();
        let r: Result<(), String> = if is_site && !missing.is_empty() {
            Err(format!("SKU 缺少 TikTok SKU ID，未回写库存: {missing:?}"))
        } else if is_site {
            let skus_json: Vec<Value> = stock_edits
                .iter()
                .map(|s| {
                    json!({
                        "id": sku_rows.get(&s.sku_id).and_then(|r| r.0.clone()).unwrap_or_default(),
                        "quantity": s.stock.unwrap()
                    })
                })
                .collect();
            call(
                "POST",
                format!("/product/202309/products/{tt}/inventory/update"),
                json!({"skus": skus_json}),
            )
            .await
        } else {
            Ok(())
        };
        let ok_flag = r.is_ok();
        part("sku_stock", r);
        if ok_flag {
            for s in &stock_edits {
                sqlx::query("UPDATE product_skus SET stock = $2 WHERE id = $1")
                    .bind(s.sku_id)
                    .bind(s.stock)
                    .execute(&state.pool)
                    .await?;
            }
        }
    }

    // Part 4: product attributes (partial_edit, shape per product APIs;
    // platform errors surface verbatim, local mirror only on success).
    if let Some(attrs) = &req.attributes {
        let build_vals = |a: &EditAttrReq| -> Vec<Value> {
            a.values
                .iter()
                .map(|v| match &v.id {
                    Some(vid) => json!({"id": vid, "name": v.name}),
                    None => json!({"name": v.name}),
                })
                .collect()
        };
        let attrs_json: Vec<Value> = attrs
            .iter()
            .map(|a| json!({"id": a.id, "values": build_vals(a)}))
            .collect();
        // Local mirror keeps the attribute name (the edit page needs it);
        // the platform payload above intentionally omits it.
        let mirror_json: Vec<Value> = attrs
            .iter()
            .map(|a| json!({"id": a.id, "name": a.name.clone().unwrap_or_default(), "values": build_vals(a)}))
            .collect();
        let r: Result<(), String> = if is_site {
            call(
                "POST",
                format!("/product/202509/products/{tt}/partial_edit"),
                json!({"product_attributes": attrs_json}),
            )
            .await
        } else {
            Ok(())
        };
        let ok_flag = r.is_ok();
        part("attributes", r);
        if ok_flag {
            sqlx::query(
                "UPDATE products SET
                   raw_payload = jsonb_set(CASE WHEN jsonb_typeof(raw_payload) = 'object' THEN raw_payload ELSE '{}'::jsonb END, '{product_attributes}', $3),
                   updated_at = now()
                 WHERE id = $1 AND tenant_id = $2",
            )
            .bind(id)
            .bind(user.tenant_id)
            .bind(json!(mirror_json))
            .execute(&state.pool)
            .await?;
        }
    }

    // Part 5: package weight / dimensions (partial_edit; mirror to the
    // package_* columns + raw_payload on success).
    if let Some(pkg) = &req.package {
        let weight = json!({
            "value": pkg.weight_value.clone().unwrap_or_default(),
            "unit": pkg.weight_unit.clone().unwrap_or_else(|| "GRAM".to_string()),
        });
        let dims = json!({
            "length": pkg.length.clone().unwrap_or_default(),
            "width": pkg.width.clone().unwrap_or_default(),
            "height": pkg.height.clone().unwrap_or_default(),
            "unit": pkg.dim_unit.clone().unwrap_or_else(|| "CENTIMETER".to_string()),
        });
        let r: Result<(), String> = if is_site {
            call(
                "POST",
                format!("/product/202509/products/{tt}/partial_edit"),
                json!({"package_weight": weight.clone(), "package_dimensions": dims.clone()}),
            )
            .await
        } else {
            Ok(())
        };
        let ok_flag = r.is_ok();
        part("package", r);
        if ok_flag {
            let parse = |s: &Option<String>| s.as_deref().and_then(|x| x.parse::<f64>().ok());
            sqlx::query(
                "UPDATE products SET package_weight = $3, package_length = $4,
                   package_width = $5, package_height = $6,
                   raw_payload = jsonb_set(jsonb_set(CASE WHEN jsonb_typeof(raw_payload) = 'object' THEN raw_payload ELSE '{}'::jsonb END, '{package_weight}', $7), '{package_dimensions}', $8),
                   updated_at = now()
                 WHERE id = $1 AND tenant_id = $2",
            )
            .bind(id)
            .bind(user.tenant_id)
            .bind(parse(&pkg.weight_value))
            .bind(parse(&pkg.length))
            .bind(parse(&pkg.width))
            .bind(parse(&pkg.height))
            .bind(weight)
            .bind(dims)
            .execute(&state.pool)
            .await?;
        }
    }

    // Part 6: compliance — no platform write-back API exists; stored
    // locally in raw_payload.compliance so the answers persist in the ERP.
    if let Some(comp) = &req.compliance {
        sqlx::query(
            "UPDATE products SET
               raw_payload = jsonb_set(CASE WHEN jsonb_typeof(raw_payload) = 'object' THEN raw_payload ELSE '{}'::jsonb END, '{compliance}', $3),
               updated_at = now()
             WHERE id = $1 AND tenant_id = $2",
        )
        .bind(id)
        .bind(user.tenant_id)
        .bind(comp.clone())
        .execute(&state.pool)
        .await?;
        results.push(json!({
            "part": "compliance",
            "ok": true,
            "note": "已本地保存（平台未开放合规字段回写接口）",
        }));
    }

    // Recompute product-level price range / total stock after local SKU mirrors.
    let any_sku_ok = results.iter().any(|r| {
        r.get("ok").and_then(|v| v.as_bool()) == Some(true)
            && matches!(r.get("part").and_then(|v| v.as_str()), Some("sku_price") | Some("sku_stock"))
    });
    if any_sku_ok {
        sqlx::query(
            "UPDATE products SET
               price_min = (SELECT MIN(price_sale) FROM product_skus WHERE product_id = $1),
               price_max = (SELECT MAX(price_sale) FROM product_skus WHERE product_id = $1),
               stock_total = (SELECT COALESCE(SUM(stock), 0) FROM product_skus WHERE product_id = $1),
               updated_at = now()
             WHERE id = $1 AND tenant_id = $2",
        )
        .bind(id)
        .bind(user.tenant_id)
        .execute(&state.pool)
        .await?;
    }

    Ok(ok(json!({"results": results, "local_only": local_only, "site_writeback": is_site})))
}

#[derive(Deserialize)]
pub struct StatusReq {
    pub status: String,
}

fn local_status_transition_allowed(from: &str, to: &str) -> bool {
    from == to || matches!((from, to), ("draft", "pending_publish") | ("pending_publish", "draft"))
}

pub async fn update_product_status(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(req): Json<StatusReq>,
) -> ApiResult<Json<Value>> {
    if !["draft", "pending_publish", "site_product"].contains(&req.status.as_str()) {
        return Err(ApiError::bad("invalid status"));
    }
    let cur: Option<String> = sqlx::query_scalar("SELECT status FROM products WHERE id = $1 AND tenant_id = $2")
        .bind(id)
        .bind(user.tenant_id)
        .fetch_optional(&state.pool)
        .await?;
    let cur = cur.ok_or_else(|| ApiError::not_found("product not found"))?;
    if !local_status_transition_allowed(&cur, &req.status) {
        return Err(ApiError::bad(format!("cannot move product from {cur} to {}", req.status)));
    }
    let updated = sqlx::query("UPDATE products SET status = $1, updated_at = now() WHERE id = $2 AND tenant_id = $3 AND status = $4")
        .bind(&req.status)
        .bind(id)
        .bind(user.tenant_id)
        .bind(&cur)
        .execute(&state.pool)
        .await?;
    if updated.rows_affected() == 0 {
        return Err(ApiError::bad("商品状态已变化，请刷新后重试"));
    }
    Ok(ok(product_json(&state, user.tenant_id, id).await?))
}

/// Publish a pending product to TikTok Shop. Requires the product to carry a
/// TikTok-ready payload in raw_payload.tiktok_create (images must already be
/// uploaded to TikTok, category/attributes resolved) — see docs/DESIGN.md.
pub async fn publish_product(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    // Serialize publication of this draft so repeated submissions cannot create
    // multiple platform products. A failed request rolls back on drop.
    let mut tx = state.pool.begin().await?;
    let row: Option<(Option<Uuid>, String, Option<Value>)> = sqlx::query_as(
        "SELECT shop_id, status, raw_payload FROM products WHERE id = $1 AND tenant_id = $2 FOR UPDATE",
    )
    .bind(id)
    .bind(user.tenant_id)
    .fetch_optional(&mut *tx)
    .await?;
    let (shop_id, status, raw) = row.ok_or_else(|| ApiError::not_found("product not found"))?;
    if status != "pending_publish" {
        return Err(ApiError::bad("only pending_publish products can be published"));
    }
    let shop_id = shop_id.ok_or_else(|| ApiError::bad("product has no target shop"))?;
    let payload = raw
        .as_ref()
        .and_then(|r| r.get("tiktok_create"))
        .cloned()
        .ok_or_else(|| ApiError::bad("product is missing raw_payload.tiktok_create (TikTok category/attributes/image URIs not prepared yet)"))?;
    let app_id: Option<Uuid> = sqlx::query_scalar("SELECT platform_app_id FROM shops WHERE id = $1")
        .bind(shop_id)
        .fetch_optional(&state.pool)
        .await?
        .flatten();
    let app_id = app_id.ok_or_else(|| ApiError::bad("shop has no platform app"))?;
    let app = crate::routes::shops::load_app(&state, app_id).await?;
    let (access_token, cipher) = crate::routes::shops::shop_token(&state, shop_id, app_id).await?;
    let log = tiktok::ApiLogCtx {
        pool: state.pool.clone(),
        tenant_id: Some(user.tenant_id),
        shop_id: Some(shop_id),
        platform_app_id: Some(app_id),
        trigger: "manual",
    };
    let data = tiktok::create_product(&state.http, &app, &access_token, &cipher, payload, Some(&log))
        .await
        .map_err(ApiError::from)?;
    let tiktok_id = data.get("product_id").and_then(|v| v.as_str()).unwrap_or_default().to_string();
    if tiktok_id.is_empty() {
        return Err(ApiError::bad("平台未返回商品 ID，请先同步店铺核对发布结果，勿重复提交"));
    }
    sqlx::query("UPDATE products SET status = 'site_product', tiktok_product_id = NULLIF($1,''), updated_at = now() WHERE id = $2")
        .bind(&tiktok_id)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(ok(json!({"product_id": id, "tiktok_product_id": tiktok_id, "status": "site_product"})))
}

#[cfg(test)]
mod status_tests {
    use super::local_status_transition_allowed;

    #[test]
    fn local_actions_cannot_fake_publication_or_revert_platform_products() {
        assert!(local_status_transition_allowed("draft", "pending_publish"));
        assert!(local_status_transition_allowed("pending_publish", "draft"));
        assert!(!local_status_transition_allowed("pending_publish", "site_product"));
        assert!(!local_status_transition_allowed("site_product", "pending_publish"));
    }
}

// ---------- orders (admin) ----------

#[derive(Deserialize)]
pub struct OrderQuery {
    pub shop_id: Option<Uuid>,
    pub status: Option<String>,
    /// Official-style status tab: all | unpaid | awaiting_shipment | shipped | completed | cancelled
    pub tab: Option<String>,
    pub q: Option<String>,
    pub page: Option<i64>,
    pub page_size: Option<i64>,
}

fn order_tab(status: &str) -> &'static str {
    match status {
        "UNPAID" => "unpaid",
        "AWAITING_SHIPMENT" | "AWAITING_COLLECTION" | "ON_HOLD" => "awaiting_shipment",
        "PARTIALLY_SHIPPING" | "AWAITING_DELIVERY" | "IN_TRANSIT" => "shipped",
        "DELIVERED" | "COMPLETED" => "completed",
        "CANCELLED" => "cancelled",
        _ => "all",
    }
}

fn order_status_label(status: &str) -> &'static str {
    match status {
        "UNPAID" => "待支付",
        "ON_HOLD" => "已搁置",
        "AWAITING_SHIPMENT" => "待发货",
        "AWAITING_COLLECTION" => "待揽收",
        "PARTIALLY_SHIPPING" => "部分发货",
        "AWAITING_DELIVERY" => "待收货",
        "IN_TRANSIT" => "运输中",
        "DELIVERED" => "已送达",
        "COMPLETED" => "已完成",
        "CANCELLED" => "已取消",
        _ => "未知",
    }
}

fn order_tab_statuses(tab: &str) -> Option<Vec<&'static str>> {
    match tab {
        "unpaid" => Some(vec!["UNPAID"]),
        "awaiting_shipment" => Some(vec!["AWAITING_SHIPMENT", "AWAITING_COLLECTION", "ON_HOLD"]),
        "shipped" => Some(vec!["PARTIALLY_SHIPPING", "AWAITING_DELIVERY", "IN_TRANSIT"]),
        "completed" => Some(vec!["DELIVERED", "COMPLETED"]),
        "cancelled" => Some(vec!["CANCELLED"]),
        _ => None,
    }
}

/// Pull logistics display fields out of the stored raw TikTok order payload.
fn order_logistics(raw: &Option<Value>, fulfillment_type: &str) -> Value {
    let raw = raw.clone().unwrap_or(Value::Null);
    let get_str = |v: &Value, keys: &[&str]| -> String {
        for k in keys {
            if let Some(x) = v.get(*k).and_then(|x| x.as_str()) {
                if !x.is_empty() {
                    return x.to_string();
                }
            }
        }
        String::new()
    };
    let pkg = raw
        .get("packages")
        .and_then(|p| p.as_array())
        .and_then(|a| a.first())
        .cloned()
        .unwrap_or(Value::Null);
    let shipping_type = get_str(&raw, &["shipping_type"]);
    let type_label = if shipping_type == "TIKTOK" || fulfillment_type.contains("TIKTOK") {
        "TikTok 物流"
    } else if shipping_type == "SELLER" {
        "商家物流"
    } else if !fulfillment_type.is_empty() {
        fulfillment_type
    } else {
        ""
    };
    let provider = {
        let a = get_str(&pkg, &["shipping_provider_name", "provider_name"]);
        if a.is_empty() { get_str(&raw, &["shipping_provider_name", "provider_name"]) } else { a }
    };
    let tracking_number = {
        let a = get_str(&pkg, &["tracking_number"]);
        if a.is_empty() { get_str(&raw, &["tracking_number"]) } else { a }
    };
    let delivery_option = {
        let a = get_str(&raw, &["delivery_option_name", "delivery_option"]);
        if a.is_empty() && shipping_type == "TIKTOK" { "标准运输".to_string() } else { a }
    };
    let delivery_deadline = get_str(&raw, &["delivery_time", "must_deliver_before", "shipping_due_time"]);
    json!({
        "type_label": type_label,
        "provider": provider,
        "tracking_number": tracking_number,
        "delivery_option": delivery_option,
        "delivery_deadline": delivery_deadline,
    })
}

pub async fn list_orders(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<OrderQuery>,
) -> ApiResult<Json<Value>> {
    let page = q.page.unwrap_or(1).max(1);
    let size = q.page_size.unwrap_or(100).clamp(1, 100);
    let offset = (page - 1) * size;
    let like = format!("%{}%", q.q.clone().unwrap_or_default());
    let tab_statuses: Option<Vec<&str>> = q.tab.as_deref().and_then(order_tab_statuses);
    let status_filter: Option<String> = if tab_statuses.is_some() { None } else { q.status.clone() };

    let rows: Vec<(Uuid, String, String, String, Option<f64>, String, String, Option<chrono::DateTime<chrono::Utc>>, String, Option<Value>)> =
        sqlx::query_as(
            "SELECT o.id, o.tiktok_order_id, o.status, o.currency, o.total_amount::float8, o.buyer_name, o.buyer_uid,
                    o.platform_create_time, o.fulfillment_type, o.raw_payload
             FROM orders o
             WHERE o.tenant_id = $1 AND ($2::uuid IS NULL OR o.shop_id = $2)
               AND ($3::text[] IS NULL OR o.status = ANY($3))
               AND ($4::text IS NULL OR o.status = $4) AND o.tiktok_order_id ILIKE $5
             ORDER BY o.platform_create_time DESC NULLS LAST LIMIT $6 OFFSET $7",
        )
        .bind(user.tenant_id)
        .bind(q.shop_id)
        .bind(tab_statuses)
        .bind(status_filter)
        .bind(&like)
        .bind(size)
        .bind(offset)
        .fetch_all(&state.pool)
        .await?;
    // Item aggregates + first item for the whole page in ONE query (was four
    // correlated subqueries per row).
    let order_ids: Vec<Uuid> = rows.iter().map(|r| r.0).collect();
    let item_rows: Vec<(Uuid, String, String, i64)> = if order_ids.is_empty() {
        Vec::new()
    } else {
        sqlx::query_as(
            "SELECT order_id, product_name, image_url, quantity FROM order_items
             WHERE order_id = ANY($1) ORDER BY id",
        )
        .bind(&order_ids)
        .fetch_all(&state.pool)
        .await?
    };
    let mut item_map: std::collections::HashMap<Uuid, (i64, i64, String, String)> = std::collections::HashMap::new();
    for (oid, name, img, qty) in &item_rows {
        let e = item_map.entry(*oid).or_insert_with(|| (0, 0, name.clone(), img.clone()));
        e.0 += 1;
        e.1 += qty;
    }
    let total: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM orders WHERE tenant_id = $1 AND ($2::uuid IS NULL OR shop_id = $2)
           AND ($3::text[] IS NULL OR status = ANY($3)) AND ($4::text IS NULL OR status = $4) AND tiktok_order_id ILIKE $5",
    )
    .bind(user.tenant_id)
    .bind(q.shop_id)
    .bind(q.tab.as_deref().and_then(order_tab_statuses))
    .bind(if q.tab.as_deref().and_then(order_tab_statuses).is_some() { None } else { q.status.clone() })
    .bind(&like)
    .fetch_one(&state.pool)
    .await?;

    // per-tab counts (shop filter applies, search text does not)
    let count_rows: Vec<(String, i64)> = sqlx::query_as(
        "SELECT status, COUNT(*) FROM orders WHERE tenant_id = $1 AND ($2::uuid IS NULL OR shop_id = $2) GROUP BY 1",
    )
    .bind(user.tenant_id)
    .bind(q.shop_id)
    .fetch_all(&state.pool)
    .await?;
    let mut counts = json!({"all": 0, "unpaid": 0, "awaiting_shipment": 0, "shipped": 0, "completed": 0, "cancelled": 0});
    for (st, c) in &count_rows {
        let t = order_tab(st);
        counts[t] = json!(counts[t].as_i64().unwrap_or(0) + c);
        counts["all"] = json!(counts["all"].as_i64().unwrap_or(0) + c);
    }
    let awaiting = counts["awaiting_shipment"].as_i64().unwrap_or(0);

    Ok(ok(json!({
        "total": total, "page": page, "page_size": size, "counts": counts,
        "pending_stats": {"awaiting_shipment": awaiting},
        "items": rows.iter().map(|r| json!({
            "id": r.0, "tiktok_order_id": r.1, "status": r.2, "status_label": order_status_label(&r.2),
            "tab": order_tab(&r.2),
            "currency": r.3, "total_amount": r.4,
            "buyer_name": r.9.as_ref().and_then(|raw| {
                ["buyer_nickname", "buyer_username", "user_name", "buyer_name"].iter()
                    .filter_map(|k| raw.get(*k).and_then(|v| v.as_str()))
                    .find(|v| !v.is_empty())
                    .map(|v| v.to_string())
            }).unwrap_or_else(|| r.5.clone()),
            "buyer_uid": r.6,
            "platform_create_time": r.7, "fulfillment_type": r.8,
            "item_count": item_map.get(&r.0).map(|e| e.0).unwrap_or(0),
            "total_qty": item_map.get(&r.0).map(|e| e.1).unwrap_or(0),
            "first_item": {
                "product_name": item_map.get(&r.0).map(|e| e.2.clone()).unwrap_or_default(),
                "image_url": item_map.get(&r.0).map(|e| e.3.clone()).unwrap_or_default()
            },
            "logistics": order_logistics(&r.9, &r.8)
        })).collect::<Vec<_>>()
    })))
}

pub async fn get_order(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let row: Option<(Uuid, Uuid, String, String, String, Option<f64>, Option<f64>, String, Option<chrono::DateTime<chrono::Utc>>, Option<Value>, Option<Value>)> =
        sqlx::query_as(
            "SELECT id, shop_id, tiktok_order_id, status, currency, total_amount::float8, payment_amount::float8, buyer_name, platform_create_time, raw_payload, recipient_info
             FROM orders WHERE id = $1 AND tenant_id = $2",
        )
        .bind(id)
        .bind(user.tenant_id)
        .fetch_optional(&state.pool)
        .await?;
    let r = row.ok_or_else(|| ApiError::not_found("order not found"))?;
    let items: Vec<(String, String, String, String, i64, Option<f64>)> = sqlx::query_as(
        "SELECT product_name, seller_sku, tiktok_product_id, image_url, quantity, price::float8 FROM order_items WHERE order_id = $1",
    )
    .bind(id)
    .fetch_all(&state.pool)
    .await?;
    Ok(ok(json!({
        "id": r.0, "shop_id": r.1, "tiktok_order_id": r.2, "status": r.3, "currency": r.4,
        "total_amount": r.5, "payment_amount": r.6, "buyer_name": r.7, "platform_create_time": r.8,
        "recipient": r.9.as_ref().and_then(|raw| raw.get("recipient_address").cloned()).unwrap_or(Value::Null),
        "recipient_info": r.10.clone().unwrap_or(Value::Null),
        "raw_payload": r.9,
        "items": items.iter().map(|it| json!({
            "product_name": it.0, "seller_sku": it.1, "tiktok_product_id": it.2,
            "image_url": it.3, "quantity": it.4, "price": it.5
        })).collect::<Vec<_>>()
    })))
}


// ---------- recipient completion via fulfillment APIs ----------

/// Find recipient-like objects (name + phone/address) anywhere in a payload,
/// scoring by how little masking they contain.
fn find_recipients(v: &Value, out: &mut Vec<(usize, Value)>) {
    match v {
        Value::Object(map) => {
            let name = map.get("name").and_then(|x| x.as_str()).unwrap_or_default();
            let phone = map.get("phone_number").and_then(|x| x.as_str()).unwrap_or_default();
            let has_addr = map.contains_key("address_detail")
                || map.contains_key("address_line1")
                || map.contains_key("full_address");
            if !name.is_empty() && (!phone.is_empty() || has_addr) {
                let masked = name.matches('*').count() + phone.matches('*').count();
                out.push((masked, Value::Object(map.clone())));
            }
            for val in map.values() {
                find_recipients(val, out);
            }
        }
        Value::Array(arr) => {
            for val in arr {
                find_recipients(val, out);
            }
        }
        _ => {}
    }
}

fn first_package_id(v: &Value) -> String {
    if let Some(pkgs) = v.get("packages").and_then(|x| x.as_array()) {
        for p in pkgs {
            let id = p.get("id").and_then(|x| x.as_str()).unwrap_or_default();
            if !id.is_empty() {
                return id.to_string();
            }
        }
    }
    String::new()
}

fn find_doc_url(v: &Value) -> String {
    match v {
        Value::Object(map) => {
            for key in ["doc_url", "document_url", "url", "file_url"] {
                if let Some(u) = map.get(key).and_then(|x| x.as_str()) {
                    if u.starts_with("http") {
                        return u.to_string();
                    }
                }
            }
            for val in map.values() {
                let u = find_doc_url(val);
                if !u.is_empty() {
                    return u;
                }
            }
            String::new()
        }
        Value::Array(arr) => {
            for val in arr {
                let u = find_doc_url(val);
                if !u.is_empty() {
                    return u;
                }
            }
            String::new()
        }
        _ => String::new(),
    }
}

/// Pull the fullest recipient block the platform exposes for this order:
/// order detail -> fulfillment package -> shipping label document. The plain
/// order APIs only return masked recipient data; the fulfillment side is
/// where the platform releases what shipping needs.
pub async fn refresh_order_recipient(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let row: Option<(Uuid, String, Option<Value>)> = sqlx::query_as(
        "SELECT shop_id, tiktok_order_id, raw_payload FROM orders WHERE id = $1 AND tenant_id = $2",
    )
    .bind(id)
    .bind(user.tenant_id)
    .fetch_optional(&state.pool)
    .await?;
    let (shop_id, order_id, raw) = row.ok_or_else(|| ApiError::not_found("order not found"))?;
    let raw = raw.unwrap_or(Value::Null);

    let app_row: Option<(Option<Uuid>,)> = sqlx::query_as("SELECT platform_app_id FROM shops WHERE id = $1")
        .bind(shop_id)
        .fetch_optional(&state.pool)
        .await?;
    let app_id = app_row.and_then(|r| r.0).ok_or_else(|| ApiError::bad("shop has no platform app"))?;
    let app = super::shops::load_app(&state, app_id).await?;
    let (token, cipher) = super::shops::shop_token(&state, shop_id, app_id).await?;
    let log = tiktok::ApiLogCtx {
        pool: state.pool.clone(),
        tenant_id: Some(user.tenant_id),
        shop_id: Some(shop_id),
        platform_app_id: Some(app_id),
        trigger: "manual",
    };

    let mut candidates: Vec<(usize, Value)> = Vec::new();
    let mut sources: Vec<&str> = Vec::new();

    // 1) order detail (may carry fuller recipient + the package id)
    let mut package_id = first_package_id(&raw);
    match tiktok::get_order_detail(&state.http, &app, &token, &cipher, &order_id, Some(&log)).await {
        Ok(detail) => {
            let order_obj = detail
                .get("orders")
                .and_then(|v| v.as_array())
                .and_then(|a| a.first())
                .cloned()
                .unwrap_or(detail);
            if package_id.is_empty() {
                package_id = first_package_id(&order_obj);
            }
            let before = candidates.len();
            find_recipients(&order_obj, &mut candidates);
            if candidates.len() > before {
                sources.push("order_detail");
            }
        }
        Err(e) => tracing::warn!("order detail for recipient failed: {e:#}"),
    }

    // 2) fulfillment package + 3) shipping label document
    let mut label_url = String::new();
    if !package_id.is_empty() {
        match tiktok::get_package(&state.http, &app, &token, &cipher, &package_id, Some(&log)).await {
            Ok(pkg) => {
                let before = candidates.len();
                find_recipients(&pkg, &mut candidates);
                if candidates.len() > before {
                    sources.push("fulfillment_package");
                }
            }
            Err(e) => tracing::warn!("package detail for recipient failed: {e:#}"),
        }
        match tiktok::get_shipping_document(&state.http, &app, &token, &cipher, &package_id, Some(&log)).await {
            Ok(doc) => {
                label_url = find_doc_url(&doc);
                if !label_url.is_empty() {
                    sources.push("shipping_label");
                }
            }
            Err(e) => tracing::warn!("shipping document failed: {e:#}"),
        }
    }

    candidates.sort_by_key(|(masked, _)| *masked);
    let best = candidates.first().map(|(_, v)| v.clone()).unwrap_or(Value::Null);
    let still_masked = candidates.first().map(|(m, _)| *m > 0).unwrap_or(true);
    let info = json!({
        "recipient": best,
        "label_url": label_url,
        "package_id": package_id,
        "sources": sources,
        "still_masked": still_masked,
        "fetched_at": chrono::Utc::now(),
    });
    sqlx::query("UPDATE orders SET recipient_info = $1, recipient_fetched_at = now() WHERE id = $2")
        .bind(&info)
        .bind(id)
        .execute(&state.pool)
        .await?;
    Ok(ok(info))
}

// ---------- plugin ingestion ----------

pub async fn plugin_list_shops(State(state): State<AppState>, parts: Parts) -> ApiResult<Json<Value>> {
    let tenant_id = tenant_from_plugin_key(&state, &parts).await?;
    let rows: Vec<(Uuid, String, String, String, String)> = sqlx::query_as(
        "SELECT id, shop_name, shop_id_external, region, status FROM shops WHERE tenant_id = $1 ORDER BY created_at",
    )
    .bind(tenant_id)
    .fetch_all(&state.pool)
    .await?;
    Ok(ok(rows
        .iter()
        .map(|r| json!({"id": r.0, "shop_name": r.1, "shop_id_external": r.2, "region": r.3, "status": r.4}))
        .collect::<Vec<_>>()))
}

/// Accepts the chuhaidaren plugin's canonical goodsInfo object and creates (or
/// updates, idempotent by extCode) a draft product in this ERP.
pub async fn plugin_create_product(
    State(state): State<AppState>,
    parts: Parts,
    Json(goods): Json<Value>,
) -> ApiResult<Json<Value>> {
    let tenant_id = tenant_from_plugin_key(&state, &parts).await?;

    let ext_code = s(&goods, "extCode");
    if ext_code.is_empty() {
        return Err(ApiError::bad("extCode is required"));
    }
    let title = {
        let en = s(&goods, "enName");
        if !en.is_empty() { en } else { s(&goods, "name") }
    };
    if title.is_empty() {
        return Err(ApiError::bad("enName/name is required"));
    }

    // target shop: explicit targetShopId (ERP shop uuid) wins; tiktokPop.shopId /
    // shopId are Dianxiaomi ids and are kept in raw_payload only.
    let shop_id: Option<Uuid> = s(&goods, "targetShopId").parse().ok();
    if let Some(sid) = shop_id {
        let owned: Option<Uuid> = sqlx::query_scalar("SELECT id FROM shops WHERE id = $1 AND tenant_id = $2")
            .bind(sid)
            .bind(tenant_id)
            .fetch_optional(&state.pool)
            .await?;
        if owned.is_none() {
            return Err(ApiError::bad("targetShopId does not belong to this tenant"));
        }
    }

    // images: mainImgUrl may be "a|b|c"; sliderImgUrls may be an array.
    let mut images: Vec<String> = Vec::new();
    let main = s(&goods, "mainImgUrl");
    for part in main.split('|') {
        if !part.is_empty() {
            images.push(part.to_string());
        }
    }
    if let Some(arr) = goods.get("sliderImgUrls").and_then(|v| v.as_array()) {
        for u in arr.iter().filter_map(|v| v.as_str()) {
            if !images.contains(&u.to_string()) {
                images.push(u.to_string());
            }
        }
    }
    let main_image = images.first().cloned().unwrap_or_default();

    let sku_arr = goods.get("skuArr").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let mut prices: Vec<f64> = sku_arr.iter().filter_map(|k| f(k, "priceBuy").or_else(|| f(k, "priceCost"))).collect();
    if prices.is_empty() {
        if let Some(p) = f(&goods, "priceBuy").or_else(|| f(&goods, "priceCost")) {
            prices.push(p);
        }
    }
    let price_min = prices.iter().cloned().fold(f64::INFINITY, f64::min);
    let price_max = prices.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    let stock_total: i64 = if !sku_arr.is_empty() {
        sku_arr.iter().map(|k| i(k, "stock")).sum()
    } else {
        i(&goods, "stock")
    };

    let tiktok_pop = goods.get("tiktokPop").cloned().unwrap_or(json!({}));
    let cates = tiktok_pop.get("cates").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let category_id = cates.last().and_then(|v| v.as_str().map(|x| x.to_string()).or_else(|| v.as_i64().map(|n| n.to_string())));

    let mut tx = state.pool.begin().await?;
    let product_id: Uuid = sqlx::query_scalar(
        "INSERT INTO products (tenant_id, shop_id, source, status, ext_code, from_plat, source_spu_code, source_url,
                               title, description, desc_html, currency, price_min, price_max, stock_total,
                               main_image_url, images, video_url, category_id, category_code, category_name, brand,
                               variants, package_length, package_width, package_height, package_weight, raw_payload)
         VALUES ($1,$2,'plugin','draft',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)
         ON CONFLICT (tenant_id, ext_code, COALESCE(shop_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE ext_code IS NOT NULL
         DO UPDATE SET title = EXCLUDED.title, description = EXCLUDED.description, desc_html = EXCLUDED.desc_html,
                       price_min = EXCLUDED.price_min, price_max = EXCLUDED.price_max, stock_total = EXCLUDED.stock_total,
                       main_image_url = EXCLUDED.main_image_url, images = EXCLUDED.images, raw_payload = EXCLUDED.raw_payload,
                       updated_at = now()
         RETURNING id",
    )
    .bind(tenant_id)
    .bind(shop_id)
    .bind(&ext_code)
    .bind(s(&goods, "fromPlat"))
    .bind(s(&goods, "spuCode"))
    .bind(s(&goods, "linkUrl"))
    .bind(&title)
    .bind(s(&goods, "description"))
    .bind(s(&goods, "descHtml"))
    .bind(if s(&goods, "currency").is_empty() { "USD".to_string() } else { s(&goods, "currency") })
    .bind(if prices.is_empty() { None } else { Some(price_min) })
    .bind(if prices.is_empty() { None } else { Some(price_max) })
    .bind(stock_total)
    .bind(&main_image)
    .bind(json!(images))
    .bind(s(&goods, "videoUrl"))
    .bind(&category_id)
    .bind(s(&goods, "cateCode"))
    .bind(s(&goods, "cateName"))
    .bind(s(&goods, "brand"))
    .bind(goods.get("skuVariant").cloned().unwrap_or(json!([])))
    .bind(f(&goods, "packageLength"))
    .bind(f(&goods, "packageWidth"))
    .bind(f(&goods, "packageHeight"))
    .bind(f(&goods, "packageWeight"))
    .bind(&goods)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query("DELETE FROM product_skus WHERE product_id = $1")
        .bind(product_id)
        .execute(&mut *tx)
        .await?;
    for sku in &sku_arr {
        sqlx::query(
            "INSERT INTO product_skus (product_id, sku_code, attr_vals, image_url, currency, price_cost, price_buy, price_sale, stock)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        )
        .bind(product_id)
        .bind(s(sku, "skuCode"))
        .bind(sku.get("skuAttrVal").cloned().unwrap_or(json!([])))
        .bind(s(sku, "skuImgUrl"))
        .bind(if s(sku, "currency").is_empty() { s(&goods, "currency") } else { s(sku, "currency") })
        .bind(f(sku, "priceCost"))
        .bind(f(sku, "priceBuy"))
        .bind(f(sku, "priceBuy"))
        .bind(i(sku, "stock"))
        .execute(&mut *tx)
        .await?;
    }

    sqlx::query("INSERT INTO plugin_submissions (tenant_id, product_id, ext_code, payload) VALUES ($1,$2,$3,$4)")
        .bind(tenant_id)
        .bind(product_id)
        .bind(&ext_code)
        .bind(&goods)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    Ok(ok(json!({"erpProductId": product_id, "status": "draft"})))
}
