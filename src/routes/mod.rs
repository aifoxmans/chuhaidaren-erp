pub mod admin;
pub mod business;
pub mod business_proxy;
pub mod business_content;
pub mod menu;
pub mod media;
pub mod catalog;
pub mod analytics;
pub mod content;
pub mod studio;
pub mod video_models;
pub mod finance;
pub mod ops;
pub mod support;
pub mod ai_settings;
pub mod optimize;
pub mod opportunities;
pub mod assets;
pub mod creators;
pub mod shops;
pub mod webhooks;

use crate::{
    auth::{self, AuthUser},
    error::{ok, ApiError, ApiResult},
    AppState,
};
use axum::{extract::State, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

// ---------- auth / tenant registration ----------

#[derive(Deserialize)]
pub struct RegisterReq {
    pub tenant_name: String,
    pub email: String,
    pub password: String,
}

pub async fn register(State(state): State<AppState>, Json(req): Json<RegisterReq>) -> ApiResult<Json<Value>> {
    if req.tenant_name.trim().is_empty() || req.email.trim().is_empty() || req.password.len() < 6 {
        return Err(ApiError::bad("tenant_name/email required, password >= 6 chars"));
    }
    let slug = slugify(&req.tenant_name);
    let mut tx = state.pool.begin().await?;
    let tenant_id: Uuid = sqlx::query_scalar("INSERT INTO tenants (name, slug) VALUES ($1,$2) RETURNING id")
        .bind(&req.tenant_name)
        .bind(&slug)
        .fetch_one(&mut *tx)
        .await
        .map_err(|_| ApiError::bad("tenant slug already exists"))?;
    let hash = auth::hash_password(&req.password)?;
    let user_id: Uuid = sqlx::query_scalar(
        "INSERT INTO users (tenant_id, email, password_hash, role) VALUES ($1,$2,$3,'admin') RETURNING id",
    )
    .bind(tenant_id)
    .bind(&req.email)
    .bind(&hash)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    let token = auth::make_jwt(&state, user_id, tenant_id, &req.email, "admin", false)?;
    Ok(ok(json!({
        "token": token,
        "user": {"id": user_id, "email": req.email, "role": "admin", "tenant_id": tenant_id, "is_platform_admin": false},
        "tenant": {"id": tenant_id, "name": req.tenant_name, "slug": slug}
    })))
}

#[derive(Deserialize)]
pub struct LoginReq {
    pub email: String,
    pub password: String,
}

pub async fn login(State(state): State<AppState>, Json(req): Json<LoginReq>) -> ApiResult<Json<Value>> {
    let row: Option<(Uuid, Uuid, String, String, String, String, bool)> = sqlx::query_as(
        "SELECT u.id, u.tenant_id, u.password_hash, u.role, t.name, t.slug, u.is_platform_admin FROM users u JOIN tenants t ON t.id = u.tenant_id WHERE u.email = $1 ORDER BY u.created_at LIMIT 1",
    )
    .bind(&req.email)
    .fetch_optional(&state.pool)
    .await?;
    let (user_id, tenant_id, hash, role, tname, slug, is_platform_admin) =
        row.ok_or_else(|| ApiError::unauthorized("email or password incorrect"))?;
    if !auth::verify_password(&req.password, &hash) {
        return Err(ApiError::unauthorized("email or password incorrect"));
    }
    let token = auth::make_jwt(&state, user_id, tenant_id, &req.email, &role, is_platform_admin)?;
    Ok(ok(json!({
        "token": token,
        "user": {"id": user_id, "email": req.email, "role": role, "tenant_id": tenant_id, "is_platform_admin": is_platform_admin},
        "tenant": {"id": tenant_id, "name": tname, "slug": slug}
    })))
}

fn slugify(name: &str) -> String {
    let base: String = name
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect::<String>()
        .split('-')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    if base.is_empty() {
        format!("tenant-{}", &Uuid::new_v4().simple().to_string()[..8])
    } else {
        base
    }
}

// ---------- tenant ----------

pub async fn tenant_me(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    let t: (Uuid, String, String, Option<String>, chrono::DateTime<chrono::Utc>) = sqlx::query_as(
        "SELECT id, name, slug, plugin_api_key_prefix, created_at FROM tenants WHERE id = $1",
    )
    .bind(user.tenant_id)
    .fetch_one(&state.pool)
    .await?;
    let users: Vec<(Uuid, String, String, chrono::DateTime<chrono::Utc>)> =
        sqlx::query_as("SELECT id, email, role, created_at FROM users WHERE tenant_id = $1 ORDER BY created_at")
            .bind(user.tenant_id)
            .fetch_all(&state.pool)
            .await?;
    Ok(ok(json!({
        "tenant": {"id": t.0, "name": t.1, "slug": t.2, "plugin_api_key_prefix": t.3, "created_at": t.4},
        "users": users.iter().map(|u| json!({"id": u.0, "email": u.1, "role": u.2, "created_at": u.3})).collect::<Vec<_>>()
    })))
}

pub async fn rotate_plugin_key(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    user.require_platform_admin()?;
    let key = auth::new_plugin_api_key();
    let hash = auth::sha256_hex(&key);
    let prefix = key[..12].to_string();
    sqlx::query("UPDATE tenants SET plugin_api_key_hash = $1, plugin_api_key_prefix = $2, updated_at = now() WHERE id = $3")
        .bind(&hash)
        .bind(&prefix)
        .bind(user.tenant_id)
        .execute(&state.pool)
        .await?;
    Ok(ok(json!({"plugin_api_key": key, "plugin_api_key_prefix": prefix})))
}

// ---------- platforms ----------

pub async fn list_platforms(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    user.require_platform_admin()?;
    let rows: Vec<(Uuid, String, String, bool, chrono::DateTime<chrono::Utc>)> =
        sqlx::query_as("SELECT id, code, name, enabled, created_at FROM platforms ORDER BY created_at")
            .fetch_all(&state.pool)
            .await?;
    Ok(ok(rows
        .iter()
        .map(|r| json!({"id": r.0, "code": r.1, "name": r.2, "enabled": r.3, "created_at": r.4}))
        .collect::<Vec<_>>()))
}

#[derive(Deserialize)]
pub struct PlatformReq {
    pub code: String,
    pub name: String,
}

pub async fn create_platform(State(state): State<AppState>, user: AuthUser, Json(req): Json<PlatformReq>) -> ApiResult<Json<Value>> {
    user.require_platform_admin()?;
    let id: Uuid = sqlx::query_scalar("INSERT INTO platforms (code, name) VALUES ($1,$2) RETURNING id")
        .bind(&req.code)
        .bind(&req.name)
        .fetch_one(&state.pool)
        .await
        .map_err(|_| ApiError::bad("platform code already exists"))?;
    Ok(ok(json!({"id": id, "code": req.code, "name": req.name, "enabled": true})))
}

pub async fn list_platform_apps(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    user.require_platform_admin()?;
    let rows: Vec<(Uuid, Uuid, String, String, String, String, String, String, String)> = sqlx::query_as(
        "SELECT id, platform_id, region, app_key, service_id, api_base_url, auth_base_url, redirect_url, status FROM platform_apps ORDER BY created_at",
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(ok(rows
        .iter()
        .map(|r| json!({
            "id": r.0, "platform_id": r.1, "region": r.2, "app_key": r.3, "service_id": r.4,
            "api_base_url": r.5, "auth_base_url": r.6, "redirect_url": r.7, "status": r.8
        }))
        .collect::<Vec<_>>()))
}

#[derive(Deserialize)]
pub struct PlatformAppReq {
    pub platform_code: String,
    pub region: String,
    pub app_key: String,
    pub app_secret: String,
    pub service_id: String,
    pub api_base_url: String,
    pub auth_base_url: String,
    pub redirect_url: String,
}

pub async fn create_platform_app(State(state): State<AppState>, user: AuthUser, Json(req): Json<PlatformAppReq>) -> ApiResult<Json<Value>> {
    user.require_platform_admin()?;
    let platform_id: Option<Uuid> = sqlx::query_scalar("SELECT id FROM platforms WHERE code = $1")
        .bind(&req.platform_code)
        .fetch_optional(&state.pool)
        .await?;
    let platform_id = platform_id.ok_or_else(|| ApiError::bad("unknown platform_code"))?;
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO platform_apps (platform_id, region, app_key, app_secret, service_id, api_base_url, auth_base_url, redirect_url)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
    )
    .bind(platform_id)
    .bind(&req.region)
    .bind(&req.app_key)
    .bind(&req.app_secret)
    .bind(&req.service_id)
    .bind(&req.api_base_url)
    .bind(&req.auth_base_url)
    .bind(&req.redirect_url)
    .fetch_one(&state.pool)
    .await?;
    Ok(ok(json!({"id": id})))
}

// ---------- sync jobs ----------

pub async fn list_sync_jobs(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    user.require_platform_admin()?;
    let rows: Vec<(Uuid, Option<Uuid>, String, String, String, i64, i64, Option<String>, chrono::DateTime<chrono::Utc>)> =
        sqlx::query_as(
            "SELECT id, shop_id, kind, trigger_source, status, fetched_count, upserted_count, error, created_at FROM sync_jobs WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 50",
        )
        .bind(user.tenant_id)
        .fetch_all(&state.pool)
        .await?;
    Ok(ok(json!({"items": rows.iter().map(|r| json!({
        "id": r.0, "shop_id": r.1, "kind": r.2, "trigger": r.3, "status": r.4,
        "fetched_count": r.5, "upserted_count": r.6, "error": r.7, "created_at": r.8
    })).collect::<Vec<_>>()})))
}

// ---------- audit: platform API logs & webhook events (tenant-scoped) ----------

pub async fn list_api_logs(
    State(state): State<AppState>,
    user: AuthUser,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> ApiResult<Json<Value>> {
    user.require_platform_admin()?;
    let success: Option<bool> = q.get("success").and_then(|v| match v.as_str() {
        "true" => Some(true),
        "false" => Some(false),
        _ => None,
    });
    let search = format!("%{}%", q.get("q").cloned().unwrap_or_default());
    let rows: Vec<admin::ApiLogRow> = sqlx::query_as(
        "SELECT l.id, NULL::text, l.shop_id, l.direction, l.endpoint, l.method, l.trigger_source,
                l.platform_code, l.http_status, l.success, l.error, l.duration_ms, l.created_at
         FROM platform_api_logs l
         WHERE l.tenant_id = $1 AND ($2::boolean IS NULL OR l.success = $2) AND l.endpoint ILIKE $3
         ORDER BY l.created_at DESC LIMIT 200",
    )
    .bind(user.tenant_id)
    .bind(success)
    .bind(&search)
    .fetch_all(&state.pool)
    .await?;
    Ok(ok(json!({"items": rows.iter().map(|r| admin::api_log_json(r, false)).collect::<Vec<_>>()})))
}

pub async fn list_webhook_events(
    State(state): State<AppState>,
    user: AuthUser,
) -> ApiResult<Json<Value>> {
    user.require_platform_admin()?;
    let rows: Vec<admin::WebhookRow> = sqlx::query_as(
        "SELECT w.id, NULL::text, w.event_type, w.shop_id_external, w.signature_valid, w.processed, w.payload, w.created_at
         FROM webhook_events w WHERE w.tenant_id = $1 ORDER BY w.created_at DESC LIMIT 200",
    )
    .bind(user.tenant_id)
    .fetch_all(&state.pool)
    .await?;
    Ok(ok(json!({"items": rows.iter().map(|r| admin::webhook_json(r, false)).collect::<Vec<_>>()})))
}

// ---------- image proxy ----------

#[derive(Deserialize)]
pub struct ImgProxyQuery {
    pub u: String,
}

/// TikTok's image CDN rejects hotlinking from other domains (ERP pages showed
/// broken thumbnails), so product/order images are fetched server-side with a
/// seller-center referer and streamed back. Host-allowlisted to TikTok CDNs.
/// NOTE: keep this allowlist in sync with the imgSrc CDN regex in
/// web/src/api.ts — a domain missing on either side re-creates the
/// ttcdn-us.com failure (proxy 400 / browser hotlink block).
pub async fn img_proxy(
    State(state): State<AppState>,
    axum::extract::Query(q): axum::extract::Query<ImgProxyQuery>,
) -> Result<axum::response::Response, ApiError> {
    use axum::response::IntoResponse;
    let url = reqwest::Url::parse(&q.u).map_err(|_| ApiError::bad("bad image url"))?;
    let host = url.host_str().unwrap_or_default().to_string();
    let allowed = ["ibyteimg.com", "byteimg.com", "tiktokcdn.com", "tiktokcdn-us.com", "ttcdn.com", "ttcdn-us.com", "snssdk.com", "muscdn.com", "ibytedtos.com"]
        .iter()
        .any(|d| host == *d || host.ends_with(&format!(".{d}")));
    if !allowed || (url.scheme() != "https" && url.scheme() != "http") {
        return Err(ApiError::bad("image host not allowed"));
    }
    // Some CDN edges reject the seller-center referer; retry once with the
    // main-site referer before giving up.
    let fetch = |referer: &'static str| {
        state
            .http
            .get(url.clone())
            .header("referer", referer)
            .header("user-agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
            .header("accept", "image/avif,image/webp,image/*,*/*;q=0.8")
            .send()
    };
    let resp = fetch("https://seller.tiktokshop.com/")
        .await
        .map_err(|e| ApiError::internal(format!("image fetch failed: {e}")))?;
    let resp = if resp.status().is_success() {
        resp
    } else {
        fetch("https://www.tiktok.com/")
            .await
            .map_err(|e| ApiError::internal(format!("image fetch failed: {e}")))?
    };
    if !resp.status().is_success() {
        return Err(ApiError::bad(format!("image upstream {}", resp.status())));
    }
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("image/jpeg")
        .to_string();
    let bytes = resp.bytes().await.map_err(|e| ApiError::internal(format!("image read failed: {e}")))?;
    Ok((
        [
            (axum::http::header::CONTENT_TYPE, content_type),
            (axum::http::header::CACHE_CONTROL, "public, max-age=86400".to_string()),
        ],
        bytes,
    )
        .into_response())
}
