use crate::{routes::shops, tiktok, AppState};
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use uuid::Uuid;

pub async fn refresh_creator(state: &AppState, tenant_id: Uuid, creator_id: Uuid) -> Result<()> {
    let row: Option<(Uuid, String)> = sqlx::query_as(
        "SELECT c.platform_app_id, t.refresh_token FROM eligible_app_creators c JOIN creator_tokens t ON t.creator_id = c.id
         WHERE c.id = $1 AND c.tenant_id = $2",
    )
    .bind(creator_id)
    .bind(tenant_id)
    .fetch_optional(&state.pool)
    .await?;
    let (platform_app_id, refresh) = row.ok_or_else(|| anyhow!("creator/token not found"))?;
    let app = shops::load_app(state, platform_app_id).await.map_err(|e| anyhow!(e.msg.clone()))?;
    let log = tiktok::ApiLogCtx {
        pool: state.pool.clone(),
        tenant_id: Some(tenant_id),
        shop_id: None,
        platform_app_id: Some(platform_app_id),
        trigger: "token_refresh",
    };
    let tokens = tiktok::refresh_token(&state.http, &app, &refresh, Some(&log)).await?;
    crate::routes::creators::save_creator_tokens(state, creator_id, &tokens).await?;
    Ok(())
}

pub async fn refresh_shop(state: &AppState, tenant_id: Uuid, shop_id: Uuid) -> Result<()> {
    let row: Option<(Option<Uuid>, String)> = sqlx::query_as(
        "SELECT s.platform_app_id, t.refresh_token FROM eligible_app_shops s JOIN shop_tokens t ON t.shop_id = s.id
         WHERE s.id = $1 AND s.tenant_id = $2",
    )
    .bind(shop_id)
    .bind(tenant_id)
    .fetch_optional(&state.pool)
    .await?;
    let (platform_app_id, refresh) = row.ok_or_else(|| anyhow!("shop/token not found"))?;
    let platform_app_id = platform_app_id.ok_or_else(|| anyhow!("shop has no platform app"))?;
    let app = shops::load_app(state, platform_app_id).await.map_err(|e| anyhow!(e.msg))?;
    let log = tiktok::ApiLogCtx {
        pool: state.pool.clone(),
        tenant_id: Some(tenant_id),
        shop_id: Some(shop_id),
        platform_app_id: Some(platform_app_id),
        trigger: "token_refresh",
    };
    let tokens = tiktok::refresh_token(&state.http, &app, &refresh, Some(&log)).await?;
    let mut tx=state.pool.begin().await?;
    let current:Option<Uuid>=sqlx::query_scalar("SELECT s.id FROM shops s JOIN shop_tokens t ON t.shop_id=s.id WHERE s.id=$1 AND s.platform_app_id=$2 AND t.refresh_token=$3 FOR UPDATE OF s,t")
        .bind(shop_id).bind(platform_app_id).bind(&refresh).fetch_optional(&mut *tx).await?;
    if current.is_none(){return Ok(());}
    shops::save_tokens(&mut tx, shop_id, &tokens).await?;
    sqlx::query("UPDATE shops SET status = 'authorized', updated_at = now() WHERE id = $1")
        .bind(shop_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

pub(crate) async fn shop_ctx(state: &AppState, shop_id: Uuid) -> Result<(tiktok::TikTokApp, String, String, Uuid, Uuid)> {
    let row: Option<(Option<Uuid>, Uuid)> = sqlx::query_as("SELECT platform_app_id, tenant_id FROM shops WHERE id = $1")
        .bind(shop_id)
        .fetch_optional(&state.pool)
        .await?;
    let (app_id, tenant_id) = row.ok_or_else(|| anyhow!("shop not found"))?;
    let app_id = app_id.ok_or_else(|| anyhow!("shop has no platform app"))?;
    let app = shops::load_app(state, app_id).await.map_err(|e| anyhow!(e.msg))?;
    let (access_token, cipher) = shops::shop_token(state, shop_id, app_id).await.map_err(|e| anyhow!(e.msg))?;
    Ok((app, access_token, cipher, tenant_id, app_id))
}

pub(crate) fn log_ctx(state: &AppState, tenant_id: Uuid, shop_id: Uuid, app_id: Uuid, trigger: &str) -> tiktok::ApiLogCtx {
    let trigger: &'static str = match trigger {
        "scheduled" => "scheduled",
        "webhook" => "webhook",
        _ => "manual",
    };
    tiktok::ApiLogCtx {
        pool: state.pool.clone(),
        tenant_id: Some(tenant_id),
        shop_id: Some(shop_id),
        platform_app_id: Some(app_id),
        trigger,
    }
}

fn ts(v: &Value, key: &str) -> Option<chrono::DateTime<chrono::Utc>> {
    v.get(key)
        .and_then(|x| x.as_i64())
        .and_then(|t| chrono::DateTime::from_timestamp(t, 0))
}

/// Extract an image URL from any of TikTok's image value shapes: a plain
/// string, or an object with urls / thumb_urls / url_list arrays or a url
/// string (the OEC product_image shape included).
pub fn img_from(im: &Value) -> String {
    if let Some(u) = im.as_str() {
        return u.to_string();
    }
    for key in ["urls", "thumb_urls", "url_list"] {
        if let Some(u) = im
            .get(key)
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|v| v.as_str())
        {
            return u.to_string();
        }
    }
    im.get("url")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string()
}

