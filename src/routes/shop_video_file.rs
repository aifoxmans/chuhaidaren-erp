use crate::{ai, error::{ApiError, ApiResult}, AppState};
use axum::{extract::{Path, State}, http::{header, HeaderMap}, response::Response};
use chrono::Utc;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
struct Ticket {
    tenant: Uuid,
    shop: Uuid,
    url: String,
    poster: bool,
    until: i64,
}

fn cdn_url(raw: &str) -> bool {
    let Ok(url) = Url::parse(raw) else { return false };
    let host = url.host_str().unwrap_or("");
    url.scheme() == "https" && url.username().is_empty() && url.password().is_none()
        && url.port_or_known_default() == Some(443)
        && ["tiktokcdn-us.com", "tiktokcdn.com", "tiktokcdn-eu.com", "ibyteimg.com", "byteimg.com",
            "ibytedtos.com", "ttcdn.com", "ttcdn-us.com"].iter().any(|&suffix|
            host == suffix || host.strip_suffix(suffix).is_some_and(|prefix| prefix.ends_with('.')))
}

pub(super) fn issue(secret: &str, tenant: Uuid, shop: Uuid, url: Option<&str>, poster: bool) -> Option<String> {
    let url = url.filter(|v| v.len() <= 3000 && cdn_url(v))?;
    let ticket = Ticket {tenant, shop, url:url.into(), poster, until:Utc::now().timestamp()+900};
    let payload = serde_json::to_string(&ticket).ok()?;
    let sealed = ai::encrypt_key(&format!("shop-video-cdn-v1:{secret}"), &payload);
    Some(format!("/api/analytics/shop-video-file/{sealed}"))
}

fn open(secret: &str, sealed: &str) -> Option<Ticket> {
    if sealed.len() > 7200 { return None; }
    let data = ai::decrypt_key(&format!("shop-video-cdn-v1:{secret}"), sealed)?;
    let ticket: Ticket = serde_json::from_str(&data).ok()?;
    (ticket.until > Utc::now().timestamp() && cdn_url(&ticket.url)).then_some(ticket)
}

pub async fn stream(State(s): State<AppState>, Path(sealed): Path<String>, headers: HeaderMap) -> ApiResult<Response> {
    let t = open(&s.config.jwt_secret, &sealed).ok_or_else(|| ApiError::unauthorized("播放链接已过期，请重新打开视频"))?;
    let proxy: Option<String> = sqlx::query_scalar(
        "SELECT a.proxy_enc FROM shops s JOIN platform_apps a ON a.id=s.platform_app_id
         WHERE s.tenant_id=$1 AND s.id=$2 AND s.status='authorized' AND a.status='active'"
    ).bind(t.tenant).bind(t.shop).fetch_optional(&s.pool).await?
        .ok_or_else(|| ApiError::not_found("店铺授权不可用"))?;
    let shop_client = match proxy.as_deref() {
        Some(p) => super::business_proxy::client_for(&s, Some(p))?,
        None => s.business_http.clone(),
    };
    let read = |client: reqwest::Client| {
        let mut req = client.get(&t.url);
        if let Some(range) = headers.get(header::RANGE) { req = req.header(header::RANGE, range); }
        super::playback::upstream_file(req, None, t.poster)
    };
    let (mut response, mime) = match read(shop_client).await {
        Ok(file) => file,
        // Use the deployment media egress first and fall back to direct access only without a shop override.
        Err(_) if proxy.is_none() => read(s.media_http.clone()).await?,
        Err(error) => return Err(error),
    };
    let mime = if t.poster || matches!(mime.as_str(),"video/webm"|"video/quicktime") {mime.as_str()} else {"video/mp4"};
    let h = response.headers_mut();
    h.insert(header::CONTENT_TYPE, mime.parse().map_err(|_| ApiError::bad("不支持的素材类型"))?);
    h.insert(header::CACHE_CONTROL, "private, max-age=60".parse().unwrap());
    h.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    h.insert(header::CONTENT_SECURITY_POLICY, "sandbox; default-src 'none'".parse().unwrap());
    h.insert("x-accel-buffering", "no".parse().unwrap());
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_official_cdn_urls_receive_scoped_tamper_checked_tickets() {
        let id = Uuid::nil();
        let link = issue("test", id, id, Some("https://p16.tiktokcdn-us.com/cover"), true).unwrap();
        let sealed = link.rsplit('/').next().unwrap();
        assert!(open("test",sealed).unwrap().poster);
        assert!(open("different",sealed).is_none());
        for url in ["https://nottiktokcdn-us.com/media","https://tiktokcdn-us.com.example.com/media","http://tiktokcdn.com/test","https://user@p16.tiktokcdn-us.com/"] {
            assert!(issue("test",id,id,Some(url),false).is_none());
        }
    }
}
