use crate::{
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    routes::analytics::{load_shop_ctx, shop_log},
    tiktok,
    AppState,
};
use axum::{
    extract::{Query, State},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::FromRow;
use std::collections::BTreeMap;
use uuid::Uuid;

// ---------- 商品优化工具：列表 ----------

#[derive(Deserialize)]
pub struct OptimizerQuery {
    pub shop_id: Option<Uuid>,
    pub q: Option<String>,
    pub page: Option<i64>,
    pub page_size: Option<i64>,
    pub quality: Option<String>,
    pub issue: Option<String>,
}

#[derive(FromRow)]
struct OptRow {
    id: Uuid,
    title: String,
    description: String,
    images: Value,
    main_image_url: String,
    tiktok_product_id: Option<String>,
    currency: String,
    price_min: Option<f64>,
    stock_total: i64,
    title_len: i32,
    desc_len: i32,
    image_count: i64,
    sold_count: i64,
    orders_count: i64,
    last_opt_status: Option<String>,
    ai_enabled: bool,
}

fn image_urls(images: &Value) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(arr) = images.as_array() {
        for it in arr {
            if let Some(s) = it.as_str() {
                if s.starts_with("http") {
                    out.push(s.to_string());
                }
            } else if it.is_object() {
                // Full shape coverage (urls/thumb_urls arrays included);
                // bare TOS uri paths are rejected by the http check inside
                // the caller — img_from returns them, so filter here.
                let u = crate::worker::img_from(it);
                if u.starts_with("http") {
                    out.push(u);
                }
            }
            if out.len() >= 9 {
                break;
            }
        }
    }
    out
}