async fn sync_products(state: &AppState, _job_id: Uuid, shop_id: Uuid, trigger: &str) -> Result<(i64, i64)> {
    let (app, token, cipher, tenant_id, app_id) = shop_ctx(state, shop_id).await?;
    let log = log_ctx(state, tenant_id, shop_id, app_id, trigger);
    let mut page_token = String::new();
    let (mut fetched, mut upserted) = (0i64, 0i64);
    loop {
        let data = tiktok::search_products(&state.http, &app, &token, &cipher, &page_token, Some(&log)).await?;
        let items = data.get("products").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        for p in &items {
            fetched += 1;
            let pid = p.get("id").and_then(|v| v.as_str()).unwrap_or_default().to_string();
            if pid.is_empty() {
                continue;
            }
            let fetched_at = chrono::Utc::now();
            let detail = tiktok::get_product_detail(&state.http, &app, &token, &cipher, &pid, Some(&log)).await?;
            let full = detail.get("product").cloned().unwrap_or(detail);
            validate_snapshot(&full, &pid)?;
            upserted += upsert_product(state, tenant_id, shop_id, &full, fetched_at).await?;
        }
        page_token = data.get("next_page_token").and_then(|v| v.as_str()).unwrap_or_default().to_string();
        if page_token.is_empty() || items.is_empty() {
            break;
        }
    }
    sync_promo_prices(state, shop_id, trigger).await;
    Ok((fetched, upserted))
}

/// Best-effort: pull ongoing promotion activities and store each product's
/// lowest activity price into products.promo_price. Seller Center's promo
/// price comes from these activities, not from the product payload. Failures
/// are logged and never fail the product sync itself.
async fn sync_promo_prices(state: &AppState, shop_id: Uuid, trigger: &str) {
    let (app, token, cipher, tenant_id, app_id) = match shop_ctx(state, shop_id).await {
        Ok(v) => v,
        Err(_) => return,
    };
    let log = log_ctx(state, tenant_id, shop_id, app_id, trigger);
    let data = match tiktok::search_activities(&state.http, &app, &token, &cipher, Some(&log)).await {
        Ok(d) => d,
        Err(e) => {
            tracing::warn!("promo activities search failed: {e:#}");
            return;
        }
    };
    let activities = data.get("activities").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let price_rows: Vec<(String, f64)> = sqlx::query_as(
        "SELECT tiktok_product_id, price_min::float8 FROM products
         WHERE shop_id = $1 AND source = 'tiktok_sync' AND tiktok_product_id IS NOT NULL AND price_min IS NOT NULL",
    )
    .bind(shop_id)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();
    let list_price: std::collections::HashMap<String, f64> = price_rows.into_iter().collect();
    if list_price.is_empty() {
        return;
    }
    fn num(v: &Value) -> Option<f64> {
        v.as_f64().or_else(|| v.as_str().and_then(|x| x.parse::<f64>().ok()))
    }
    fn walk(
        v: &Value,
        product: &mut Option<String>,
        list_price: &std::collections::HashMap<String, f64>,
        out: &mut Vec<(String, f64)>,
    ) {
        match v {
            Value::Object(map) => {
                let mut cur = product.clone();
                if let Some(id) = map.get("id").and_then(|x| x.as_str()) {
                    if list_price.contains_key(id) {
                        cur = Some(id.to_string());
                    }
                }
                if let Some(pid) = &cur {
                    let base = list_price[pid];
                    for key in ["discount_price", "activity_price", "promotion_price", "promo_price"] {
                        if let Some(p) = map.get(key).and_then(num) {
                            if p > 0.0 && p < base {
                                out.push((pid.clone(), p));
                            }
                        }
                    }
                    for key in ["discount_percent", "discount_rate", "discount_percentage"] {
                        if let Some(p) = map.get(key).and_then(num) {
                            let frac = if p > 1.0 { p / 100.0 } else { p };
                            if frac > 0.0 && frac < 1.0 {
                                out.push((pid.clone(), (base * (1.0 - frac) * 100.0).round() / 100.0));
                            }
                        }
                    }
                    if !map.contains_key("discount_percent") && !map.contains_key("discount_rate") {
                        if let Some(a) = map.get("discount_amount").and_then(num) {
                            if a > 0.0 && a < base {
                                out.push((pid.clone(), base - a));
                            }
                        }
                    }
                }
                for val in map.values() {
                    walk(val, &mut cur, list_price, out);
                }
            }
            Value::Array(arr) => {
                for val in arr {
                    walk(val, product, list_price, out);
                }
            }
            _ => {}
        }
    }
    let mut best: std::collections::HashMap<String, f64> = std::collections::HashMap::new();
    for act in &activities {
        let status = act.get("status").and_then(|v| v.as_str()).unwrap_or_default();
        if !status.is_empty() && !["ONGOING", "ACTIVE", "IN_PROGRESS", "RUNNING"].contains(&status) {
            continue;
        }
        let aid = act.get("id").and_then(|v| v.as_str()).unwrap_or_default().to_string();
        if aid.is_empty() {
            continue;
        }
        match tiktok::get_activity(&state.http, &app, &token, &cipher, &aid, Some(&log)).await {
            Ok(detail) => {
                let mut found: Vec<(String, f64)> = Vec::new();
                let mut start: Option<String> = None;
                walk(&detail, &mut start, &list_price, &mut found);
                for (pid, price) in found {
                    let e = best.entry(pid).or_insert(f64::INFINITY);
                    if price < *e {
                        *e = price;
                    }
                }
            }
            Err(e) => tracing::warn!("promo activity {aid} detail failed: {e:#}"),
        }
    }
    for (pid, price) in &best {
        let _ = sqlx::query("UPDATE products SET promo_price = $1 WHERE shop_id = $2 AND tiktok_product_id = $3")
            .bind(price)
            .bind(shop_id)
            .bind(pid)
            .execute(&state.pool)
            .await;
    }
    if !best.is_empty() {
        tracing::info!("promo prices updated for {} products", best.len());
    }
}

