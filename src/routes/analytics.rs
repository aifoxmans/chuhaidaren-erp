use crate::{
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    routes::{creators::creator_token, shops::{load_app, shop_token}},
    tiktok::{self, TikTokApp},
    AppState,
};
use axum::{extract::{Query, State}, Json};
use serde::Deserialize;
use serde_json::Value;
use uuid::Uuid;

pub struct ShopCtx {
    pub app: TikTokApp,
    pub app_id: Uuid,
    pub token: String,
    pub cipher: String,
}

pub async fn load_shop_ctx(state: &AppState, tenant_id: Uuid, shop_id: Uuid) -> ApiResult<ShopCtx> {
    let app_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT platform_app_id FROM shops WHERE id = $1 AND tenant_id = $2",
    )
    .bind(shop_id)
    .bind(tenant_id)
    .fetch_optional(&state.pool)
    .await?;
    let app_id = app_id.ok_or_else(|| ApiError::not_found("shop not found"))?;
    let app = load_app(state, app_id).await?;
    let (token, cipher) = shop_token(state, shop_id).await?;
    Ok(ShopCtx { app, app_id, token, cipher })
}

pub fn shop_log(state: &AppState, tenant_id: Uuid, shop_id: Uuid, app_id: Uuid) -> tiktok::ApiLogCtx {
    tiktok::ApiLogCtx {
        pool: state.pool.clone(),
        tenant_id: Some(tenant_id),
        shop_id: Some(shop_id),
        platform_app_id: Some(app_id),
        trigger: "manual",
    }
}

fn cipher_q(ctx: &ShopCtx) -> Vec<(String, String)> {
    vec![("shop_cipher".to_string(), ctx.cipher.clone())]
}

#[derive(Deserialize)]
pub struct RangeQuery {
    pub shop_id: Uuid,
    pub start_date: String,
    pub end_date: String,
}

/// Latest date (UTC, YYYY-MM-DD) the analytics APIs can serve: `lag_days`
/// before today. ISO dates compare lexicographically = chronologically.
fn latest_available(lag_days: i64) -> String {
    (chrono::Utc::now().date_naive() - chrono::Duration::days(lag_days)).to_string()
}

async fn shop_analytics(
    state: &AppState,
    user: &AuthUser,
    q: &RangeQuery,
    path: &str,
) -> ApiResult<Json<Value>> {
    let ctx = load_shop_ctx(state, user.tenant_id, q.shop_id).await?;
    let log = shop_log(state, user.tenant_id, q.shop_id, ctx.app_id);
    // Performance analytics are daily-aggregated: end_date must be before
    // today. Clamp instead of surfacing a platform Invalid Parameter error
    // for the common "range ends today" default.
    let latest = latest_available(1);
    let end = if q.end_date > latest { latest.clone() } else { q.end_date.clone() };
    let start = if q.start_date > end { end.clone() } else { q.start_date.clone() };
    let mut query = cipher_q(&ctx);
    query.push(("start_date".into(), start));
    query.push(("end_date".into(), end));
    let v = tiktok::api_call(&state.http, &ctx.app, &ctx.token, "GET", path, &query, None, Some(&log))
        .await
        .map_err(|e| ApiError::bad(e.to_string()))?;
    Ok(ok(v))
}

pub async fn shop_performance(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<RangeQuery>,
) -> ApiResult<Json<Value>> {
    shop_analytics(&state, &user, &q, "/analytics/202609/shop/performance").await
}

pub async fn shop_products_performance(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<RangeQuery>,
) -> ApiResult<Json<Value>> {
    shop_analytics(&state, &user, &q, "/analytics/202605/shop_products/performance").await
}

pub async fn shop_videos_performance(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<RangeQuery>,
) -> ApiResult<Json<Value>> {
    shop_analytics(&state, &user, &q, "/analytics/202605/shop_videos/performance").await
}

