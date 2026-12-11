use crate::{
    ai,
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    media_store, AppState,
};
use axum::{
    body::{Body, Bytes},
    extract::{Path, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use chrono::Utc;
use futures_util::stream;
use hmac::{Hmac, Mac};
use serde_json::{json, Value};
use sha2::Sha256;
use std::time::Duration;
use uuid::Uuid;

const TTL: i64 = 3600;
const COOKIE: &str = "studio_play";

fn signature(s: &AppState, path: &str, tenant: Uuid, expiry: i64) -> Hmac<Sha256> {
    let mut mac = Hmac::<Sha256>::new_from_slice(s.config.jwt_secret.as_bytes()).expect("HMAC key");
    mac.update(format!("studio-playback-v1\n{path}\n{tenant}\n{expiry}").as_bytes());
    mac
}

// A native video element cannot set the ERP Bearer header. Give it a short-lived
// HttpOnly cookie scoped to this one media path, never the user's login token.
pub async fn authorize(
    State(s): State<AppState>,
    user: AuthUser,
    Path((kind, id)): Path<(String, Uuid)>,
) -> ApiResult<Response> {
    let path = format!("/api/studio/play/{kind}/{id}");
    let mut direct = None;
    let mut prefer_archive = false;
    let proxy = match kind.as_str() {
        "archive" => {
            let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM content_video_media m JOIN content_posts p ON p.id=m.post_id WHERE m.post_id=$1 AND p.tenant_id=$2)")
                .bind(id).bind(user.tenant_id).fetch_one(&s.pool).await?;
            if !exists {
                return Err(ApiError::not_found("该记录没有归档视频"));
            }
            true
        }
        "generation" => {
            let (remote, url, result, stored): (Option<String>,Option<String>,Option<Value>,bool) = sqlx::query_as(
                "SELECT gateway_task_id,result_url,CASE WHEN result_url IS NULL THEN result_json END,media_object_id IS NOT NULL FROM ai_tasks WHERE id=$1 AND tenant_id=$2 AND kind='video' AND status IN ('completed','succeeded')"
            ).bind(id).bind(user.tenant_id).fetch_optional(&s.pool).await?
                .ok_or_else(|| ApiError::not_found("找不到已完成的视频"))?;
            direct = url.or_else(|| result.as_ref().and_then(ai::extract_result_url));
            prefer_archive = stored;
            if !stored && remote.is_none() && direct.is_none() {
                return Err(ApiError::not_found("该任务没有可播放的视频地址"));
            }
            stored || remote.is_some()
        }
        _ => return Err(ApiError::not_found("无效的视频来源")),
    };
    let mut response =
        ok(json!({"url":proxy.then_some(&path),"result_url":direct,"prefer_archive":prefer_archive})).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, "private, no-store".parse().unwrap());
    if proxy {
        let expiry = Utc::now().timestamp() + TTL;
        let sig = hex::encode(
            signature(&s, &path, user.tenant_id, expiry)
                .finalize()
                .into_bytes(),
        );
        let secure = if s.config.public_base_url.starts_with("https://") {
            "; Secure"
        } else {
            ""
        };
        let cookie = format!("{COOKIE}={}.{expiry}.{sig}; Path={path}; Max-Age={TTL}; HttpOnly; SameSite=Strict{secure}",user.tenant_id);
        response
            .headers_mut()
            .insert(header::SET_COOKIE, cookie.parse().unwrap());
    }
    Ok(response)
}