async fn sync_orders(state: &AppState, job_id: Uuid, shop_id: Uuid, trigger: &str) -> Result<(i64, i64)> {
    let _ = job_id;
    let (app, token, cipher, tenant_id, app_id) = shop_ctx(state, shop_id).await?;
    let log = log_ctx(state, tenant_id, shop_id, app_id, trigger);
    // A successful full scan is the cursor; targeted updates must not advance it.
    let from: i64 = sqlx::query_scalar::<_, Option<chrono::DateTime<chrono::Utc>>>(
        "SELECT last_order_sync_at FROM shops WHERE id = $1",
    )
    .bind(shop_id)
    .fetch_one(&state.pool)
    .await?
    .map(|t| (t - chrono::Duration::minutes(10)).timestamp())
    .unwrap_or_else(|| (chrono::Utc::now() - chrono::Duration::days(90)).timestamp());
    let mut page_token = String::new();
    let (mut fetched, mut upserted) = (0i64, 0i64);
    loop {
        let fetched_at = chrono::Utc::now();
        let data = tiktok::search_orders(&state.http, &app, &token, &cipher, from, &page_token, Some(&log)).await?;
        let items = data.get("orders").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        for o in &items {
            fetched += 1;
            let oid = o.get("id").and_then(|v| v.as_str()).unwrap_or_default().to_string();
            if oid.is_empty() {
                continue;
            }
            upserted += upsert_order(state, tenant_id, shop_id, o, fetched_at).await?;
        }
        page_token = data.get("next_page_token").and_then(|v| v.as_str()).unwrap_or_default().to_string();
        if page_token.is_empty() || items.is_empty() {
            break;
        }
    }
    Ok((fetched, upserted))
}


pub(crate) fn validate_snapshot(value: &Value, expected_id: &str) -> Result<()> {
    if expected_id.is_empty() || value.get("id").and_then(Value::as_str) != Some(expected_id)
        || value.get("status").and_then(Value::as_str).unwrap_or_default().is_empty() {
        return Err(anyhow!("upstream detail missing expected resource/status"));
    }
    Ok(())
}

/// Transaction-level lock serializes writes of one resource, including its
/// children. Fetch-start times fence overlapping requests with missing/equal
/// upstream versions. An older platform version can never overwrite a newer one.
async fn snapshot_transaction<'a>(
    state: &'a AppState, shop: Uuid, kind: &str, id: &str,
    version: Option<chrono::DateTime<chrono::Utc>>, fetched: chrono::DateTime<chrono::Utc>,
) -> Result<Option<sqlx::Transaction<'a, sqlx::Postgres>>> {
    let mut tx = state.pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))")
        .bind(format!("{shop}:{kind}:{id}")).execute(&mut *tx).await?;
    let query = match kind {
        "products" => "SELECT platform_update_time,platform_fetched_at FROM products WHERE shop_id=$1 AND tiktok_product_id=$2",
        _ => "SELECT platform_update_time,platform_fetched_at FROM orders WHERE shop_id=$1 AND tiktok_order_id=$2",
    };
    let current: Option<(Option<chrono::DateTime<chrono::Utc>>, Option<chrono::DateTime<chrono::Utc>>)> =
        sqlx::query_as(query).bind(shop).bind(id).fetch_optional(&mut *tx).await?;
    if let Some((old_version, old_fetch)) = current {
        if old_fetch.is_some_and(|old| old > fetched)
            || matches!((old_version,version),(Some(old),Some(new)) if old > new) {
            return Ok(None);
        }
    }
    Ok(Some(tx))
}