#[derive(Deserialize)]
pub struct BestsellingQuery {
    pub shop_id: Uuid,
    pub kind: String,
    pub date: String,
    pub time_slot: Option<String>,
    pub currency: Option<String>,
    pub author_type: Option<String>,
}

pub async fn bestselling(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<BestsellingQuery>,
) -> ApiResult<Json<Value>> {
    let kind = match q.kind.as_str() {
        "products" | "creators" | "videos" | "lives" => q.kind.as_str(),
        _ => return Err(ApiError::bad("kind must be products|creators|videos|lives")),
    };
    let ctx = load_shop_ctx(&state, user.tenant_id, q.shop_id).await?;
    let log = shop_log(&state, user.tenant_id, q.shop_id, ctx.app_id);
    // The platform requires shop_cipher on ALL bestselling kinds (verified
    // live 2026-11-25: products/videos return 106013 without it).
    let mut query = cipher_q(&ctx);
    // Bestselling data lags ~2 days: the platform rejects later dates with
    // 28001022 ("date must be on or before <today-2>"). Clamp to the latest
    // available date so default "today" queries return data, not an error.
    let latest = latest_available(2);
    let date = if q.date > latest { latest } else { q.date.clone() };
    query.push(("date".to_string(), date));
    query.push((
        "time_slot".to_string(),
        q.time_slot.clone().unwrap_or_else(|| "7D".to_string()),
    ));
    if let Some(c) = &q.currency {
        query.push(("currency".into(), c.clone()));
    }
    if kind == "creators" {
        query.push(("author_type".into(), q.author_type.clone().unwrap_or_else(|| "ALL".to_string())));
    }
    let path = format!("/analytics/202511/{kind}/bestselling");
    let mut v = tiktok::api_call(&state.http, &ctx.app, &ctx.token, "GET", &path, &query, None, Some(&log))
        .await
        .map_err(|e| ApiError::bad(e.to_string()))?;
    enrich_creator_avatars(&state, &ctx, &log, &mut v, kind).await;
    Ok(ok(v))
}

