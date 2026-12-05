//! Inbound platform webhooks. TikTok Shop pushes order/product change events
//! here; each delivery is stored verbatim for audit, signature-verified
//! (HMAC-SHA256 over app_key + raw body, keyed by the app secret, sent in the
//! Authorization header), and — when valid and the shop is known — turned
//! into a sync job with trigger_source='webhook' so fresh data lands within
//! seconds instead of waiting for the scheduler.

use crate::{tiktok, AppState};
use axum::{body::Bytes, extract::State, http::HeaderMap, Json};
use serde_json::{json, Value};
use uuid::Uuid;

fn event_kind(payload: &Value) -> Option<&'static str> {
    let t = payload.get("type").and_then(|v| v.as_i64()).unwrap_or(-1);
    let name = payload
        .get("event")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_uppercase();
    let data = payload.get("data").cloned().unwrap_or(Value::Null);
    if name.contains("PRODUCT") || data.get("product_id").is_some() {
        return Some("products");
    }
    if name.contains("ORDER") || data.get("order_id").is_some() || t == 1 {
        return Some("orders");
    }
    match t {
        2 | 3 | 13 => Some("products"),
        _ => None,
    }
}

fn shop_external_id(payload: &Value) -> String {
    let pick = |v: &Value| -> String {
        v.as_i64()
            .map(|i| i.to_string())
            .or_else(|| v.as_str().map(|s| s.to_string()))
            .unwrap_or_default()
    };
    let top = payload.get("shop_id").map(pick).unwrap_or_default();
    if !top.is_empty() {
        return top;
    }
    payload
        .get("data")
        .and_then(|d| d.get("shop_id"))
        .map(pick)
        .unwrap_or_default()
}

pub async fn tiktok_webhook(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Json<Value> {
    let raw = String::from_utf8_lossy(&body).to_string();
    let payload: Value = serde_json::from_str(&raw).unwrap_or(json!({ "unparsed": raw }));

    // Find the app this delivery belongs to and verify the signature.
    let apps: Vec<(Uuid, String, String,String)> = sqlx::query_as(
        "SELECT pa.id, pa.app_key, pa.app_secret,pa.secret_enc FROM platform_apps pa
         JOIN platforms p ON p.id = pa.platform_id
         WHERE p.code = 'tiktok_shop' AND pa.status = 'active'",
    )
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();
    let provided = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .trim()
        .to_lowercase();
    let mut matched_app: Option<Uuid> = None;
    for (id, app_key, legacy, encrypted) in &apps {
        let Ok(app_secret)=super::platform_apps::secret(&state,encrypted,legacy.clone()) else {continue};
        if app_secret.is_empty() {
            continue;
        }
        // Webhook signatures are a different scheme from API request
        // signing: plain HMAC-SHA256(key=app_secret, msg=app_key + raw body).
        let expected = tiktok::hmac_hex(&app_secret, &format!("{app_key}{raw}"));
        if !provided.is_empty() && provided == expected {
            matched_app = Some(*id);
            break;
        }
    }
    let signature_valid = matched_app.is_some();
    let platform_app_id = matched_app;

    let event_type = payload
        .get("type")
        .map(|v| v.to_string())
        .unwrap_or_else(|| payload.get("event").and_then(|v| v.as_str()).unwrap_or_default().to_string());
    let ext_shop = shop_external_id(&payload);

    // Resolve the shop (webhooks are global, not tenant-scoped).
    let shop_row: Option<(Uuid, Uuid)> = if ext_shop.is_empty() {
        None
    } else {
        sqlx::query_as("SELECT id, tenant_id FROM eligible_app_shops WHERE shop_id_external=$1 AND platform_app_id=$2 AND (SELECT count(*) FROM eligible_app_shops WHERE shop_id_external=$1 AND platform_app_id=$2)=1")
            .bind(&ext_shop).bind(matched_app)
            .fetch_optional(&state.pool)
            .await
            .ok()
            .flatten()
    };
    let (shop_id, tenant_id) = match shop_row {
        Some((s, t)) => (Some(s), Some(t)),
        None => (None, None),
    };

    let event_id: Option<Uuid> = sqlx::query_scalar(
        "INSERT INTO webhook_events (platform_app_id, tenant_id, shop_id, event_type, shop_id_external, signature_valid, payload)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
    )
    .bind(platform_app_id)
    .bind(tenant_id)
    .bind(shop_id)
    .bind(&event_type)
    .bind(&ext_shop)
    .bind(signature_valid)
    .bind(&payload)
    .fetch_optional(&state.pool)
    .await
    .ok()
    .flatten();

    // Audit row for the inbound delivery as well.
    let _ = sqlx::query(
        "INSERT INTO platform_api_logs (tenant_id, shop_id, platform_app_id, direction, endpoint, method,
                                        trigger_source, success, duration_ms, request_body, error)
         VALUES ($1,$2,$3,'webhook_inbound','/webhooks/tiktok','POST','webhook',$4,0,$5,$6)",
    )
    .bind(tenant_id)
    .bind(shop_id)
    .bind(platform_app_id)
    .bind(signature_valid)
    .bind(&payload)
    .bind(if signature_valid { None } else { Some("signature verification failed".to_string()) })
    .execute(&state.pool)
    .await;

    // Turn valid, shop-mapped events into sync jobs.
    if signature_valid {
        if let (Some(shop_id), Some(tenant_id)) = (shop_id, tenant_id) {
            if let Some(kind) = event_kind(&payload) {
                let job_id: Option<Uuid> = sqlx::query_scalar(
                    "INSERT INTO sync_jobs (tenant_id, shop_id, kind, trigger_source) VALUES ($1,$2,$3,'webhook') RETURNING id",
                )
                .bind(tenant_id)
                .bind(shop_id)
                .bind(kind)
                .fetch_optional(&state.pool)
                .await
                .ok()
                .flatten();
                if let (Some(event_id), Some(job_id)) = (event_id, job_id) {
                    let _ = sqlx::query("UPDATE webhook_events SET processed = TRUE, sync_job_id = $1 WHERE id = $2")
                        .bind(job_id)
                        .bind(event_id)
                        .execute(&state.pool)
                        .await;
                }
            }
        }
    }

    Json(json!({ "code": 0, "message": "success" }))
}
