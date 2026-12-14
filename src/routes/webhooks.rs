//! Verify, durably enqueue and acknowledge. Never call upstream in the listener.
use crate::{error::{ApiError, ApiResult}, AppState};
use axum::{body::Bytes, extract::State, http::HeaderMap, Json};
use hmac::{Hmac, Mac};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

fn identifier(value: &Value) -> Option<String> {
    let s = value.as_str().map(str::to_owned).or_else(|| value.as_u64().map(|n| n.to_string()))?;
    (!s.is_empty() && s.len() <= 128 && s.bytes().all(|b| b.is_ascii_digit())).then_some(s)
}

fn target(payload: &Value) -> Option<(&'static str, String)> {
    // Numeric event codes alone do not identify the business resource.
    let data = payload.get("data")?;
    if let Some(id) = data.get("order_id").and_then(identifier) {
        return Some(("orders", id));
    }
    data.get("product_id").and_then(identifier).map(|id| ("products", id))
}

fn signature_valid(key: &str, secret: &str, body: &[u8], provided: &str) -> bool {
    let Ok(signature) = hex::decode(provided.trim()) else { return false };
    let Ok(mut mac) = Hmac::<Sha256>::new_from_slice(secret.as_bytes()) else { return false };
    mac.update(key.as_bytes());
    mac.update(body);
    mac.verify_slice(&signature).is_ok()
}

fn delivery_key(payload: &Value) -> String {
    if let Some(id) = payload.get("tts_notification_id").and_then(Value::as_str).filter(|s| !s.is_empty() && s.len()<=256) {
        return format!("notification:{id}");
    }
    format!("payload:{}", hex::encode(Sha256::digest(payload.to_string().as_bytes())))
}

pub async fn tiktok_webhook(
    State(state): State<AppState>, headers: HeaderMap, body: Bytes,
) -> ApiResult<Json<Value>> {
    if body.len() > 256 * 1024 { return Err(ApiError::bad("webhook payload too large")); }
    let provided = headers.get("authorization").and_then(|v| v.to_str().ok()).unwrap_or_default();
    let apps: Vec<(Uuid, String, String, String)> = sqlx::query_as(
        "SELECT pa.id,pa.app_key,pa.app_secret,pa.secret_enc FROM platform_apps pa
         JOIN platforms p ON p.id=pa.platform_id WHERE p.code='tiktok_shop' AND p.enabled AND pa.status='active'",
    ).fetch_all(&state.pool).await?;
    let mut matched = Vec::new();
    for (id, key, legacy, encrypted) in apps {
        let Ok(secret) = super::platform_apps::secret(&state, &encrypted, legacy) else { continue };
        if !secret.is_empty() && signature_valid(&key, &secret, &body, provided) { matched.push(id); }
    }
    if matched.is_empty() { return Err(ApiError::unauthorized("invalid webhook signature")); }
    let payload: Value = serde_json::from_slice(&body).map_err(|_| ApiError::bad("invalid webhook JSON"))?;
    let ext_shop = payload.get("shop_id").or_else(|| payload.pointer("/data/shop_id"))
        .and_then(identifier).unwrap_or_default();
    let matches: Vec<(Uuid, Uuid, Uuid)> = sqlx::query_as(
        "SELECT id,tenant_id,platform_app_id FROM eligible_app_shops
         WHERE shop_id_external=$1 AND platform_app_id=ANY($2) LIMIT 2",
    ).bind(&ext_shop).bind(&matched).fetch_all(&state.pool).await?;
    let (shop, tenant, app) = match matches.as_slice() {
        [(shop, tenant, app)] => (Some(*shop), Some(*tenant), Some(*app)),
        _ => (None, None, if matched.len()==1 { Some(matched[0]) } else { None }),
    };
    let event_type = payload.get("event_type").or_else(|| payload.get("event"))
        .and_then(Value::as_str).map(str::to_owned)
        .unwrap_or_else(|| payload.get("type").map(Value::to_string).unwrap_or_default());
    let resource = target(&payload);
    let error = if shop.is_none() { Some("店铺未匹配或存在歧义") }
        else if resource.is_none() { Some("事件没有可识别的商品或订单 ID，未触发同步") } else { None };
    let mut tx = state.pool.begin().await?;
    let event: Option<Uuid> = sqlx::query_scalar(
        "INSERT INTO webhook_events(platform_app_id,tenant_id,shop_id,event_type,shop_id_external,
         signature_valid,payload,delivery_key,processing_error) VALUES($1,$2,$3,$4,$5,true,$6,$7,$8)
         ON CONFLICT (platform_app_id,shop_id,delivery_key) WHERE delivery_key IS NOT NULL AND shop_id IS NOT NULL
         DO NOTHING RETURNING id",
    ).bind(app).bind(tenant).bind(shop).bind(event_type).bind(ext_shop)
        .bind(&payload).bind(delivery_key(&payload)).bind(error).fetch_optional(&mut *tx).await?;
    if let (Some(event), Some(shop), Some(tenant), Some((kind, target_id))) = (event, shop, tenant, resource) {
        let job: Uuid = sqlx::query_scalar(
            "INSERT INTO sync_jobs(tenant_id,shop_id,kind,trigger_source,target_id)
             VALUES($1,$2,$3,'webhook',$4) RETURNING id",
        ).bind(tenant).bind(shop).bind(kind).bind(target_id).fetch_one(&mut *tx).await?;
        sqlx::query("UPDATE webhook_events SET sync_job_id=$1 WHERE id=$2")
            .bind(job).bind(event).execute(&mut *tx).await?;
    }
    // A DB failure returns non-2xx so TikTok can redeliver; no false success.
    tx.commit().await?;
    Ok(Json(json!({"code":0,"message":"success"})))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn routes_ids_without_guessing_event_codes() {
        assert_eq!(target(&json!({"type":2,"data":{}})), None);
        assert_eq!(target(&json!({"type":16,"data":{"product_id":"123"}})), Some(("products","123".into())));
        assert_eq!(target(&json!({"type":1,"data":{"order_id":456}})), Some(("orders","456".into())));
        assert_eq!(target(&json!({"data":{"product_id":"../orders"}})), None);
    }
    #[test]
    fn verifies_raw_bytes_and_rejects_tampering() {
        let body = b"{\"type\":1}";
        let signature = crate::tiktok::hmac_hex("secret", "key{\"type\":1}");
        assert!(signature_valid("key","secret",body,&signature));
        assert!(!signature_valid("key","secret",b"{\"type\":2}",&signature));
        assert!(!signature_valid("key","secret",body,""));
        assert!(!signature_valid("key","secret",body,&format!("Bearer {signature}")));
    }
    #[test]
    fn notification_id_deduplicates_redelivery() {
        assert_eq!(delivery_key(&json!({"tts_notification_id":"123","timestamp":1})),
            delivery_key(&json!({"tts_notification_id":"123","timestamp":2})));
    }
}