pub(crate) async fn upsert_product(state: &AppState, tenant_id: Uuid, shop_id: Uuid,
    full: &Value, fetched_at: chrono::DateTime<chrono::Utc>) -> Result<i64> {
    let pid = full.get("id").and_then(Value::as_str).unwrap_or_default();
    validate_snapshot(full, pid)?;
    let Some(mut tx) = snapshot_transaction(state, shop_id, "products", pid, ts(full,"update_time"), fetched_at).await? else { return Ok(0) };
    let title = full.get("title").and_then(Value::as_str).unwrap_or_default();
    fn img_url(im: &Value) -> String {
        img_from(im)
    }
    let mut images: Vec<String> = Vec::new();
    for key in ["main_images", "images"] {
        if let Some(imgs) = full.get(key).and_then(|v| v.as_array()) {
            for im in imgs {
                let u = img_url(im);
                if !u.is_empty() {
                    images.push(u);
                }
            }
        }
        if !images.is_empty() {
            break;
        }
    }
    if images.is_empty() {
        // Single-object image fields (main_image / product_image
        // object / main_image_url string) — same class of miss as
        // the 2026-11-24 Queens Realm empty-images incident.
        for key in ["main_image", "product_image", "image", "main_image_url"] {
            if let Some(im) = full.get(key) {
                let u = img_url(im);
                if u.starts_with("http") {
                    images.push(u);
                    break;
                }
            }
        }
    }
    // Product video (B2): the products.video_url column existed but
    // nothing ever wrote it. Extract defensively from the detail
    // payload's videos[] / video shapes.
    let mut video_url = String::new();
    if let Some(vids) = full.get("videos").and_then(|v| v.as_array()) {
        for v in vids {
            let u = v
                .get("url")
                .and_then(|x| x.as_str())
                .or_else(|| v.as_str())
                .unwrap_or_default();
            if !u.is_empty() {
                video_url = u.to_string();
                break;
            }
        }
    }
    if video_url.is_empty() {
        if let Some(v) = full.get("video") {
            video_url = v
                .get("url")
                .and_then(|x| x.as_str())
                .or_else(|| v.as_str())
                .unwrap_or_default()
                .to_string();
        }
    }
    let skus = full.get("skus").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let mut stock: i64 = 0;
    let mut prices: Vec<f64> = Vec::new();
    for sk in &skus {
        if let Some(inv) = sk.get("inventory").and_then(|v| v.as_array()) {
            for iv in inv {
                stock += iv.get("quantity").and_then(|v| v.as_i64()).unwrap_or(0);
            }
        }
        if let Some(pr) = sk.get("price").and_then(|v| v.get("tax_exclusive_price")).and_then(|v| v.as_str()) {
            if let Ok(x) = pr.parse::<f64>() {
                prices.push(x);
            }
        }
    }
    let mut raw_promo: Option<f64> = None;
    for sk in &skus {
        if let Some(pr) = sk.get("price") {
            let sale = pr.get("sale_price").and_then(|v| v.as_str()).and_then(|x| x.parse::<f64>().ok());
            let list = pr.get("tax_exclusive_price").and_then(|v| v.as_str()).and_then(|x| x.parse::<f64>().ok());
            if let (Some(sale), Some(list)) = (sale, list) {
                if sale < list {
                    raw_promo = Some(raw_promo.map_or(sale, |a: f64| a.min(sale)));
                }
            }
        }
    }
    let currency = skus
        .first()
        .and_then(|sk| sk.get("price"))
        .and_then(|pr| pr.get("currency"))
        .and_then(|v| v.as_str())
        .unwrap_or("USD")
        .to_string();
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO products (tenant_id, shop_id, source, status, tiktok_product_id, title, currency,
                               price_min, price_max, stock_total, main_image_url, images, raw_payload, promo_price, video_url, description, desc_html, platform_update_time, platform_fetched_at)
         VALUES ($1,$2,'tiktok_sync','site_product',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,COALESCE($14,''),COALESCE($14,''),$15,$16)
         ON CONFLICT (shop_id, tiktok_product_id) WHERE tiktok_product_id IS NOT NULL
         DO UPDATE SET title = EXCLUDED.title, currency = EXCLUDED.currency,
                       platform_update_time = COALESCE(EXCLUDED.platform_update_time, products.platform_update_time),
                       platform_fetched_at = EXCLUDED.platform_fetched_at, price_min = EXCLUDED.price_min, price_max = EXCLUDED.price_max,
                       stock_total = EXCLUDED.stock_total, main_image_url = EXCLUDED.main_image_url,
                       images = EXCLUDED.images, raw_payload = EXCLUDED.raw_payload,
                       description = COALESCE($14, products.description), desc_html = COALESCE($14, products.desc_html),
                       video_url = COALESCE(NULLIF(EXCLUDED.video_url, ''), products.video_url),
                       promo_price = COALESCE(EXCLUDED.promo_price, products.promo_price), updated_at = now()
         RETURNING id",
    )
    .bind(tenant_id)
    .bind(shop_id)
    .bind(&pid)
    .bind(&title)
    .bind(&currency)
    .bind(prices.iter().cloned().fold(f64::INFINITY, f64::min).is_finite().then(|| prices.iter().cloned().fold(f64::INFINITY, f64::min)))
    .bind(prices.iter().cloned().fold(f64::NEG_INFINITY, f64::max).is_finite().then(|| prices.iter().cloned().fold(f64::NEG_INFINITY, f64::max)))
    .bind(stock)
    .bind(images.first().cloned().unwrap_or_default())
    .bind(json!(images))
    .bind(full)
    .bind(raw_promo)
    .bind(&video_url)
    .bind(full.get("description").and_then(Value::as_str))
    .bind(ts(full, "update_time"))
    .bind(fetched_at)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM product_skus WHERE product_id = $1").bind(id).execute(&mut *tx).await?;
    for sk in &skus {
        let q: i64 = sk
            .get("inventory")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().map(|iv| iv.get("quantity").and_then(|v| v.as_i64()).unwrap_or(0)).sum())
            .unwrap_or(0);
        let price = sk.get("price").and_then(|v| v.get("tax_exclusive_price")).and_then(|v| v.as_str()).and_then(|x| x.parse::<f64>().ok());
        // Sales attributes (color/size/...) + per-SKU image, shown in
        // the expandable SKU rows of the official-style product list.
        let mut attr_vals: Vec<Value> = Vec::new();
        let mut sku_img = String::new();
        if let Some(attrs) = sk.get("sales_attributes").and_then(|v| v.as_array()) {
            for at in attrs {
                attr_vals.push(json!({
                    "attrName": at.get("name").and_then(|v| v.as_str()).unwrap_or_default(),
                    "attrVal": at.get("value_name").and_then(|v| v.as_str()).unwrap_or_default(),
                }));
                if sku_img.is_empty() {
                    if let Some(si) = at.get("sku_img") {
                        sku_img = img_url(si);
                    }
                }
            }
        }
        if sku_img.is_empty() {
            if let Some(si) = sk.get("image").or_else(|| sk.get("sku_image")) {
                sku_img = img_url(si);
            }
        }
        sqlx::query(
            "INSERT INTO product_skus (product_id, sku_code, tiktok_sku_id, attr_vals, image_url, currency, price_sale, stock)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        )
        .bind(id)
        .bind(sk.get("seller_sku").and_then(|v| v.as_str()).unwrap_or_default())
        .bind(sk.get("id").and_then(|v| v.as_str()).unwrap_or_default())
        .bind(json!(attr_vals))
        .bind(&sku_img)
        .bind(&currency)
        .bind(price)
        .bind(q)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(1)
}

