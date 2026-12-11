use crate::{ai, error::{ApiError, ApiResult}, AppState};
use axum::{extract::{Path, State}, http::{header, HeaderMap}, response::Response};
use chrono::Utc;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum MediaOwner {
    Shop(Uuid),
    BusinessAccount(Uuid),
    PotentialWork(u64),
}

#[derive(Serialize, Deserialize)]
struct Ticket {
    tenant: Uuid,
    #[serde(flatten)]
    owner: MediaOwner,
    url: String,
    poster: bool,
    until: i64,
}

pub(super) fn cdn_url(raw: &str) -> bool {
    let Ok(url) = Url::parse(raw) else { return false };
    let host = url.host_str().unwrap_or("");
    url.scheme() == "https" && url.username().is_empty() && url.password().is_none()
        && url.port_or_known_default() == Some(443)
        && ["tiktokcdn-us.com", "tiktokcdn.com", "tiktokcdn-eu.com", "ibyteimg.com", "byteimg.com",
            "ibytedtos.com", "ttcdn.com", "ttcdn-us.com"].iter().any(|&suffix|
            host == suffix || host.strip_suffix(suffix).is_some_and(|prefix| prefix.ends_with('.')))
}

pub(super) fn issue(secret: &str, tenant: Uuid, owner: MediaOwner, url: Option<&str>, poster: bool) -> Option<String> {
    let path = match owner {
        MediaOwner::Shop(_) => "/api/analytics/shop-video-file",
        MediaOwner::BusinessAccount(_) if poster => "/api/business/video-cover",
        MediaOwner::PotentialWork(_) if poster => "/api/trends/covers",
        MediaOwner::BusinessAccount(_) | MediaOwner::PotentialWork(_) => return None,
    };
    let url = url.filter(|v| v.len() <= 3000 && cdn_url(v))?;
    let ticket = Ticket {tenant, owner, url:url.into(), poster, until:Utc::now().timestamp()+900};
    let payload = serde_json::to_string(&ticket).ok()?;
    let sealed = ai::encrypt_key(&format!("shop-video-cdn-v1:{secret}"), &payload);
    Some(format!("{path}/{sealed}"))
}

fn open(secret: &str, sealed: &str) -> Option<Ticket> {
    if sealed.len() > 7200 { return None; }
    let data = ai::decrypt_key(&format!("shop-video-cdn-v1:{secret}"), sealed)?;
    let ticket: Ticket = serde_json::from_str(&data).ok()?;
    (ticket.until > Utc::now().timestamp() && cdn_url(&ticket.url)).then_some(ticket)
}