fn playback_tenant(s: &AppState, headers: &HeaderMap, path: &str) -> Option<Uuid> {
    let value = headers
        .get(header::COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .filter_map(|c| c.trim().split_once('='))
        .find(|(k, _)| *k == COOKIE)?
        .1;
    let mut parts = value.split('.');
    let tenant = parts.next()?.parse().ok()?;
    let expiry = parts.next()?.parse().ok()?;
    let sig = hex::decode(parts.next()?).ok()?;
    if parts.next().is_some() || expiry <= Utc::now().timestamp() {
        return None;
    }
    signature(s, path, tenant, expiry).verify_slice(&sig).ok()?;
    Some(tenant)
}

fn byte_range(spec: &str, len: usize) -> Option<std::ops::Range<usize>> {
    let (start, end) = spec.strip_prefix("bytes=")?.split_once('-')?;
    if len == 0 {
        return None;
    }
    if start.is_empty() {
        let size = end.parse::<usize>().ok()?;
        return (size > 0).then(|| len.saturating_sub(size)..len);
    }
    let start = start.parse::<usize>().ok()?;
    let end = if end.is_empty() {
        len
    } else {
        end.parse::<usize>().ok()?.saturating_add(1).min(len)
    };
    (start < end).then_some(start..end)
}

fn legacy_video(bytes: Vec<u8>, range: Option<&str>) -> Response {
    let bytes = Bytes::from(bytes);
    let len = bytes.len();
    let mut response = Response::builder().header(header::ACCEPT_RANGES, "bytes");
    let data = if let Some(spec) = range {
        let Some(r) = byte_range(spec, len) else {
            return response
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{len}"))
                .body(Body::empty())
                .unwrap();
        };
        response = response.status(StatusCode::PARTIAL_CONTENT).header(
            header::CONTENT_RANGE,
            format!("bytes {}-{}/{len}", r.start, r.end - 1),
        );
        bytes.slice(r)
    } else {
        bytes
    };
    response
        .header(header::CONTENT_LENGTH, data.len())
        .body(Body::from(data))
        .unwrap()
}

pub(super) async fn upstream_media(request: reqwest::RequestBuilder, stored_mime: Option<&str>) -> ApiResult<(Response, String)> {
    upstream_file(request, stored_mime, false).await
}

pub(super) async fn upstream_file(request: reqwest::RequestBuilder, stored_mime: Option<&str>, poster: bool) -> ApiResult<(Response, String)> {
    let upstream = tokio::time::timeout(Duration::from_secs(15), request.send())
        .await
        .map_err(|_| ApiError::bad("视频来源响应超时"))?
        .map_err(|_| ApiError::bad("无法连接视频来源"))?;
    let status = upstream.status();
    if poster && matches!(status,StatusCode::NOT_FOUND|StatusCode::GONE){
        return Err(ApiError::not_found("封面来源已失效"));
    }
    if !matches!(
        status,
        StatusCode::OK | StatusCode::PARTIAL_CONTENT | StatusCode::RANGE_NOT_SATISFIABLE
    ) {
        return Err(ApiError::bad(format!("视频来源暂不可用（HTTP {status}）")));
    }
    let mime = upstream
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let supported = if poster {
        matches!(mime.as_str(), "image/jpeg" | "image/png" | "image/webp" | "image/avif" | "image/gif")
    } else {
        stored_mime == Some(mime.as_str()) || mime.starts_with("video/") || mime.is_empty()
            || mime == "application/octet-stream" || mime == "binary/octet-stream"
    };
    if status.is_success() && !supported {
        return Err(ApiError::bad("视频来源没有返回可播放的文件"));
    }
    let mut builder = Response::builder().status(status);
    for name in [
        header::CONTENT_LENGTH,
        header::CONTENT_RANGE,
        header::ACCEPT_RANGES,
    ] {
        if let Some(v) = upstream.headers().get(&name) {
            builder = builder.header(name, v);
        }
    }
    let body = stream::try_unfold(upstream, |mut response| async move {
        let chunk = tokio::time::timeout(Duration::from_secs(30), response.chunk())
            .await
            .map_err(|_| std::io::Error::other("video read timed out"))?
            .map_err(|_| std::io::Error::other("video transfer interrupted"))?;
        Ok::<_, std::io::Error>(chunk.map(|chunk| (chunk, response)))
    });
    Ok((builder.body(Body::from_stream(body)).unwrap(), mime))
}

pub async fn play(
    State(s): State<AppState>,
    Path((kind, id)): Path<(String, Uuid)>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let path = format!("/api/studio/play/{kind}/{id}");
    let tenant = playback_tenant(&s, &headers, &path)
        .ok_or_else(|| ApiError::unauthorized("播放授权已过期，请重新加载视频"))?;
    let range = headers.get(header::RANGE);
    let (mut response, mime) = match kind.as_str() {
        "archive" => {
            let (mime,object,legacy): (String,Option<Uuid>,Option<Vec<u8>>) = sqlx::query_as(
                "SELECT m.mime,m.object_id,m.media FROM content_video_media m JOIN content_posts p ON p.id=m.post_id WHERE p.id=$1 AND p.tenant_id=$2"
            ).bind(id).bind(tenant).fetch_optional(&s.pool).await?.ok_or_else(|| ApiError::not_found("该记录没有归档视频"))?;
            let response = if let Some(object) = object {
                upstream_media(media_store::preview_request(&s, tenant, object, range).await?, Some(&mime))
                    .await?
                    .0
            } else {
                legacy_video(
                    legacy.ok_or_else(|| ApiError::not_found("找不到视频文件"))?,
                    range.and_then(|v| v.to_str().ok()),
                )
            };
            (response, mime)
        }
        "generation" => {
            let stored = super::materials::generation_object(&s, tenant, id).await?;
            let request = if let Some(object) = stored {
                media_store::preview_request(&s, tenant, object, range).await?
            } else {
                let mut req = super::studio::gateway_video_request(&s, tenant, id).await?;
                if let Some(range) = range { req = req.header(header::RANGE, range); }
                req
            };
            upstream_media(request, None).await?
        }
        _ => return Err(ApiError::not_found("无效的视频来源")),
    };
    let mime = match mime.as_str() {
        "video/webm" => "video/webm",
        "video/quicktime" => "video/quicktime",
        _ => "video/mp4",
    };
    let h = response.headers_mut();
    h.insert(header::CONTENT_TYPE, mime.parse().unwrap());
    h.insert(header::CACHE_CONTROL, "private, no-store".parse().unwrap());
    h.insert("x-accel-buffering", "no".parse().unwrap());
    h.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        "sandbox; default-src 'none'".parse().unwrap(),
    );
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::byte_range;

    #[test]
    fn legacy_video_supports_seeking_and_suffix_requests() {
        assert_eq!(byte_range("bytes=4-7", 16), Some(4..8));
        assert_eq!(byte_range("bytes=8-", 16), Some(8..16));
        assert_eq!(byte_range("bytes=-5", 16), Some(11..16));
        assert_eq!(byte_range("bytes=4-99", 16), Some(4..16));
        assert_eq!(byte_range("bytes=16-", 16), None);
        assert_eq!(byte_range("bytes=0-1,3-4", 16), None);
    }
}