/// GET /api/optimizer/products
/// 发品质量/待改进部分为 ERP 本地规则评估（官方诊断在单品优化页内调官方接口）：
/// 图片 <3 → 图片；标题 <40 字 → 商品名称；描述 <100 字 → 描述。
/// 0 项 = 优质，1 项 = 一般，2+ 项 = 低质。
pub async fn optimizer_products(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<OptimizerQuery>,
) -> ApiResult<Json<Value>> {
    let page = q.page.unwrap_or(1).max(1);
    let page_size = q.page_size.unwrap_or(50).clamp(1, 100);
    let needle = q.q.clone().unwrap_or_default();
    // 发品质量/待改进部分是计算字段：带筛选时先取候选集（上限 1000）在内存里
    // 过滤再分页；无筛选时走 SQL 分页。
    let filtering = q.quality.is_some() || q.issue.is_some();
    let (fetch_limit, fetch_offset) = if filtering {
        (1000i64, 0i64)
    } else {
        (page_size, (page - 1) * page_size)
    };

    let rows: Vec<OptRow> = sqlx::query_as(
        "SELECT p.id, p.title, btrim(regexp_replace(COALESCE(NULLIF(p.desc_html, ''), NULLIF(p.description, ''), p.raw_payload->>'description', ''), '<[^>]*>', ' ', 'g')) AS description, p.images, p.main_image_url, p.tiktok_product_id, p.currency,
                p.price_min::float8 AS price_min, p.stock_total,
                char_length(p.title)::int AS title_len,
                char_length(btrim(regexp_replace(COALESCE(NULLIF(p.desc_html, ''), NULLIF(p.description, ''), p.raw_payload->>'description', ''), '<[^>]*>', ' ', 'g')))::int AS desc_len,
                CASE WHEN jsonb_typeof(p.images) = 'array' THEN jsonb_array_length(p.images) ELSE 0 END::bigint AS image_count,
                COALESCE(s.qty, 0) AS sold_count,
                COALESCE(s.orders, 0) AS orders_count,
                (SELECT r.status FROM optimization_records r
                  WHERE r.product_id = p.id ORDER BY r.created_at DESC LIMIT 1) AS last_opt_status,
                COALESCE(
                    (SELECT COALESCE((f.payload->>'enabled')::boolean, true)
                     FROM opportunity_favorites f
                     WHERE f.tenant_id = p.tenant_id AND f.kind = 'ai_enabled'
                       AND f.item_key = p.id::text),
                    EXISTS (SELECT 1 FROM opportunity_favorites f
                            WHERE f.tenant_id = p.tenant_id AND f.kind = 'ai_enabled'
                              AND f.item_key = '__default__')
                ) AS ai_enabled
         FROM products p
         LEFT JOIN (
             SELECT oi.tiktok_product_id AS tt_id,
                    SUM(oi.quantity)::bigint AS qty,
                    COUNT(DISTINCT oi.order_id)::bigint AS orders
             FROM order_items oi JOIN orders o ON o.id = oi.order_id
             WHERE o.tenant_id = $1
             GROUP BY oi.tiktok_product_id
         ) s ON s.tt_id = p.tiktok_product_id
         WHERE p.tenant_id = $1 AND (p.source = 'tiktok_sync' OR p.status = 'site_product')
           AND ($2::uuid IS NULL OR p.shop_id = $2)
           AND ($3 = '' OR p.title ILIKE '%' || $3 || '%' OR p.tiktok_product_id = $3)
         ORDER BY p.updated_at DESC
         LIMIT $4 OFFSET $5",
    )
    .bind(user.tenant_id)
    .bind(q.shop_id)
    .bind(&needle)
    .bind(fetch_limit)
    .bind(fetch_offset)
    .fetch_all(&state.pool)
    .await?;

    let mut all_items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            let mut issues: Vec<&str> = Vec::new();
            if r.image_count < 3 {
                issues.push("图片");
            }
            if r.title_len < 40 {
                issues.push("商品名称");
            }
            if r.desc_len < 100 {
                issues.push("描述");
            }
            let quality = match issues.len() {
                0 => "优质",
                1 => "一般",
                _ => "低质",
            };
            let desc_preview: String = r.description.chars().take(500).collect();
            json!({
                "id": r.id,
                "title": r.title,
                "description": desc_preview,
                "images": image_urls(&r.images),
                "main_image_url": r.main_image_url,
                "tiktok_product_id": r.tiktok_product_id,
                "currency": r.currency,
                "price_min": r.price_min,
                "stock_total": r.stock_total,
                "image_count": r.image_count,
                "quality": quality,
                "issues": issues,
                "sold_count": r.sold_count,
                "orders_count": r.orders_count,
                "last_opt_status": r.last_opt_status,
                "ai_enabled": r.ai_enabled,
            })
        })
        .collect();

    let (items, total): (Vec<Value>, i64) = if filtering {
        if let Some(want_q) = &q.quality {
            all_items.retain(|it| it.get("quality").and_then(|v| v.as_str()) == Some(want_q.as_str()));
        }
        if let Some(want_i) = &q.issue {
            all_items.retain(|it| {
                it.get("issues")
                    .and_then(|v| v.as_array())
                    .map(|arr| arr.iter().any(|x| x.as_str() == Some(want_i.as_str())))
                    .unwrap_or(false)
            });
        }
        let total = all_items.len() as i64;
        let start = ((page - 1) * page_size) as usize;
        let items = all_items
            .into_iter()
            .skip(start)
            .take(page_size as usize)
            .collect();
        (items, total)
    } else {
        let total: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM products
             WHERE tenant_id = $1 AND (source = 'tiktok_sync' OR status = 'site_product')
               AND ($2::uuid IS NULL OR shop_id = $2)
               AND ($3 = '' OR title ILIKE '%' || $3 || '%'
                    OR tiktok_product_id = $3)",
        )
        .bind(user.tenant_id)
        .bind(q.shop_id)
        .bind(&needle)
        .fetch_one(&state.pool)
        .await?;
        (all_items, total)
    };

    // 优化效果（ERP 本地统计：optimization_records）
    let stats: (i64, i64, i64) = sqlx::query_as(
        "SELECT COUNT(DISTINCT product_id) FILTER (WHERE status = 'applied'),
                COUNT(*),
                COUNT(*) FILTER (WHERE status = 'draft')
         FROM optimization_records WHERE tenant_id = $1",
    )
    .bind(user.tenant_id)
    .fetch_one(&state.pool)
    .await?;

    Ok(ok(json!({
        "items": items,
        "total": total,
        "page": page,
        "page_size": page_size,
        "stats": {
            "optimized_products": stats.0,
            "total_records": stats.1,
            "draft_records": stats.2,
        },
    })))
}

