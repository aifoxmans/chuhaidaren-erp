//! Platform super-admin views: cross-tenant shops/products/orders, audit
//! logs, webhook deliveries, sync jobs and scheduler state. Every handler
//! requires the JWT's platform-admin flag.

use crate::{
    auth::AuthUser,
    error::{ok, ApiResult},
    AppState,
};
use axum::{
    extract::{Query, State},
    Json,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use uuid::Uuid;

type Q = Query<HashMap<String, String>>;

fn limit(q: &HashMap<String, String>) -> i64 {
    q.get("limit")
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(100)
        .clamp(1, 500)
}

pub async fn overview(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    user.require_platform_admin()?;
    let count = |sql: &'static str| async {
        sqlx::query_scalar::<_, i64>(sql)
            .fetch_one(&state.pool)
            .await
            .unwrap_or(0)
    };
    Ok(ok(json!({
        "tenants": count("SELECT COUNT(*) FROM tenants").await,
        "shops": count("SELECT COUNT(*) FROM shops").await,
        "products": count("SELECT COUNT(*) FROM products").await,
        "orders": count("SELECT COUNT(*) FROM orders").await,
        "api_logs_24h": count("SELECT COUNT(*) FROM platform_api_logs WHERE created_at > now() - interval '24 hours'").await,
        "api_log_failures_24h": count("SELECT COUNT(*) FROM platform_api_logs WHERE created_at > now() - interval '24 hours' AND NOT success").await,
        "webhook_events_24h": count("SELECT COUNT(*) FROM webhook_events WHERE created_at > now() - interval '24 hours'").await,
        "pending_jobs": count("SELECT COUNT(*) FROM sync_jobs WHERE status IN ('pending','running')").await,
        "failed_jobs_24h": count("SELECT COUNT(*) FROM sync_jobs WHERE created_at > now() - interval '24 hours' AND status = 'failed'").await,
    })))
}