pub(crate) async fn upsert_order(state: &AppState, tenant_id: Uuid, shop_id: Uuid,
    o: &Value, fetched_at: chrono::DateTime<chrono::Utc>) -> Result<i64> {
    let oid = o.get("id").and_then(Value::as_str).unwrap_or_default();
    validate_snapshot(o, oid)?;
    let Some(mut tx) = snapshot_transaction(state, shop_id, "orders", oid, ts(o,"update_time"), fetched_at).await? else { return Ok(0) };
    let payment = o.get("payment").cloned().unwrap_or(json!({}));
    let total = payment.get("total_amount").and_then(|v| v.as_str()).and_then(|x| x.parse::<f64>().ok());
    let currency = payment.get("currency").and_then(|v| v.as_str()).unwrap_or("USD").to_string();
    let buyer = ["buyer_nickname", "buyer_username", "user_name", "buyer_name"]
        .iter()
        .filter_map(|k| o.get(*k).and_then(|v| v.as_str()))
        .find(|v| !v.is_empty())
        .map(|v| v.to_string())
        .unwrap_or_else(|| {
            o.get("recipient_address")
                .and_then(|v| v.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string()
        });
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO orders (tenant_id, shop_id, tiktok_order_id, status, fulfillment_type, currency,
                             total_amount, payment_amount, buyer_uid, buyer_name,
                             platform_create_time, platform_update_time, raw_payload, synced_at, platform_fetched_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,$10,$11,$12, now(),$13)
         ON CONFLICT (shop_id, tiktok_order_id) DO UPDATE SET
           status = EXCLUDED.status, total_amount = EXCLUDED.total_amount,
           payment_amount = EXCLUDED.payment_amount, currency = EXCLUDED.currency,
           fulfillment_type = EXCLUDED.fulfillment_type, buyer_uid = EXCLUDED.buyer_uid, buyer_name = EXCLUDED.buyer_name,
           platform_fetched_at = EXCLUDED.platform_fetched_at,
           platform_update_time = COALESCE(EXCLUDED.platform_update_time, orders.platform_update_time),
           raw_payload = EXCLUDED.raw_payload, synced_at = now()
         RETURNING id",
    )
    .bind(tenant_id)
    .bind(shop_id)
    .bind(&oid)
    .bind(o.get("status").and_then(|v| v.as_str()).unwrap_or_default())
    .bind(o.get("fulfillment_type").and_then(|v| v.as_str()).unwrap_or_default())
    .bind(&currency)
    .bind(total)
    .bind(o.get("user_id").and_then(|v| v.as_str()).unwrap_or_default())
    .bind(&buyer)
    .bind(ts(o, "create_time"))
    .bind(ts(o, "update_time"))
    .bind(o)
    .bind(fetched_at)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM order_items WHERE order_id = $1").bind(id).execute(&mut *tx).await?;
    if let Some(lines) = o.get("line_items").and_then(|v| v.as_array()) {
        for li in lines {
            sqlx::query(
                "INSERT INTO order_items (order_id, tiktok_product_id, tiktok_sku_id, seller_sku, product_name, image_url, quantity, price, currency)
                 VALUES ($1,$2,$3,$4,$5,$6,1,$7,$8)",
            )
            .bind(id)
            .bind(li.get("product_id").and_then(|v| v.as_str()).unwrap_or_default())
            .bind(li.get("sku_id").and_then(|v| v.as_str()).unwrap_or_default())
            .bind(li.get("seller_sku").and_then(|v| v.as_str()).unwrap_or_default())
            .bind(li.get("product_name").and_then(|v| v.as_str()).unwrap_or_default())
            .bind({
                // sku_image may be a nested image object, or the
                // image may live under product_image instead.
                let mut u = li.get("sku_image").map(img_from).unwrap_or_default();
                if u.is_empty() {
                    u = li.get("product_image").map(img_from).unwrap_or_default();
                }
                u
            })
            .bind(li.get("sale_price").and_then(|v| v.as_str()).and_then(|x| x.parse::<f64>().ok()))
            .bind(&currency)
            .execute(&mut *tx)
            .await?;
        }
    }
    tx.commit().await?;
    Ok(1)
}

