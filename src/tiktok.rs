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
    pub app_key: String,
    pub app_secret: String,
    pub service_id: String,
    pub api_base_url: String,
    pub auth_base_url: String,
}

pub fn sign(app_secret: &str, path: &str, query: &[(String, String)], body: &str) -> String {
    let mut pairs: Vec<&(String, String)> = query
        .iter()
        .filter(|(k, _)| k != "sign" && k != "access_token")
        .collect();
    pairs.sort_by(|a, b| a.0.cmp(&b.0));
    let mut input = String::new();
    input.push_str(path);
    for (k, v) in pairs {
        input.push_str(k);
        input.push_str(v);
    }
    input.push_str(body);
    let mut mac = HmacSha256::new_from_slice(app_secret.as_bytes()).expect("hmac key");
    mac.update(input.as_bytes());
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
    pub access_token_expire_in: i64,
    pub refresh_token: String,
    pub refresh_token_expire_in: i64,
    pub granted_scopes: String,
    pub seller_name: String,
    pub seller_base_region: String,
}

fn parse_token_response(v: &Value) -> Result<TokenSet> {
    let data = v.get("data").ok_or_else(|| anyhow!("no data in token response: {v}"))?;
    let get_s = |k: &str| data.get(k).and_then(|x| x.as_str()).unwrap_or_default().to_string();
    let get_i = |k: &str| data.get(k).and_then(|x| x.as_i64()).unwrap_or_default();
    if get_s("access_token").is_empty() {
        return Err(anyhow!("token response missing access_token: {v}"));
    }
    Ok(TokenSet {
        access_token: get_s("access_token"),
        access_token_expire_in: get_i("access_token_expire_in"),
        refresh_token: get_s("refresh_token"),
        refresh_token_expire_in: get_i("refresh_token_expire_in"),
        granted_scopes: data
            .get("granted_scopes")
            .map(|s| s.to_string())
            .unwrap_or_default(),
        seller_name: get_s("seller_name"),
        seller_base_region: get_s("seller_base_region"),
    })
}

pub async fn exchange_auth_code(http: &reqwest::Client, app: &TikTokApp, auth_code: &str) -> Result<TokenSet> {
    let url = format!("{}/api/v2/token/get", app.auth_base_url.trim_end_matches('/'));
    let resp: Value = http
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
        .context("token/get response not json")?;
    parse_token_response(&resp)
}

pub async fn refresh_token(http: &reqwest::Client, app: &TikTokApp, refresh_token: &str) -> Result<TokenSet> {
    let url = format!("{}/api/v2/token/refresh", app.auth_base_url.trim_end_matches('/'));
    let resp: Value = http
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
        .context("token/refresh response not json")?;
    parse_token_response(&resp)
}

/// Signed Open API call. `query` must include app_key & timestamp; shop_cipher when shop-scoped.
pub async fn api_call(
    http: &reqwest::Client,
    app: &TikTokApp,
    access_token: &str,
    method: &str,
    path: &str,
    extra_query: &[(String, String)],
    body: Option<Value>,
) -> Result<Value> {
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
    if let Some(b) = body {
        req = req.header("content-type", "application/json").json(&b);
    }
    let resp = req.send().await.context("tiktok api request failed")?;
    let value: Value = resp.json().await.context("tiktok api response not json")?;
    let code = value.get("code").and_then(|c| c.as_i64()).unwrap_or(-1);
    if code != 0 {
        let msg = value.get("message").and_then(|m| m.as_str()).unwrap_or_default();
        return Err(anyhow!("tiktok api {path} code={code} message={msg} raw={value}"));
    }
    Ok(value.get("data").cloned().unwrap_or(Value::Null))
}

pub async fn get_authorized_shops(http: &reqwest::Client, app: &TikTokApp, access_token: &str) -> Result<Vec<Value>> {
    let data = api_call(http, app, access_token, "GET", "/authorization/202309/shops", &[], None).await?;
    Ok(data.get("shops").and_then(|s| s.as_array()).cloned().unwrap_or_default())
}

pub async fn search_products(
    http: &reqwest::Client,
    app: &TikTokApp,
    access_token: &str,
    shop_cipher: &str,
    page_token: &str,
) -> Result<Value> {
    let mut q = vec![("shop_cipher".to_string(), shop_cipher.to_string()), ("page_size".to_string(), "50".to_string())];
    if !page_token.is_empty() {
        q.push(("page_token".to_string(), page_token.to_string()));
    }
    api_call(http, app, access_token, "POST", "/product/202309/products/search", &q, Some(json!({}))).await
}

pub async fn search_orders(
    http: &reqwest::Client,
    app: &TikTokApp,
    access_token: &str,
    shop_cipher: &str,
    update_time_from: i64,
    page_token: &str,
) -> Result<Value> {
    let mut q = vec![("shop_cipher".to_string(), shop_cipher.to_string()), ("page_size".to_string(), "50".to_string())];
    if !page_token.is_empty() {
        q.push(("page_token".to_string(), page_token.to_string()));
    }
    let body = json!({
        "create_time_from": update_time_from,
        "sort_order": "ASC"
    });
    api_call(http, app, access_token, "POST", "/order/202309/orders/search", &q, Some(body)).await
}

pub async fn create_product(
    http: &reqwest::Client,
    app: &TikTokApp,
    access_token: &str,
    shop_cipher: &str,
    payload: Value,
) -> Result<Value> {
    let q = vec![("shop_cipher".to_string(), shop_cipher.to_string())];
    api_call(http, app, access_token, "POST", "/product/202309/products", &q, Some(payload)).await
}

#[cfg(test)]
mod tests {
    use super::*;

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
        // Known-vector check: HMAC-SHA256(key="secret", msg=path + sorted kv + body)
        let mut mac = HmacSha256::new_from_slice(b"secret").unwrap();
        mac.update(b"/product/202309/products/searchapp_keykb2{}");
        assert_eq!(s1, hex::encode(mac.finalize().into_bytes()));
    }
}
