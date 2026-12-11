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
            MediaOwner::PotentialWork(id)=>refreshed_poster(&s,t.tenant,&id.to_string(),&t.url,&client).await?,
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

#[derive(Serialize,Deserialize)]
struct StoredCover { tenant:Uuid, object:Uuid, until:i64 }

pub(super) fn stored_cover_link(secret:&str, tenant:Uuid, object:Uuid)->String {
    let ticket=StoredCover{tenant,object,until:Utc::now().timestamp()+86400};
    let sealed=ai::encrypt_key(&format!("potential-cover-storage-v1:{secret}"), &serde_json::to_string(&ticket).expect("serializable cover ticket"));
    format!("/api/trends/stored-covers/{sealed}")
}

pub async fn stored_cover(State(s):State<AppState>, Path(sealed):Path<String>)->ApiResult<Response>{
    let invalid=||ApiError::unauthorized("封面链接已过期，请刷新作品列表");
    if sealed.len()>1024 {return Err(invalid());}
    let plain=ai::decrypt_key(&format!("potential-cover-storage-v1:{}",s.config.jwt_secret),&sealed).ok_or_else(invalid)?;
    let ticket:StoredCover=serde_json::from_str(&plain).map_err(|_|invalid())?;
    if ticket.until<=Utc::now().timestamp(){return Err(invalid());}
    let read=async {
        let req=crate::media_store::preview_request(&s,ticket.tenant,ticket.object,None).await?;
        super::playback::upstream_file(req,None,true).await
    }.await;
    match read {
        Ok((mut res,mime))=>{
            let h=res.headers_mut();
            h.insert(header::CONTENT_TYPE,mime.parse().map_err(|_|ApiError::bad("封面格式无效"))?);
            h.insert(header::CACHE_CONTROL,"private, max-age=3600".parse().unwrap());
            h.insert(header::X_CONTENT_TYPE_OPTIONS,"nosniff".parse().unwrap());
            Ok(res)
        }
        Err(e)=>{
            if matches!(e.status,reqwest::StatusCode::NOT_FOUND|reqwest::StatusCode::GONE){
                sqlx::query("UPDATE trend_works SET cover_object_id=NULL,cover_retry_at=now(),cover_failures=0 WHERE tenant_id=$1 AND cover_object_id=$2")
                    .bind(ticket.tenant).bind(ticket.object).execute(&s.pool).await?;
            }
            Err(e)
        }
    }
}

pub(super) async fn fetch_potential_cover(s:&AppState,tenant:Uuid,id:&str,source:&str)->ApiResult<(Response,String)> {
    let client=super::business_proxy::active_client(s).await?;
    if cdn_url(source) {
        if let Ok(file)=super::playback::upstream_file(poster_headers(client.get(source)),None,true).await {
            return Ok(file);
        }
    }
    refreshed_poster(s,tenant,id,source,&client).await
}

fn poster_headers(req:reqwest::RequestBuilder)->reqwest::RequestBuilder {
    req.header("referer","https://www.tiktok.com/").header("user-agent","Mozilla/5.0")
        .timeout(std::time::Duration::from_secs(10))
}
async fn refreshed_poster(s:&AppState,tenant:Uuid,id:&str,previous:&str,client:&reqwest::Client)->ApiResult<(Response,String)> {
    let missing=||ApiError::not_found("作品封面暂不可用");
    let author: String=sqlx::query_scalar("SELECT author FROM trend_works WHERE tenant_id=$1 AND video_id=$2")
        .bind(tenant).bind(id.to_string()).fetch_optional(&s.pool).await?.ok_or_else(missing)?;
    if author.is_empty() || !author.bytes().all(|b|b.is_ascii_alphanumeric() || matches!(b,b'_'|b'.'|b'-')) {return Err(missing());}
    let url=format!("https://www.tiktok.com/@{author}/video/{id}");
    let body=poster_headers(client.get("https://www.tiktok.com/oembed").query(&[("url",url)])).send().await.map_err(|_|missing())?
        .error_for_status().map_err(|_|missing())?.json::<serde_json::Value>().await.map_err(|_|missing())?;
    let cover=body["thumbnail_url"].as_str().filter(|u|u.len()<=3000 && cdn_url(u)).ok_or_else(missing)?;
    let file=super::playback::upstream_file(poster_headers(client.get(cover)),None,true).await?;
    sqlx::query("UPDATE trend_works SET cover=$3 WHERE tenant_id=$1 AND video_id=$2 AND cover=$4").bind(tenant).bind(id).bind(cover).bind(previous).execute(&s.pool).await?;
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