pub async fn run_job(state: &AppState, job_id: Uuid, shop_id: Uuid, kind: &str) -> Result<()> {
    let claimed = sqlx::query("UPDATE sync_jobs SET status = 'running', started_at = now() WHERE id = $1 AND status='pending' AND target_id IS NULL")
        .bind(job_id)
        .execute(&state.pool)
        .await?.rows_affected();
    if claimed == 0 { return Ok(()); }
    let trigger: String = sqlx::query_scalar("SELECT trigger_source FROM sync_jobs WHERE id = $1")
        .bind(job_id)
        .fetch_one(&state.pool)
        .await
        .unwrap_or_else(|_| "manual".to_string());
    let result = tokio::time::timeout(std::time::Duration::from_secs(900), async { match kind {
        "products" => sync_products(state, job_id, shop_id, &trigger).await,
        "orders" => sync_orders(state, job_id, shop_id, &trigger).await,
        other => Err(anyhow!("unknown job kind {other}")),
    }}).await.unwrap_or_else(|_| Err(anyhow!("shop sync timed out; incremental cursor retained")));
    match result {
        Ok((fetched, upserted)) => {
            let mut tx = state.pool.begin().await?;
            sqlx::query("UPDATE sync_jobs SET status = 'succeeded', fetched_count = $1, upserted_count = $2, finished_at = now() WHERE id = $3")
                .bind(fetched)
                .bind(upserted)
                .bind(job_id)
                .execute(&mut *tx)
                .await?;
            sqlx::query("UPDATE webhook_events SET processed=true,processing_error=NULL WHERE sync_job_id=$1")
                .bind(job_id).execute(&mut *tx).await?;
            let col = match kind {
                "products" => "last_product_sync_at",
                "orders" => "last_order_sync_at",
                _ => "",
            };
            if !col.is_empty() {
                sqlx::query(&format!("UPDATE shops SET {col} = (SELECT started_at FROM sync_jobs WHERE id=$2), updated_at = now() WHERE id = $1"))
                    .bind(shop_id)
                    .bind(job_id)
                    .execute(&mut *tx)
                    .await?;
            }
            tx.commit().await?;
            Ok(())
        }
        Err(e) => {
            sqlx::query("UPDATE sync_jobs SET status = 'failed', error = $1, finished_at = now() WHERE id = $2")
                .bind(e.to_string())
                .bind(job_id)
                .execute(&state.pool)
                .await?;
            Err(e)
        }
    }
}