// ---------- 收藏 / 提报 / AI 开关（本地状态） ----------

#[derive(Deserialize)]
pub struct FavListQuery {
    pub kind: Option<String>,
}

#[derive(FromRow)]
struct FavRow {
    id: Uuid,
    kind: String,
    item_key: String,
    payload: Value,
    status: Option<String>,
    created_at: chrono::DateTime<chrono::Utc>,
}

pub async fn favorites_list(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<FavListQuery>,
) -> ApiResult<Json<Value>> {
    let rows: Vec<FavRow> = sqlx::query_as(
        "SELECT id, kind, item_key, payload, status, created_at
         FROM opportunity_favorites
         WHERE tenant_id = $1 AND ($2::text IS NULL OR kind = $2)
         ORDER BY created_at DESC LIMIT 500",
    )
    .bind(user.tenant_id)
    .bind(q.kind.as_deref())
    .fetch_all(&state.pool)
    .await?;
    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "id": r.id, "kind": r.kind, "item_key": r.item_key,
                "payload": r.payload, "status": r.status,
                "created_at": r.created_at,
            })
        })
        .collect();
    Ok(ok(json!({ "items": items })))
}

#[derive(Deserialize)]
pub struct FavAddBody {
    pub kind: String,
    pub item_key: String,
    pub payload: Option<Value>,
    pub status: Option<String>,
}

pub async fn favorites_add(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<FavAddBody>,
) -> ApiResult<Json<Value>> {
    let kind_ok = matches!(
        body.kind.as_str(),
        "product" | "keyword" | "submission" | "ai_enabled" | "discount_plan" | "pricing_appeal"
    ) || body.kind.starts_with("trend_");
    if !kind_ok {
        return Err(ApiError::bad(
            "kind must be product|keyword|submission|ai_enabled|trend_*",
        ));
    }
    if body.item_key.trim().is_empty() {
        return Err(ApiError::bad("item_key is required"));
    }
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO opportunity_favorites (tenant_id, kind, item_key, payload, status)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, kind, item_key)
         DO UPDATE SET payload = EXCLUDED.payload, status = EXCLUDED.status
         RETURNING id",
    )
    .bind(user.tenant_id)
    .bind(&body.kind)
    .bind(body.item_key.trim())
    .bind(body.payload.clone().unwrap_or_else(|| json!({})))
    .bind(body.status.as_deref())
    .fetch_one(&state.pool)
    .await?;
    Ok(ok(json!({ "id": id })))
}

#[derive(Deserialize)]
pub struct FavRemoveQuery {
    pub kind: String,
    pub item_key: String,
}

pub async fn favorites_remove(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<FavRemoveQuery>,
) -> ApiResult<Json<Value>> {
    let n = sqlx::query(
        "DELETE FROM opportunity_favorites WHERE tenant_id = $1 AND kind = $2 AND item_key = $3",
    )
    .bind(user.tenant_id)
    .bind(&q.kind)
    .bind(&q.item_key)
    .execute(&state.pool)
    .await?
    .rows_affected();
    Ok(ok(json!({ "removed": n })))
}

// ---------- 热门关键词：本店在售商品官方 SEO 词聚合 ----------

#[derive(Deserialize)]
pub struct KeywordsQuery {
    pub shop_id: Uuid,
}