pub async fn tenants(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    user.require_platform_admin()?;
    let rows: Vec<(Uuid, String, String, String, chrono::DateTime<chrono::Utc>, i64, i64)> = sqlx::query_as(
        "SELECT t.id, t.name, t.slug, t.status, t.created_at,
                (SELECT COUNT(*) FROM users u WHERE u.tenant_id = t.id),
                (SELECT COUNT(*) FROM shops s WHERE s.tenant_id = t.id)
         FROM tenants t ORDER BY t.created_at",
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(ok(rows
        .iter()
        .map(|r| json!({"id": r.0, "name": r.1, "slug": r.2, "status": r.3, "created_at": r.4, "user_count": r.5, "shop_count": r.6}))
        .collect::<Vec<_>>()))
}

pub async fn shops(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    user.require_platform_admin()?;
    let rows: Vec<(
        Uuid, String, String, String, String, String, String,
        Option<chrono::DateTime<chrono::Utc>>, Option<chrono::DateTime<chrono::Utc>>, Option<chrono::DateTime<chrono::Utc>>, Uuid,
    )> = sqlx::query_as(
        "SELECT s.id, t.name, p.code, s.shop_id_external, s.shop_name, s.region, s.status,
                s.last_product_sync_at, s.last_order_sync_at, tk.access_token_expires_at,s.tenant_id
         FROM shops s
         JOIN tenants t ON t.id = s.tenant_id
         JOIN platforms p ON p.id = s.platform_id
         LEFT JOIN shop_tokens tk ON tk.shop_id = s.id
         ORDER BY s.created_at DESC",
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(ok(rows
        .iter()
        .map(|r| json!({
            "id": r.0, "tenant_name": r.1, "platform_code": r.2, "shop_id_external": r.3,
            "shop_name": r.4, "region": r.5, "status": r.6,
            "tenant_id":r.10,"last_product_sync_at": r.7, "last_order_sync_at": r.8, "token_expires_at": r.9
        }))
        .collect::<Vec<_>>()))
}

pub async fn products(State(state): State<AppState>, user: AuthUser, q: Q) -> ApiResult<Json<Value>> {
    user.require_platform_admin()?;
    let status = q.get("status").cloned().unwrap_or_default();
    let search = format!("%{}%", q.get("q").cloned().unwrap_or_default());
    let rows: Vec<(
        Uuid, String, Option<String>, String, String, String,
        Option<f64>, Option<f64>, i64, String, chrono::DateTime<chrono::Utc>,
    )> = sqlx::query_as(
        "SELECT p.id, t.name, s.shop_name, p.title, p.status, p.source, p.price_min::float8, p.price_max::float8,
                p.stock_total, p.main_image_url, p.updated_at
         FROM products p
         JOIN tenants t ON t.id = p.tenant_id
         LEFT JOIN shops s ON s.id = p.shop_id
         WHERE ($1 = '' OR p.status = $1) AND p.title ILIKE $2
         ORDER BY p.updated_at DESC LIMIT $3",
    )
    .bind(&status)
    .bind(&search)
    .bind(limit(&q))
    .fetch_all(&state.pool)
    .await?;
    Ok(ok(json!({"items": rows.iter().map(|r| json!({
        "id": r.0, "tenant_name": r.1, "shop_name": r.2, "title": r.3, "status": r.4, "source": r.5,
        "price_min": r.6, "price_max": r.7, "stock_total": r.8, "main_image_url": r.9, "updated_at": r.10
    })).collect::<Vec<_>>()})))
}

pub async fn orders(State(state): State<AppState>, user: AuthUser, q: Q) -> ApiResult<Json<Value>> {
    user.require_platform_admin()?;
    let search = format!("%{}%", q.get("q").cloned().unwrap_or_default());
    let rows: Vec<(
        Uuid, String, String, String, String, String,
        Option<f64>, Option<chrono::DateTime<chrono::Utc>>, Option<chrono::DateTime<chrono::Utc>>,
    )> = sqlx::query_as(
        "SELECT o.id, t.name, s.shop_name, o.tiktok_order_id, o.status, o.currency, o.total_amount::float8,
                o.platform_create_time, o.platform_update_time
         FROM orders o
         JOIN tenants t ON t.id = o.tenant_id
         JOIN shops s ON s.id = o.shop_id
         WHERE o.tiktok_order_id ILIKE $1
         ORDER BY o.platform_update_time DESC NULLS LAST LIMIT $2",
    )
    .bind(&search)
    .bind(limit(&q))
    .fetch_all(&state.pool)
    .await?;
    Ok(ok(json!({"items": rows.iter().map(|r| json!({
        "id": r.0, "tenant_name": r.1, "shop_name": r.2, "tiktok_order_id": r.3, "status": r.4,
        "currency": r.5, "total_amount": r.6, "platform_create_time": r.7, "platform_update_time": r.8
    })).collect::<Vec<_>>()})))
}

pub(super) fn api_log_json(r: &ApiLogRow, with_tenant: bool) -> Value {
    let mut v = json!({
        "id": r.0, "shop_id": r.2, "direction": r.3, "endpoint": r.4, "method": r.5,
        "trigger": r.6, "platform_code": r.7, "http_status": r.8, "success": r.9,
        "error": r.10, "duration_ms": r.11, "created_at": r.12
    });
    if with_tenant {
        v["tenant_name"] = json!(r.1);
    }
    v
}

pub(super) type ApiLogRow = (
    Uuid,
    Option<String>,
    Option<Uuid>,
    String,
    String,
    String,
    String,
    Option<i32>,
    Option<i32>,
    bool,
    Option<String>,
    i64,
    chrono::DateTime<chrono::Utc>,
);

const API_LOG_COLS: &str = "l.id, t.name, l.shop_id, l.direction, l.endpoint, l.method, l.trigger_source,
                            l.platform_code, l.http_status, l.success, l.error, l.duration_ms, l.created_at";

pub async fn api_logs(State(state): State<AppState>, user: AuthUser, q: Q) -> ApiResult<Json<Value>> {
    user.require_platform_admin()?;
    let success: Option<bool> = q.get("success").and_then(|v| match v.as_str() {
        "true" => Some(true),
        "false" => Some(false),
        _ => None,
    });
    let search = format!("%{}%", q.get("q").cloned().unwrap_or_default());
    let rows: Vec<ApiLogRow> = sqlx::query_as(&format!(
        "SELECT {API_LOG_COLS} FROM platform_api_logs l
         LEFT JOIN tenants t ON t.id = l.tenant_id
         WHERE ($1::boolean IS NULL OR l.success = $1) AND l.endpoint ILIKE $2
         ORDER BY l.created_at DESC LIMIT $3"
    ))
    .bind(success)
    .bind(&search)
    .bind(limit(&q))
    .fetch_all(&state.pool)
    .await?;
    Ok(ok(json!({"items": rows.iter().map(|r| api_log_json(r, true)).collect::<Vec<_>>()})))
}

pub(super) type WebhookRow = (
    Uuid,
    Option<String>,
    String,
    String,
    bool,
    bool,
    Value,
    chrono::DateTime<chrono::Utc>,
    Option<String>, i32, Option<String>, Option<chrono::DateTime<chrono::Utc>>,
);

pub(super) fn webhook_json(r: &WebhookRow, with_tenant: bool) -> Value {
    let mut v = json!({
        "id": r.0, "event_type": r.2, "shop_id_external": r.3,
        "signature_valid": r.4, "processed": r.5, "payload": r.6, "created_at": r.7, "sync_status": r.8, "attempts": r.9, "error": r.10, "next_attempt_at": r.11
    });
    if with_tenant {
        v["tenant_name"] = json!(r.1);
    }
    v
}

pub async fn webhook_events(State(state): State<AppState>, user: AuthUser, q: Q) -> ApiResult<Json<Value>> {
    user.require_platform_admin()?;
    let rows: Vec<WebhookRow> = sqlx::query_as(
        "SELECT w.id, t.name, w.event_type, w.shop_id_external, w.signature_valid, w.processed, w.payload, w.created_at, j.status, COALESCE(j.attempts,0), COALESCE(w.processing_error,j.error), j.next_attempt_at
         FROM webhook_events w LEFT JOIN tenants t ON t.id = w.tenant_id LEFT JOIN sync_jobs j ON j.id=w.sync_job_id
         ORDER BY w.created_at DESC LIMIT $1",
    )
    .bind(limit(&q))
    .fetch_all(&state.pool)
    .await?;
    Ok(ok(json!({"items": rows.iter().map(|r| webhook_json(r, true)).collect::<Vec<_>>()})))
}

pub async fn sync_jobs(State(state): State<AppState>, user: AuthUser, q: Q) -> ApiResult<Json<Value>> {
    user.require_platform_admin()?;
    let rows: Vec<(
        Uuid, Option<String>, Option<Uuid>, String, String, String, i64, i64,
        Option<String>, chrono::DateTime<chrono::Utc>,
    )> = sqlx::query_as(
        "SELECT j.id, t.name, j.shop_id, j.kind, j.trigger_source, j.status, j.fetched_count, j.upserted_count, j.error, j.created_at
         FROM sync_jobs j LEFT JOIN tenants t ON t.id = j.tenant_id
         ORDER BY j.created_at DESC LIMIT $1",
    )
    .bind(limit(&q))
    .fetch_all(&state.pool)
    .await?;
    Ok(ok(json!({"items": rows.iter().map(|r| json!({
        "id": r.0, "tenant_name": r.1, "shop_id": r.2, "kind": r.3, "trigger": r.4, "status": r.5,
        "fetched_count": r.6, "upserted_count": r.7, "error": r.8, "created_at": r.9
    })).collect::<Vec<_>>()})))
}

pub async fn scheduler(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    user.require_platform_admin()?;
    let rows: Vec<(
        Uuid, String, String, String,
        Option<chrono::DateTime<chrono::Utc>>, Option<chrono::DateTime<chrono::Utc>>, i64,
    )> = sqlx::query_as(
        "SELECT s.id, t.name, s.shop_name, s.status, s.last_product_sync_at, s.last_order_sync_at,
                (SELECT COUNT(*) FROM sync_jobs j WHERE j.shop_id = s.id AND j.status IN ('pending','running'))
         FROM shops s JOIN tenants t ON t.id = s.tenant_id
         ORDER BY s.created_at",
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(ok(json!({"items": rows.iter().map(|r| json!({
        "shop_id": r.0, "tenant_name": r.1, "shop_name": r.2, "status": r.3,
        "last_product_sync_at": r.4, "last_order_sync_at": r.5, "pending_jobs": r.6
    })).collect::<Vec<_>>()})))
}

/// Rotate a tenant's plugin API key (super admin hands the new key to the
/// tenant for their collection plugin). The plaintext key is returned once.
pub async fn rotate_tenant_plugin_key(
    State(state): State<AppState>,
    user: AuthUser,
    axum::extract::Path(tenant_id): axum::extract::Path<Uuid>,
) -> ApiResult<Json<Value>> {
    user.require_platform_admin()?;
    let key = crate::auth::new_plugin_api_key();
    let hash = crate::auth::sha256_hex(&key);
    let prefix = key[..12].to_string();
    let updated = sqlx::query(
        "UPDATE tenants SET plugin_api_key_hash = $1, plugin_api_key_prefix = $2, updated_at = now() WHERE id = $3",
    )
    .bind(&hash)
    .bind(&prefix)
    .bind(tenant_id)
    .execute(&state.pool)
    .await?;
    if updated.rows_affected() == 0 {
        return Err(crate::error::ApiError::not_found("tenant not found"));
    }
    Ok(ok(json!({"plugin_api_key": key, "plugin_api_key_prefix": prefix})))
}