/// Background loops: pending sync jobs every 15s; token refresh scan every hour;
/// scheduled incremental sync enqueue every minute.
pub fn spawn(state: AppState) {
    crate::shop_events::spawn(state.clone());
    let business=state.clone();
    tokio::spawn(async move{
        let mut tick=tokio::time::interval(std::time::Duration::from_secs(60));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {tick.tick().await;if crate::routes::business_content::poll_pending(&business).await.is_err(){tracing::warn!("Business publishing status check failed");}}
    });
    let s1 = state.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(15));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tick.tick().await;
            let _ = sqlx::query("UPDATE sync_jobs SET status='failed',error='同步进程中断，等待定时补偿',finished_at=now()
                WHERE target_id IS NULL AND status='running' AND started_at<now()-interval '20 minutes'")
                .execute(&s1.pool).await;
            let job: Option<(Uuid, Option<Uuid>, String)> = sqlx::query_as(
                "SELECT id, shop_id, kind FROM sync_jobs WHERE status = 'pending' AND target_id IS NULL ORDER BY created_at LIMIT 1",
            )
            .fetch_optional(&s1.pool)
            .await
            .ok()
            .flatten();
            if let Some((job_id, Some(shop_id), kind)) = job {
                if let Err(e) = run_job(&s1, job_id, shop_id, &kind).await {
                    tracing::warn!("sync job {job_id} failed: {e}");
                }
            }
        }
    });

    // OAuth completion retry: callbacks that failed mid-flow (tokens may
    // already be stored) are re-driven server-side, so an authorization
    // completes without the user re-clicking through the browser flow.
    let s4 = state.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(60));
        loop {
            tick.tick().await;
            let pending: Vec<Uuid> = sqlx::query_scalar(
                "SELECT id FROM oauth_callbacks
                 WHERE status = 'failed' AND attempts < 5
                   AND created_at > now() - interval '24 hours'
                 ORDER BY updated_at LIMIT 5",
            )
            .fetch_all(&s4.pool)
            .await
            .unwrap_or_default();
            for cb_id in pending {
                match shops::process_oauth_callback(&s4, cb_id).await {
                    Ok(()) => tracing::info!("oauth callback {cb_id} completed on retry"),
                    Err(e) => tracing::warn!("oauth callback {cb_id} retry failed: {e}"),
                }
            }
        }
    });

    // Content post status poller: posts sit in PROCESSING on the platform
    // side; poll them to a terminal state so the UI reflects reality.
    let s5 = state.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(60));
        loop {
            tick.tick().await;
            let pending: Vec<(Uuid, Uuid)> = sqlx::query_as(
                "SELECT id, tenant_id FROM content_posts
                 WHERE status = 'processing' AND tiktok_video_id IS NOT NULL AND creator_id IS NOT NULL AND task_deleted_at IS NULL
                 ORDER BY updated_at LIMIT 10",
            )
            .fetch_all(&s5.pool)
            .await
            .unwrap_or_default();
            for (post_id, tenant_id) in pending {
                match crate::routes::content::sync_post_status(&s5, tenant_id, post_id).await {
                    Ok(st) => tracing::info!("content post {post_id} status -> {st}"),
                    Err(_) => {
                        tracing::warn!("content post {post_id} status poll failed");
                        let _=sqlx::query("UPDATE content_posts SET updated_at=now() WHERE id=$1 AND status='processing'")
                            .bind(post_id).execute(&s5.pool).await;
                    },
                }
            }
            let checks: Vec<(Uuid, Uuid)> = sqlx::query_as("SELECT id,tenant_id FROM content_posts WHERE task_deleted_at IS NULL AND status='pending_publish' AND precheck_status='checking' AND precheck_task_id IS NOT NULL ORDER BY updated_at LIMIT 10")
                .fetch_all(&s5.pool).await.unwrap_or_default();
            for (id,tenant) in checks {
                let _ = crate::routes::studio::process(&s5,tenant,id,"precheck",None).await;
            }
        }
    });

    crate::routes::remix::spawn(state.clone());

    // AI gateway async tasks (image/video): poll until terminal.
    let s6 = state.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(30));
        loop {
            tick.tick().await;
            let pending: Vec<(Uuid, Uuid, String, String)> = sqlx::query_as(
                "SELECT id, tenant_id, kind, gateway_task_id FROM ai_tasks
                 WHERE work_deleted_at IS NULL AND status IN ('queued','running','in_progress') AND gateway_task_id IS NOT NULL
                 ORDER BY updated_at LIMIT 20",
            )
            .fetch_all(&s6.pool)
            .await
            .unwrap_or_default();
            for (task_id, tenant_id, kind, gw_id) in pending {
                let settings = match crate::ai::load_settings(&s6, tenant_id).await {
                    Ok(v) => v,
                    Err(_) => continue,
                };
                match crate::ai::poll_task(&s6, &settings, &kind, &gw_id).await {
                    Ok((status, v)) => {
                        if crate::ai::is_terminal(&status) {
                            let url = crate::ai::extract_result_url(&v);
                            let err = if status == "failed" {
                                Some(crate::ai::gateway_message(&v, &settings.api_key)
                                    .unwrap_or_else(|| "网关任务失败，未提供具体原因".into()))
                            } else {
                                None
                            };
                            if let Some(reason)=err.as_deref() {
                                if crate::routes::remix::recover(&s6,task_id,Some(&gw_id),reason).await.unwrap_or(false) {continue}
                            }
                            let _ = sqlx::query(
                                "UPDATE ai_tasks SET status = $2, result_url = $3, result_json = $4, error = $5, updated_at = now() WHERE id = $1 AND gateway_task_id=$6 AND status IN ('queued','running','in_progress')",
                            )
                            .bind(task_id)
                            .bind(&status)
                            .bind(url)
                            .bind(v)
                            .bind(err)
                            .bind(&gw_id)
                            .execute(&s6.pool)
                            .await;
                        } else {
                            let _ = sqlx::query("UPDATE ai_tasks SET status = $2, updated_at = now() WHERE id = $1 AND gateway_task_id=$3 AND status IN ('queued','running','in_progress')")
                                .bind(task_id)
                                .bind(&status)
                                .bind(&gw_id)
                                .execute(&s6.pool)
                                .await;
                        }
                    }
                    Err(e) => tracing::warn!("ai task {task_id} poll failed: {e}"),
                }
            }
        }
    });

    // Scheduler: enqueue incremental sync jobs for authorized shops whose last
    // successful sync is older than the configured interval. Webhooks cover
    // real-time changes; this loop is the safety net that backfills anything
    // missed. A shop is skipped while a job of the same kind is pending/running.
    let s3 = state.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(60));
        loop {
            tick.tick().await;
            for (kind, col, interval_min) in [
                ("orders", "last_order_sync_at", s3.config.sync_orders_interval_min),
                ("products", "last_product_sync_at", s3.config.sync_products_interval_min),
            ] {
                let sql = format!(
                    "SELECT s.id, s.tenant_id FROM eligible_app_shops s
                     WHERE s.status = 'authorized'
                       AND (s.{col} IS NULL OR s.{col} < now() - make_interval(mins => $1))
                       AND NOT EXISTS (SELECT 1 FROM sync_jobs j WHERE j.shop_id = s.id AND j.kind = $2 AND j.target_id IS NULL AND j.status IN ('pending','running'))"
                );
                let due: Vec<(Uuid, Uuid)> = sqlx::query_as(&sql)
                    .bind(interval_min as i32)
                    .bind(kind)
                    .fetch_all(&s3.pool)
                    .await
                    .unwrap_or_default();
                for (shop_id, tenant_id) in due {
                    let _ = sqlx::query(
                        "INSERT INTO sync_jobs (tenant_id, shop_id, kind, trigger_source) VALUES ($1,$2,$3,'scheduled')",
                    )
                    .bind(tenant_id)
                    .bind(shop_id)
                    .bind(kind)
                    .execute(&s3.pool)
                    .await;
                    tracing::info!("scheduler enqueued {kind} sync for shop {shop_id}");
                }
            }
        }
    });

    let s2 = state.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(3600));
        loop {
            tick.tick().await;
            // refresh tokens expiring within 24h
            // NOTE: 'token_expired' shops must stay in this selection — a shop
            // flips to that status after ONE failed refresh, and excluding it
            // here used to wedge it forever (never retried, access token rots,
            // every API call then fails with 105002). A shop only leaves the
            // rotation when its refresh token itself has expired; that case
            // genuinely needs re-authorization.
            let rows: Vec<(Uuid, Uuid)> = sqlx::query_as(
                "SELECT s.id, s.tenant_id FROM eligible_app_shops s JOIN shop_tokens t ON t.shop_id = s.id
                 WHERE t.access_token_expires_at < now() + interval '24 hours'
                   AND t.refresh_token_expires_at > now()
                   AND s.status IN ('authorized', 'token_expired')",
            )
            .fetch_all(&s2.pool)
            .await
            .unwrap_or_default();
            // creator tokens expiring within 24h
            let crows: Vec<(Uuid, Uuid)> = sqlx::query_as(
                "SELECT c.id, c.tenant_id FROM eligible_app_creators c JOIN creator_tokens t ON t.creator_id = c.id
                 WHERE t.access_token_expires_at < now() + interval '24 hours'
                   AND t.refresh_token_expires_at > now()
                   AND c.status IN ('authorized', 'token_expired')",
            )
            .fetch_all(&s2.pool)
            .await
            .unwrap_or_default();
            for (creator_id, tenant_id) in crows {
                match refresh_creator(&s2, tenant_id, creator_id).await {
                    Ok(()) => tracing::info!("refreshed token for creator {creator_id}"),
                    Err(e) => {
                        tracing::warn!("token refresh failed for creator {creator_id}: {e}");
                        let _ = sqlx::query("UPDATE creators SET status = 'token_expired' WHERE id = $1")
                            .bind(creator_id)
                            .execute(&s2.pool)
                            .await;
                    }
                }
            }
            for (shop_id, tenant_id) in rows {
                match refresh_shop(&s2, tenant_id, shop_id).await {
                    Ok(()) => tracing::info!("refreshed token for shop {shop_id}"),
                    Err(e) => {
                        tracing::warn!("token refresh failed for shop {shop_id}: {e}");
                        let _ = sqlx::query("UPDATE shops SET status = 'token_expired' WHERE id = $1")
                            .bind(shop_id)
                            .execute(&s2.pool)
                            .await;
                    }
                }
            }
        }
    });
}