/// GET /api/opportunities/keywords?shop_id=
/// 官方没有关键词榜单 API；这里取本店在售商品（最多 20 个）的官方 SEO 词聚合，
/// 按覆盖商品数排序，作为 ERP 版「热门关键词」。
pub async fn keywords(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<KeywordsQuery>,
) -> ApiResult<Json<Value>> {
    let ids: Vec<String> = sqlx::query_scalar(
        "SELECT tiktok_product_id FROM products
         WHERE tenant_id = $1 AND shop_id = $2 AND (source = 'tiktok_sync' OR status = 'site_product')
           AND tiktok_product_id IS NOT NULL
           AND COALESCE(raw_payload->>'status', '') = 'ACTIVATE'
         ORDER BY updated_at DESC LIMIT 20",
    )
    .bind(user.tenant_id)
    .bind(q.shop_id)
    .fetch_all(&state.pool)
    .await?;
    if ids.is_empty() {
        return Ok(ok(json!({
            "keywords": [],
            "note": "该店铺暂无在售（ACTIVATE）站点商品，无法聚合 SEO 词",
        })));
    }
    let ctx = load_shop_ctx(&state, user.tenant_id, q.shop_id).await?;
    let log = shop_log(&state, user.tenant_id, q.shop_id, ctx.app_id);
    let query = vec![
        ("shop_cipher".to_string(), ctx.cipher.clone()),
        ("product_ids".to_string(), ids.join(",")),
    ];
    let v = tiktok::api_call(
        &state.http,
        &ctx.app,
        &ctx.token,
        "GET",
        "/product/202405/products/seo_words",
        &query,
        None,
        Some(&log),
    )
    .await
    .map_err(|e| ApiError::bad(e.to_string()))?;

    // data.products[].seo_words[].text（结构按官方文档；解析做防御处理）
    // 同时记录每个词来自哪些商品（供关键词详情抽屉展示覆盖商品）。
    let mut word_products: BTreeMap<String, Vec<String>> = BTreeMap::new();
    if let Some(products) = v
        .get("data")
        .and_then(|d| d.get("products"))
        .and_then(|p| p.as_array())
    {
        for (pi, p) in products.iter().enumerate() {
            let pid = p
                .get("product_id")
                .and_then(|x| x.as_str())
                .or_else(|| p.get("id").and_then(|x| x.as_str()))
                .map(|s| s.to_string())
                // 响应未带 product_id 时用占位保住计数（详情列表会自然过滤掉）
                .unwrap_or_else(|| format!("__anon_{pi}"));
            if let Some(words) = p.get("seo_words").and_then(|w| w.as_array()) {
                let mut seen: Vec<String> = Vec::new();
                for w in words {
                    if let Some(t) = w.get("text").and_then(|t| t.as_str()) {
                        let t = t.trim().to_string();
                        if !t.is_empty() && !seen.contains(&t) {
                            seen.push(t);
                        }
                    }
                }
                for t in seen {
                    word_products.entry(t).or_default().push(pid.clone());
                }
            }
        }
    }
    // tt id → 本地商品（标题/主图/本地 id）
    #[derive(FromRow)]
    struct LocalProd {
        id: Uuid,
        tiktok_product_id: Option<String>,
        title: String,
        main_image_url: String,
    }
    let locals: Vec<LocalProd> = sqlx::query_as(
        "SELECT id, tiktok_product_id, title, main_image_url FROM products
         WHERE tenant_id = $1 AND tiktok_product_id = ANY($2)",
    )
    .bind(user.tenant_id)
    .bind(&ids)
    .fetch_all(&state.pool)
    .await?;
    let local_map: BTreeMap<String, Value> = locals
        .into_iter()
        .filter_map(|lp| {
            lp.tiktok_product_id.map(|tt| {
                (
                    tt,
                    json!({
                        "id": lp.id,
                        "title": lp.title,
                        "image": lp.main_image_url,
                    }),
                )
            })
        })
        .collect();
    let mut kws: Vec<Value> = word_products
        .into_iter()
        .map(|(text, tt_ids)| {
            let products: Vec<Value> = tt_ids
                .iter()
                .filter_map(|tt| local_map.get(tt).cloned())
                .take(20)
                .collect();
            json!({
                "text": text,
                "product_count": tt_ids.len(),
                "products": products,
            })
        })
        .collect();
    kws.sort_by(|a, b| {
        b["product_count"]
            .as_i64()
            .unwrap_or(0)
            .cmp(&a["product_count"].as_i64().unwrap_or(0))
    });
    Ok(ok(json!({
        "keywords": kws,
        "products_checked": ids.len(),
        "note": "关键词来自本店在售商品的官方 SEO 词聚合（官方未开放关键词榜单 API）",
    })))
}
