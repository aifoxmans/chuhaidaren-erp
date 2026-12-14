//! TikTok Shop Open API client (202309 API version).
//! Docs: https://partner.tiktokshop.com/docv2 — signing is HMAC-SHA256 over
//! path + sorted query (excluding sign & access_token) + body, keyed by app_secret.

use anyhow::{anyhow, Context, Result};
use hmac::{Hmac, Mac};
use serde_json::{json, Value};
use sha2::Sha256;

type HmacSha256 = Hmac<Sha256>;

#[derive(Clone, Debug)]
pub struct TikTokApp {
    pub http_override: Option<reqwest::Client>,
    pub app_key: String,
    pub app_secret: String,
    pub service_id: String,
    pub api_base_url: String,
    pub auth_base_url: String,
}

/// Context for writing one row per outbound platform call into
/// platform_api_logs (audit). Best-effort: logging never fails the call.
#[derive(Clone)]
pub struct ApiLogCtx {
    pub pool: sqlx::PgPool,
    pub tenant_id: Option<uuid::Uuid>,
    pub shop_id: Option<uuid::Uuid>,
    pub platform_app_id: Option<uuid::Uuid>,
    pub trigger: &'static str,
}

fn truncate_value(v: &Value) -> Value {
    let raw = v.to_string();
    // Postgres jsonb rejects NUL characters in strings; strip them so the
    // audit row survives payloads whose titles contain control bytes.
    let s = raw.replace('\u{0}', "");
    if s.len() == raw.len() && s.len() <= 8000 {
        return v.clone();
    }
    // Cut on a char boundary: slicing at byte 8000 directly PANICS when it
    // lands inside a multi-byte UTF-8 character (emoji/CJK in a video
    // title) — that panic inside write_api_log killed the whole request
    // (nginx 502, no log row) for the 2026-12-02/7D videos payload.
    let mut end = s.len().min(8000);
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    json!({ "truncated_body": &s[..end] })
}

#[allow(clippy::too_many_arguments)]
async fn write_api_log(
    ctx: &ApiLogCtx,
    endpoint: &str,
    method: &str,
    request_body: Option<&Value>,
    response_body: Option<&Value>,
    platform_code: Option<i64>,
    http_status: Option<i32>,
    success: bool,
    duration_ms: i64,
    error: Option<String>,
) {
    let _ = sqlx::query(
        "INSERT INTO platform_api_logs (tenant_id, shop_id, platform_app_id, direction, endpoint, method,
                                        trigger_source, platform_code, http_status, success, duration_ms,
                                        request_body, response_body, error)
         VALUES ($1,$2,$3,'outbound',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
    )
    .bind(ctx.tenant_id)
    .bind(ctx.shop_id)
    .bind(ctx.platform_app_id)
    .bind(endpoint)
    .bind(method)
    .bind(ctx.trigger)
    .bind(platform_code)
    .bind(http_status)
    .bind(success)
    .bind(duration_ms)
    .bind(request_body.map(truncate_value))
    .bind(response_body.map(truncate_value))
    .bind(error)
    .execute(&ctx.pool)
    .await;
}

/// TikTok Shop API request signature (official algorithm, Partner Center
/// "Sign your API request"): sort query params (excluding sign/access_token),
/// concatenate path + key/value pairs + body, wrap with the app secret at
/// BOTH ends, then HMAC-SHA256 keyed by the app secret.
pub fn sign(app_secret: &str, path: &str, query: &[(String, String)], body: &str) -> String {
    let mut pairs: Vec<&(String, String)> = query
        .iter()
        .filter(|(k, _)| k != "sign" && k != "access_token")
        .collect();
    pairs.sort_by(|a, b| a.0.cmp(&b.0));
    let mut input = String::new();
    input.push_str(app_secret);
    input.push_str(path);
    for (k, v) in pairs {
        input.push_str(k);
        input.push_str(v);
    }
    input.push_str(body);
    input.push_str(app_secret);
    hmac_hex(app_secret, &input)
}