/// Bestselling creators/lives/videos items carry NO image field at all
/// (verified live 2026-12-04 from production responses: creators have only
/// open_id/nick_name/user_name/stats; lives only open_id/creator names;
/// videos only nick_name + product_infos[{product_id, product_name}] — no
/// cover, no creator id). Second query per Elon's hypothesis: Affiliate
/// Seller marketplace creator search (POST
/// /affiliate_seller/202608/marketplace_creators/search, keyword = the
/// item's name; response creators[] carries creator_open_id, username,
/// nickname and avatar {url}) — shapes from TikTok's official OpenAPI spec.
/// Items are matched by open_id when they carry one, else by exact
/// username/nickname, and gain an `avatar_url` (for videos this is the
/// creator's avatar — the API exposes no video cover anywhere). NOTE:
/// api_call returns the envelope's `data` directly, so both the bestselling
/// payload and the search payload are read WITHOUT a further "data" level
/// (the first version of this function looked under v["data"] and silently
/// never matched anything). Best-effort throughout: a failed lookup leaves
/// the item untouched, and every call lands in platform_api_logs so a wrong
/// path/scope surfaces there verbatim.
async fn enrich_creator_avatars(
    state: &AppState,
    ctx: &ShopCtx,
    log: &tiktok::ApiLogCtx,
    v: &mut Value,
    kind: &str,
) {
    let name_key = match kind {
        "creators" => "user_name",
        "lives" => "creator_name",
        "videos" => "nick_name",
        _ => return,
    };
    let Some(items) = v.get_mut(kind).and_then(|a| a.as_array_mut()) else {
        return;
    };
    // Unique names to look up (cap the extra calls per request).
    let mut lookups: Vec<String> = Vec::new();
    for it in items.iter() {
        if let Some(u) = it.get(name_key).and_then(|s| s.as_str()) {
            if !u.is_empty() && !lookups.iter().any(|x| x == u) {
                lookups.push(u.to_string());
            }
        }
        if lookups.len() >= 20 {
            break;
        }
    }
    // name -> candidates (creator_open_id, username, nickname, avatar url)
    let mut candidates: std::collections::HashMap<String, Vec<(String, String, String, String)>> =
        std::collections::HashMap::new();
    // Avatar lookups are optional. Twenty serial calls must not hold the
    // entire ranking request until a reverse proxy times out.
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(3);
    for name in &lookups {
        let mut query = cipher_q(ctx);
        query.push(("page_size".into(), "12".into()));
        let body = serde_json::json!({ "keyword": name });
        let Ok(resp) = tokio::time::timeout_at(deadline, tiktok::api_call(
            &state.http,
            &ctx.app,
            &ctx.token,
            "POST",
            "/affiliate_seller/202608/marketplace_creators/search",
            &query,
            Some(body),
            Some(log),
        ))
        .await else { break; };
        let mut list: Vec<(String, String, String, String)> = Vec::new();
        if let Ok(r) = resp {
            if let Some(creators) = r.get("creators").and_then(|c| c.as_array()) {
                for c in creators {
                    let uname = c.get("username").and_then(|s| s.as_str()).unwrap_or("");
                    let nname = c.get("nickname").and_then(|s| s.as_str()).unwrap_or("");
                    if !uname.eq_ignore_ascii_case(name) && !nname.eq_ignore_ascii_case(name) {
                        continue;
                    }
                    let oid = c.get("creator_open_id").and_then(|s| s.as_str()).unwrap_or("").to_string();
                    if let Some(url) = c
                        .get("avatar")
                        .and_then(|a| a.get("url"))
                        .and_then(|s| s.as_str())
                    {
                        if url.starts_with("http") {
                            list.push((oid, uname.to_string(), nname.to_string(), url.to_string()));
                        }
                    }
                }
            }
        }
        candidates.insert(name.clone(), list);
    }
    for it in items.iter_mut() {
        let Some(u) = it.get(name_key).and_then(|s| s.as_str()) else {
            continue;
        };
        let Some(list) = candidates.get(u) else { continue };
        if list.is_empty() {
            continue;
        }
        // Join on open_id when the item carries one; otherwise the exact
        // username/nickname candidate is the creator.
        let open_id = it.get("open_id").and_then(|s| s.as_str()).unwrap_or("");
        let matched = if !open_id.is_empty() {
            list.iter().find(|(oid, _, _, _)| oid == open_id)
        } else if list.len() == 1 { list.first() } else { None };
        let url = matched.map(|(_, _, _, url)| url.clone());
        if let Some(url) = url {
            if let Some(obj) = it.as_object_mut() {
                obj.insert("avatar_url".into(), Value::String(url));
            }
        }
    }
}

#[derive(Deserialize)]
pub struct LiveRoomQuery {
    pub creator_id: Uuid,
    pub live_id: String,
}

/// Live room core stats for a creator-authorized account
/// (GET /analytics/202502/live_rooms/{id}/core_stats).
pub async fn live_room_stats(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<LiveRoomQuery>,
) -> ApiResult<Json<Value>> {
    let app_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT platform_app_id FROM creators WHERE id = $1 AND tenant_id = $2",
    )
    .bind(q.creator_id)
    .bind(user.tenant_id)
    .fetch_optional(&state.pool)
    .await?;
    let app_id = app_id.ok_or_else(|| ApiError::not_found("creator not found"))?;
    let app = load_app(&state, app_id).await?;
    let token = creator_token(&state, q.creator_id).await?;
    let log = tiktok::ApiLogCtx {
        pool: state.pool.clone(),
        tenant_id: Some(user.tenant_id),
        shop_id: None,
        platform_app_id: Some(app_id),
        trigger: "manual",
    };
    let path = format!("/analytics/202502/live_rooms/{}/core_stats", q.live_id);
    let v = tiktok::api_call(&state.http, &app, &token, "GET", &path, &[], None, Some(&log))
        .await
        .map_err(|e| ApiError::bad(e.to_string()))?;
    Ok(ok(v))
}