pub async fn stream(State(s): State<AppState>, Path(sealed): Path<String>, headers: HeaderMap) -> ApiResult<Response> {
    let t = open(&s.config.jwt_secret, &sealed).ok_or_else(|| ApiError::unauthorized("播放链接已过期，请重新打开视频"))?;
    let (client, allow_direct_retry) = match t.owner {
        MediaOwner::BusinessAccount(id) => {
            let account = super::business::account(&s, t.tenant, id).await?;
            account.check("video.list")?;
            (account.client, false)
        }
        MediaOwner::PotentialWork(_) if t.poster => (super::business_proxy::active_client(&s).await?,false),
        MediaOwner::PotentialWork(_) => return Err(ApiError::bad("无效的封面链接")),
        MediaOwner::Shop(id) => shop_client(&s, t.tenant, id).await?,
    };
    let read = |client: reqwest::Client| {
        let mut req = client.get(&t.url);
        if matches!(t.owner,MediaOwner::PotentialWork(_)){req=poster_headers(req);}
        if let Some(range) = headers.get(header::RANGE) { req = req.header(header::RANGE, range); }
        super::playback::upstream_file(req, None, t.poster)
    };
    let (mut response, mime) = match read(client.clone()).await {
        Ok(file) => file,
        Err(_) if allow_direct_retry => read(s.media_http.clone()).await?,
        Err(error) => match t.owner {
            MediaOwner::PotentialWork(id)=>refreshed_poster(&s,t.tenant,&id.to_string(),&t.url,&client,false).await?,
            _=>return Err(error),
        },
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

pub(super) async fn fetch_potential_cover(s:&AppState,tenant:Uuid,id:&str,source:&str)->ApiResult<(Response,String)> {
    let client=super::business_proxy::active_client(s).await?;
    if cdn_url(source) {
        if let Ok(file)=super::playback::upstream_file(poster_headers(client.get(source)),None,true).await {
            return Ok(file);
        }
    }
    refreshed_poster(s,tenant,id,source,&client,true).await
}

fn poster_headers(req:reqwest::RequestBuilder)->reqwest::RequestBuilder {
    req.header("referer","https://www.tiktok.com/").header("user-agent","Mozilla/5.0")
        .timeout(std::time::Duration::from_secs(10))
}
const MAX_DETAIL_PAGE_BYTES: usize = 2 * 1024 * 1024;

async fn metadata(request: reqwest::RequestBuilder, limit: usize) -> Option<Vec<u8>> {
    let mut response = poster_headers(request).send().await.ok()?.error_for_status().ok()?;
    if response.content_length().is_some_and(|n| n > limit as u64) {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if chunk.len() > limit - bytes.len() {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    Some(bytes)
}

fn official_cover(value: &serde_json::Value) -> Option<String> {
    value.as_str().filter(|u| u.len() <= 3000 && cdn_url(u)).map(str::to_owned)
}

fn public_detail_cover(html: &[u8], video_id: &str) -> Option<String> {
    let html = std::str::from_utf8(html).ok()?;
    let (_, tag) = html.split_once(r#"id="__UNIVERSAL_DATA_FOR_REHYDRATION__""#)?;
    let (_, content) = tag.split_once('>')?;
    let (json, _) = content.split_once("</script>")?;
    let data: serde_json::Value = serde_json::from_str(json).ok()?;
    let item = data.pointer("/__DEFAULT_SCOPE__/webapp.video-detail/itemInfo/itemStruct")?;
    if item["id"].as_str() != Some(video_id) {
        return None;
    }
    official_cover(&item["video"]["cover"])
}

async fn refreshed_poster(
    s: &AppState, tenant: Uuid, id: &str, previous: &str, client: &reqwest::Client,
    include_public_page: bool,
) -> ApiResult<(Response, String)> {
    let missing = || ApiError::not_found("作品封面暂不可用");
    let author: String = sqlx::query_scalar("SELECT author FROM trend_works WHERE tenant_id=$1 AND video_id=$2")
        .bind(tenant).bind(id).fetch_optional(&s.pool).await?.ok_or_else(missing)?;
    if id.parse::<u64>().is_err() || author.is_empty() ||
        !author.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-')) {
        return Err(missing());
    }
    let url = format!("https://www.tiktok.com/@{author}/video/{id}");
    let embed = client.get("https://www.tiktok.com/oembed").query(&[("url", &url)]);
    let thumbnail = metadata(embed, 64 * 1024).await
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
        .and_then(|v| official_cover(&v["thumbnail_url"]));
    let download = |cover: &str| super::playback::upstream_file(poster_headers(client.get(cover)), None, true);
    let mut found = None;
    if let Some(cover) = thumbnail {
        if let Ok(file) = download(&cover).await {
            found = Some((cover, file));
        }
    }
    let (cover, file) = match found {
        Some(result) => result,
        None if include_public_page => {
            let page = metadata(client.get(&url), MAX_DETAIL_PAGE_BYTES).await.ok_or_else(missing)?;
            let cover = public_detail_cover(&page, id).ok_or_else(missing)?;
            let file = download(&cover).await?;
            (cover, file)
        }
        None => return Err(missing()),
    };
    sqlx::query("UPDATE trend_works SET cover=$3 WHERE tenant_id=$1 AND video_id=$2 AND cover=$4")
        .bind(tenant).bind(id).bind(cover).bind(previous).execute(&s.pool).await?;
    Ok(file)
}
async fn shop_client(s: &AppState, tenant: Uuid, id: Uuid) -> ApiResult<(reqwest::Client, bool)> {
    let proxy: Option<String> = sqlx::query_scalar(
        "SELECT a.proxy_enc FROM shops s JOIN platform_apps a ON a.id=s.platform_app_id
         WHERE s.tenant_id=$1 AND s.id=$2 AND s.status='authorized' AND a.status='active'"
    ).bind(tenant).bind(id).fetch_optional(&s.pool).await?
        .ok_or_else(|| ApiError::not_found("店铺授权不可用"))?;
    let client = super::business_proxy::client_for(s, proxy.as_deref())?;
    Ok((client, proxy.is_none()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_page_cover_matches_the_requested_work_and_official_host() {
        let page = br#"<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">{"__DEFAULT_SCOPE__":{"webapp.video-detail":{"itemInfo":{"itemStruct":{"id":"123","video":{"cover":"https://p16.tiktokcdn.com/image"}}}}}}</script>"#;
        assert_eq!(public_detail_cover(page, "123").as_deref(), Some("https://p16.tiktokcdn.com/image"));
        assert!(public_detail_cover(page, "456").is_none());
        let invalid = String::from_utf8_lossy(page).replace("tiktokcdn.com", "example.org");
        assert!(public_detail_cover(invalid.as_bytes(), "123").is_none());
        assert!(public_detail_cover(b"<html>unavailable</html>", "123").is_none());
    }

    #[test]
    fn only_official_cdn_urls_receive_scoped_tamper_checked_tickets() {
        let id = Uuid::nil();
        let link = issue("test", id, MediaOwner::Shop(id), Some("https://p16.tiktokcdn-us.com/cover"), true).unwrap();
        let sealed = link.rsplit('/').next().unwrap();
        assert!(open("test",sealed).unwrap().poster);
        assert!(open("different",sealed).is_none());
        let record = serde_json::to_value(open("test",sealed).unwrap()).unwrap();
        assert_eq!(record["shop"], id.to_string());
        let account = MediaOwner::BusinessAccount(id);
        let cover = Some("https://p19-common-sign.tiktokcdn-us.com/cover");
        assert!(issue("test", id, account, cover, false).is_none());
        let link = issue("test", id, account, cover, true).unwrap();
        assert!(link.starts_with("/api/business/video-cover/"));
        let ticket = open("test",link.rsplit('/').next().unwrap()).unwrap();
        assert!(matches!(ticket.owner, MediaOwner::BusinessAccount(a) if a == id));
        for url in ["https://nottiktokcdn-us.com/media","https://tiktokcdn-us.com.example.com/media","http://tiktokcdn.com/test","https://user@p16.tiktokcdn-us.com/"] {
            assert!(issue("test",id,MediaOwner::Shop(id),Some(url),false).is_none());
        }
    }
}