/// Plain HMAC-SHA256 hex. Used for webhook verification, whose signed
/// material is simply app_key + raw body (no secret wrapping, unlike API
/// request signing).
pub fn hmac_hex(key: &str, msg: &str) -> String {
    let mut mac = HmacSha256::new_from_slice(key.as_bytes()).expect("hmac key");
    mac.update(msg.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

pub fn authorize_url(app: &TikTokApp) -> String {
    format!(
        "https://services.tiktokshop.com/open/authorize?service_id={}",
        app.service_id
    )
}

#[derive(Debug, Clone)]
pub struct TokenSet {
    pub access_token: String,
    pub access_token_expires_at: chrono::DateTime<chrono::Utc>,
    pub refresh_token: String,
    pub refresh_token_expires_at: chrono::DateTime<chrono::Utc>,
    pub granted_scopes: String,
    pub seller_name: String,
    pub seller_base_region: String,
    /// Authorized user's open_id (the creator's open_id for creator auth).
    pub open_id: String,
}

fn parse_token_response(v: &Value) -> Result<TokenSet> {
    let data = v.get("data").ok_or_else(|| anyhow!("no data in token response"))?;
    let get_s = |k: &str| data.get(k).and_then(|x| x.as_str()).unwrap_or_default().to_string();
    // Despite the *_expire_in names, TikTok returns Unix timestamps, not TTLs.
    let get_expiry = |key: &str| -> Result<chrono::DateTime<chrono::Utc>> {
        let seconds = data.get(key).and_then(|x| x.as_i64())
            .filter(|seconds| *seconds > 0)
            .ok_or_else(|| anyhow!("token response missing or invalid {key}"))?;
        chrono::DateTime::from_timestamp(seconds, 0)
            .ok_or_else(|| anyhow!("token response invalid {key}"))
    };
    if get_s("access_token").is_empty() {
        return Err(anyhow!("token response missing access_token"));
    }
    Ok(TokenSet {
        access_token: get_s("access_token"),
        access_token_expires_at: get_expiry("access_token_expire_in")?,
        refresh_token: get_s("refresh_token"),
        refresh_token_expires_at: get_expiry("refresh_token_expire_in")?,
        granted_scopes: data
            .get("granted_scopes")
            .map(|s| s.to_string())
            .unwrap_or_default(),
        seller_name: get_s("seller_name"),
        seller_base_region: get_s("seller_base_region"),
        open_id: get_s("open_id"),
    })
}

pub async fn exchange_auth_code(
    http: &reqwest::Client,
    app: &TikTokApp,
    auth_code: &str,
    log: Option<&ApiLogCtx>,
) -> Result<TokenSet> {
    let http = app.http_override.as_ref().unwrap_or(http);
    let started = std::time::Instant::now();
    let url = format!("{}/api/v2/token/get", app.auth_base_url.trim_end_matches('/'));
    let resp: Result<Value> = async {
        Ok(http
            .get(&url)
            .query(&[
                ("app_key", app.app_key.as_str()),
                ("app_secret", app.app_secret.as_str()),
                ("auth_code", auth_code),
                ("grant_type", "authorized_code"),
            ])
            .send()
            .await
            .context("token/get request failed")?
            .json()
            .await
            .context("token/get response not json")?)
    }
    .await;
    // Never log credentials: request body is intentionally omitted here.
    match resp {
        Ok(resp) => {
            let parsed = parse_token_response(&resp);
            if let Some(ctx) = log {
                write_api_log(
                    ctx,
                    "/api/v2/token/get",
                    "GET",
                    None,
                    None,
                    resp.get("code").and_then(|c| c.as_i64()),
                    None,
                    parsed.is_ok(),
                    started.elapsed().as_millis() as i64,
                    parsed.as_ref().err().map(|e| e.to_string()),
                )
                .await;
            }
            parsed
        }
        Err(e) => {
            if let Some(ctx) = log {
                write_api_log(ctx, "/api/v2/token/get", "GET", None, None, None, None, false,
                    started.elapsed().as_millis() as i64, Some(e.to_string())).await;
            }
            Err(e)
        }
    }
}

pub async fn refresh_token(
    http: &reqwest::Client,
    app: &TikTokApp,
    refresh_token: &str,
    log: Option<&ApiLogCtx>,
) -> Result<TokenSet> {
    let http = app.http_override.as_ref().unwrap_or(http);
    let started = std::time::Instant::now();
    let url = format!("{}/api/v2/token/refresh", app.auth_base_url.trim_end_matches('/'));
    let resp: Result<Value> = async {
        Ok(http
            .get(&url)
            .query(&[
                ("app_key", app.app_key.as_str()),
                ("app_secret", app.app_secret.as_str()),
                ("refresh_token", refresh_token),
                ("grant_type", "refresh_token"),
            ])
            .send()
            .await
            .context("token/refresh request failed")?
            .json()
            .await
            .context("token/refresh response not json")?)
    }
    .await;
    match resp {
        Ok(resp) => {
            let parsed = parse_token_response(&resp);
            if let Some(ctx) = log {
                write_api_log(
                    ctx,
                    "/api/v2/token/refresh",
                    "GET",
                    None,
                    None,
                    resp.get("code").and_then(|c| c.as_i64()),
                    None,
                    parsed.is_ok(),
                    started.elapsed().as_millis() as i64,
                    parsed.as_ref().err().map(|e| e.to_string()),
                )
                .await;
            }
            parsed
        }
        Err(e) => {
            if let Some(ctx) = log {
                write_api_log(ctx, "/api/v2/token/refresh", "GET", None, None, None, None, false,
                    started.elapsed().as_millis() as i64, Some(e.to_string())).await;
            }
            Err(e)
        }
    }
}

/// Signed Open API call. `query` must include app_key & timestamp; shop_cipher when shop-scoped.
/// When `log` is given, exactly one audit row is written for the call.
pub async fn api_call(
    http: &reqwest::Client,
    app: &TikTokApp,
    access_token: &str,
    method: &str,
    path: &str,
    extra_query: &[(String, String)],
    body: Option<Value>,
    log: Option<&ApiLogCtx>,
) -> Result<Value> {
    let http = app.http_override.as_ref().unwrap_or(http);
    let started = std::time::Instant::now();
    let timestamp = chrono::Utc::now().timestamp().to_string();
    let mut query: Vec<(String, String)> = vec![
        ("app_key".into(), app.app_key.clone()),
        ("timestamp".into(), timestamp),
    ];
    query.extend(extra_query.iter().cloned());
    let body_str = body.as_ref().map(|b| b.to_string()).unwrap_or_default();
    let signature = sign(&app.app_secret, path, &query, &body_str);
    query.push(("sign".into(), signature));

    let url = format!("{}{}", app.api_base_url.trim_end_matches('/'), path);
    let mut req = match method {
        "GET" => http.get(&url),
        "POST" => http.post(&url),
        _ => http.request(reqwest::Method::from_bytes(method.as_bytes()).unwrap(), &url),
    };
    req = req.query(&query).header("x-tts-access-token", access_token);
    if let Some(b) = &body {
        req = req.header("content-type", "application/json").json(b);
    }
    let sent = req.send().await;
    let (http_status, value): (Option<i32>, Result<Value>) = match sent {
        Ok(resp) => {
            let status = resp.status().as_u16() as i32;
            (Some(status), resp.json().await.context("tiktok api response not json"))
        }
        Err(e) => (None, Err(e).context("tiktok api request failed")),
    };
    let duration = started.elapsed().as_millis() as i64;
    match value {
        Ok(value) => {
            let code = value.get("code").and_then(|c| c.as_i64()).unwrap_or(-1);
            if code != 0 {
                let msg = value.get("message").and_then(|m| m.as_str()).unwrap_or_default();
                let err = anyhow!("tiktok api {path} code={code} message={msg} raw={value}");
                if let Some(ctx) = log {
                    write_api_log(ctx, path, method, body.as_ref(), Some(&value), Some(code),
                        http_status, false, duration, Some(err.to_string())).await;
                }
                return Err(err);
            }
            if let Some(ctx) = log {
                write_api_log(ctx, path, method, body.as_ref(), Some(&value), Some(code),
                    http_status, true, duration, None).await;
            }
            Ok(value.get("data").cloned().unwrap_or(Value::Null))
        }
        Err(e) => {
            if let Some(ctx) = log {
                write_api_log(ctx, path, method, body.as_ref(), None, None,
                    http_status, false, duration, Some(e.to_string())).await;
            }
            Err(e)
        }
    }
}

pub async fn get_authorized_shops(http: &reqwest::Client, app: &TikTokApp, access_token: &str, log: Option<&ApiLogCtx>) -> Result<Vec<Value>> {
    let data = api_call(http, app, access_token, "GET", "/authorization/202309/shops", &[], None, log).await?;
    Ok(data.get("shops").and_then(|s| s.as_array()).cloned().unwrap_or_default())
}

/// Creator profile for the access token's creator
/// (GET /affiliate_creator/202508/profiles). The creator must have a
/// configured selection region or the platform fails the call.
pub async fn get_creator_profile(
    http: &reqwest::Client,
    app: &TikTokApp,
    access_token: &str,
    log: Option<&ApiLogCtx>,
) -> Result<Value> {
    api_call(
        http,
        app,
        access_token,
        "GET",
        "/affiliate_creator/202508/profiles",
        &[],
        None,
        log,
    )
    .await
}

pub async fn search_products(
    http: &reqwest::Client,
    app: &TikTokApp,
    access_token: &str,
    shop_cipher: &str,
    page_token: &str,
    log: Option<&ApiLogCtx>,
) -> Result<Value> {
    let mut q = vec![("shop_cipher".to_string(), shop_cipher.to_string()), ("page_size".to_string(), "50".to_string())];
    if !page_token.is_empty() {
        q.push(("page_token".to_string(), page_token.to_string()));
    }
    api_call(http, app, access_token, "POST", "/product/202309/products/search", &q, Some(json!({})), log).await
}

pub async fn search_orders(
    http: &reqwest::Client,
    app: &TikTokApp,
    access_token: &str,
    shop_cipher: &str,
    update_time_from: i64,
    page_token: &str,
    log: Option<&ApiLogCtx>,
) -> Result<Value> {
    let mut q = vec![("shop_cipher".to_string(), shop_cipher.to_string()), ("page_size".to_string(), "50".to_string())];
    if !page_token.is_empty() {
        q.push(("page_token".to_string(), page_token.to_string()));
    }
    q.push(("sort_field".into(), "update_time".into()));
    q.push(("sort_order".into(), "ASC".into()));
    let body = json!({ "update_time_ge": update_time_from });
    api_call(http, app, access_token, "POST", "/order/202309/orders/search", &q, Some(body), log).await
}

pub async fn create_product(
    http: &reqwest::Client,
    app: &TikTokApp,
    access_token: &str,
    shop_cipher: &str,
    payload: Value,
    log: Option<&ApiLogCtx>,
) -> Result<Value> {
    let q = vec![("shop_cipher".to_string(), shop_cipher.to_string())];
    api_call(http, app, access_token, "POST", "/product/202309/products", &q, Some(payload), log).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_expiry_is_absolute_and_survives_persistence() {
        let tokens = parse_token_response(&json!({ "data": {
            "access_token": "test-access", "refresh_token": "test-refresh",
            "access_token_expire_in": 1796947200_i64,
            "refresh_token_expire_in": 1827878400_i64
        }})).unwrap();
        assert_eq!(tokens.access_token_expires_at.timestamp(), 1796947200);
        assert_eq!(tokens.refresh_token_expires_at.timestamp(), 1827878400);
        assert_eq!(tokens.access_token_expires_at.to_rfc3339(), "2026-12-11T00:00:00+00:00");
    }

    #[test]
    fn invalid_token_expiry_does_not_leak_credentials() {
        for expiry in [Value::Null, json!(-1), json!(i64::MAX)] {
            let err = parse_token_response(&json!({ "data": {
                "access_token": "must-not-leak", "access_token_expire_in": expiry
            }})).unwrap_err().to_string();
            assert!(err.contains("access_token_expire_in"));
            assert!(!err.contains("must-not-leak"));
        }
    }

    #[test]
    fn truncate_value_survives_multibyte_boundary() {
        // Byte 8000 falls inside a 4-byte emoji: the old &s[..8000] slice
        // panicked here (the videos-bestselling 502 root cause).
        let mut s = String::new();
        while s.len() < 7999 {
            s.push('a');
        }
        s.push('🎬'); // occupies bytes 7999..8003
        s.push_str(&"b".repeat(200));
        let out = truncate_value(&json!({ "t": s }));
        let text = out["truncated_body"].as_str().expect("truncated body");
        assert!(text.len() <= 8000);
    }

    #[test]
    fn sign_is_deterministic_and_sorted() {
        let q = vec![
            ("b".to_string(), "2".to_string()),
            ("app_key".to_string(), "k".to_string()),
            ("sign".to_string(), "ignored".to_string()),
        ];
        let s1 = sign("secret", "/product/202309/products/search", &q, "{}");
        let s2 = sign("secret", "/product/202309/products/search", &q, "{}");
        assert_eq!(s1, s2);
        assert_eq!(s1.len(), 64);
    }

    #[test]
    fn sign_matches_official_worked_example() {
        // Official example from TikTok's signing guide: app_secret
        // "e59af819cc", GET /authorization/202309/shops, app_key=29a39d,
        // timestamp=1623812664 -> b596b73e...
        let q = vec![
            ("app_key".to_string(), "29a39d".to_string()),
            ("timestamp".to_string(), "1623812664".to_string()),
        ];
        let s = sign("e59af819cc", "/authorization/202309/shops", &q, "");
        assert_eq!(s, "b596b73e0cc6de07ac26f036364178ab16b0a907af13d43f0a0cd2345f582dc8");
    }
}

/// Search promotion activities (discounts / flash sales) for a shop.
pub async fn search_activities(
    http: &reqwest::Client,
    app: &TikTokApp,
    access_token: &str,
    shop_cipher: &str,
    log: Option<&ApiLogCtx>,
) -> Result<Value> {
    api_call(
        http,
        app,
        access_token,
        "POST",
        "/promotion/202309/activities/search",
        &[("shop_cipher".to_string(), shop_cipher.to_string())],
        Some(json!({ "page_size": 50 })),
        log,
    )
    .await
}

/// Get one activity's detail (includes its product discount rules).
pub async fn get_activity(
    http: &reqwest::Client,
    app: &TikTokApp,
    access_token: &str,
    shop_cipher: &str,
    activity_id: &str,
    log: Option<&ApiLogCtx>,
) -> Result<Value> {
    api_call(
        http,
        app,
        access_token,
        "GET",
        &format!("/promotion/202309/activities/{activity_id}"),
        &[("shop_cipher".to_string(), shop_cipher.to_string())],
        None,
        log,
    )
    .await
}

/// Get order detail (packages + recipient as the platform exposes them).
pub async fn get_order_detail(
    http: &reqwest::Client,
    app: &TikTokApp,
    access_token: &str,
    shop_cipher: &str,
    order_id: &str,
    log: Option<&ApiLogCtx>,
) -> Result<Value> {
    api_call(
        http,
        app,
        access_token,
        "GET",
        "/order/202309/orders",
        &[("shop_cipher".to_string(), shop_cipher.to_string()), ("ids".into(), order_id.into())],
        None,
        log,
    )
    .await
}

/// Get a fulfillment package (carries the recipient block used for shipping).
pub async fn get_package(
    http: &reqwest::Client,
    app: &TikTokApp,
    access_token: &str,
    shop_cipher: &str,
    package_id: &str,
    log: Option<&ApiLogCtx>,
) -> Result<Value> {
    api_call(
        http,
        app,
        access_token,
        "GET",
        &format!("/fulfillment/202309/packages/{package_id}"),
        &[("shop_cipher".to_string(), shop_cipher.to_string())],
        None,
        log,
    )
    .await
}

/// Get the shipping label document for a package (PDF URL; the printed label
/// carries the full recipient name/address/phone).
pub async fn get_shipping_document(
    http: &reqwest::Client,
    app: &TikTokApp,
    access_token: &str,
    shop_cipher: &str,
    package_id: &str,
    log: Option<&ApiLogCtx>,
) -> Result<Value> {
    api_call(
        http,
        app,
        access_token,
        "GET",
        &format!("/fulfillment/202309/packages/{package_id}/shipping_documents"),
        &[
            ("shop_cipher".to_string(), shop_cipher.to_string()),
            ("document_type".to_string(), "SHIPPING_LABEL".to_string()),
            ("document_size".to_string(), "A6".to_string()),
        ],
        None,
        log,
    )
    .await
}

/// Get one product's full detail. The search/list payload omits images and
/// sales attributes for this shop, so sync enriches from here.
pub async fn get_product_detail(
    http: &reqwest::Client,
    app: &TikTokApp,
    access_token: &str,
    shop_cipher: &str,
    product_id: &str,
    log: Option<&ApiLogCtx>,
) -> Result<Value> {
    api_call(
        http,
        app,
        access_token,
        "GET",
        &format!("/product/202309/products/{product_id}"),
        &[("shop_cipher".to_string(), shop_cipher.to_string())],
        None,
        log,
    )
    .await
}

/// Signed multipart Open API call (file upload). Per the official signing
/// rules the multipart body is excluded from the string-to-sign.
pub async fn api_call_multipart(
    http: &reqwest::Client,
    app: &TikTokApp,
    access_token: &str,
    path: &str,
    file_name: &str,
    bytes: Vec<u8>,
    log: Option<&ApiLogCtx>,
) -> Result<Value> {
    let http = app.http_override.as_ref().unwrap_or(http);
    let started = std::time::Instant::now();
    let timestamp = chrono::Utc::now().timestamp().to_string();
    let mut query: Vec<(String, String)> = vec![
        ("app_key".into(), app.app_key.clone()),
        ("timestamp".into(), timestamp),
    ];
    let signature = sign(&app.app_secret, path, &query, "");
    query.push(("sign".into(), signature));
    let url = format!("{}{}", app.api_base_url.trim_end_matches('/'), path);
    let part = reqwest::multipart::Part::bytes(bytes)
        .file_name(file_name.to_string())
        .mime_str("application/octet-stream")?;
    let form = reqwest::multipart::Form::new().part("data", part);
    let sent = http
        .post(&url)
        .query(&query)
        .header("x-tts-access-token", access_token)
        .multipart(form)
        .send()
        .await;
    let (http_status, value): (Option<i32>, Result<Value>) = match sent {
        Ok(resp) => {
            let status = resp.status().as_u16() as i32;
            (Some(status), resp.json().await.context("tiktok api response not json"))
        }
        Err(e) => (None, Err(e).context("tiktok api request failed")),
    };
    let duration = started.elapsed().as_millis() as i64;
    match value {
        Ok(value) => {
            let code = value.get("code").and_then(|c| c.as_i64()).unwrap_or(-1);
            if code != 0 {
                let msg = value.get("message").and_then(|m| m.as_str()).unwrap_or_default();
                let err = anyhow!("tiktok api {path} code={code} message={msg} raw={value}");
                if let Some(ctx) = log {
                    write_api_log(ctx, path, "POST", None, Some(&value), Some(code), http_status, false, duration, Some(err.to_string())).await;
                }
                return Err(err);
            }
            if let Some(ctx) = log {
                write_api_log(ctx, path, "POST", None, Some(&value), Some(code), http_status, true, duration, None).await;
            }
            Ok(value.get("data").cloned().unwrap_or(Value::Null))
        }
        Err(e) => {
            if let Some(ctx) = log {
                write_api_log(ctx, path, "POST", None, None, None, http_status, false, duration, Some(e.to_string())).await;
            }
            Err(e)
        }
    }
}

/// Upload a video file for a shoppable video post
/// (POST /affiliate_creator/202505/videos/video_files). Returns the file id
/// to pass as video_info.file_id when posting.
pub async fn upload_shoppable_video_file(
    http: &reqwest::Client,
    app: &TikTokApp,
    access_token: &str,
    file_name: &str,
    bytes: Vec<u8>,
    log: Option<&ApiLogCtx>,
) -> Result<String> {
    let data = api_call_multipart(http, app, access_token, "/affiliate_creator/202505/videos/video_files", file_name, bytes, log).await?;
    let id = data
        .get("video_file")
        .and_then(|v| v.get("id"))
        .and_then(|v| v.as_str())
        .or_else(|| data.get("file_id").and_then(|v| v.as_str()))
        .or_else(|| data.get("id").and_then(|v| v.as_str()))
        .unwrap_or_default()
        .to_string();
    if id.is_empty() {
        return Err(anyhow!("upload response has no file id: {data}"));
    }
    Ok(id)
}

/// Post a shoppable video (POST /affiliate_creator/202603/videos).
pub async fn post_shoppable_video(
    http: &reqwest::Client,
    app: &TikTokApp,
    access_token: &str,
    file_id: &str,
    title: &str,
    product_id: &str,
    anchor_title: &str,
    ai_generated: bool,
    log: Option<&ApiLogCtx>,
) -> Result<Value> {
    let body = json!({
        "video_info": {"file_id": file_id, "title": title, "is_ai_generated": ai_generated},
        "product_link_info": {"product_id": product_id, "title": anchor_title},
    });
    api_call(http, app, access_token, "POST", "/affiliate_creator/202603/videos", &[], Some(body), log).await
}

/// Shoppable video posting status
/// (GET /affiliate_creator/202509/videos/{video_id}/status).
pub async fn get_shoppable_video_status(
    http: &reqwest::Client,
    app: &TikTokApp,
    access_token: &str,
    video_id: &str,
    log: Option<&ApiLogCtx>,
) -> Result<Value> {
    let path = format!("/affiliate_creator/202509/videos/{video_id}/status");
    api_call(http, app, access_token, "GET", &path, &[], None, log).await
}

/// Create a video content precheck task
/// (POST /affiliate_creator/202511/videos/precheck_task). Best-effort: the
/// exact acceptance of the body is platform-side; failures are surfaced to
/// the caller, never swallowed.
pub async fn create_video_precheck(
    http: &reqwest::Client,
    app: &TikTokApp,
    access_token: &str,
    file_id: &str,
    product_id: &str,
    anchor_title: &str,
    log: Option<&ApiLogCtx>,
) -> Result<Value> {
    let body = json!({"video_info": {"file_id": file_id}, "product_link_info": {"product_id": product_id, "title": anchor_title}});
    api_call(http, app, access_token, "POST", "/affiliate_creator/202511/videos/precheck_task", &[], Some(body), log).await
}

fn creator_product_page(page_token: Option<&str>) -> Vec<(String, String)> {
    let mut query = vec![("page_size".into(), "20".into())];
    if let Some(token) = page_token.filter(|t| !t.is_empty()) {
        query.push(("page_token".into(), token.to_owned()));
    }
    query
}

/// Creator showcase products (GET /affiliate_creator/202405/showcases/products).
pub async fn get_showcase_products(
    http: &reqwest::Client,
    app: &TikTokApp,
    access_token: &str,
    page_token: Option<&str>,
    log: Option<&ApiLogCtx>,
) -> Result<Value> {
    let mut q = creator_product_page(page_token);
    q.push(("origin".into(), "SHOWCASE".into()));
    api_call(http, app, access_token, "GET", "/affiliate_creator/202405/showcases/products", &q, None, log).await
}

/// Products of the shop bound to the creator
/// (GET /affiliate_creator/202509/shop_products) — the anchor candidates for
/// shoppable posts.
pub async fn get_creator_shop_products(
    http: &reqwest::Client,
    app: &TikTokApp,
    access_token: &str,
    keyword: &str,
    page_token: Option<&str>,
    log: Option<&ApiLogCtx>,
) -> Result<Value> {
    let mut q = creator_product_page(page_token);
    if !keyword.is_empty() {
        q.push(("title_keyword".to_string(), keyword.to_string()));
    }
    api_call(http, app, access_token, "GET", "/affiliate_creator/202509/shop_products", &q, None, log).await
}
