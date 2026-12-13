use super::studio::{public_media_request, video_type};
use crate::{
    ai::{decrypt_key, encrypt_key},
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    AppState,
};
use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, BlockEncryptMut, KeyInit};
use axum::{
    extract::{Path, State},
    Json,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{header, Client, Url};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;
use uuid::Uuid;

type Output = ApiResult<Json<Value>>;
// Fixed wire-format parameters used by the Bandianwa client in new-website.
const REQUEST_KEY: &[u8; 32] = b"52549111389893486934626385991325";
const RESPONSE_KEY: &[u8; 32] = b"96103715984234343991809655248827";
const PROVIDER: &str = "https://bandianwa.com/app-api";

#[derive(Deserialize)]
pub struct Account {
    mobile: String,
    password: String,
}

pub async fn account(
    State(s): State<AppState>,
    user: AuthUser,
    Path(tenant): Path<Uuid>,
) -> Output {
    user.require_platform_admin()?;
    let configured: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM reference_resolver_accounts WHERE tenant_id=$1)",
    )
    .bind(tenant)
    .fetch_one(&s.pool)
    .await?;
    Ok(ok(json!({"configured":configured})))
}

pub async fn save_account(
    State(s): State<AppState>,
    user: AuthUser,
    Path(tenant): Path<Uuid>,
    Json(input): Json<Account>,
) -> Output {
    user.require_platform_admin()?;
    let mobile = input.mobile.trim();
    let digits = mobile.strip_prefix('+').unwrap_or(mobile);
    if !(5..=20).contains(&digits.len())
        || !digits.bytes().all(|b| b.is_ascii_digit())
        || input.password.is_empty()
        || input.password.len() > 512
    {
        return Err(ApiError::bad("请填写有效的服务账号手机号和密码"));
    }
    sqlx::query("INSERT INTO reference_resolver_accounts(tenant_id,mobile_enc,password_enc) VALUES ($1,$2,$3)
        ON CONFLICT(tenant_id) DO UPDATE SET mobile_enc=excluded.mobile_enc,password_enc=excluded.password_enc")
        .bind(tenant).bind(encrypt_key(&s.config.jwt_secret,mobile)).bind(encrypt_key(&s.config.jwt_secret,&input.password))
        .execute(&s.pool).await?;
    Ok(ok(true))
}

pub async fn remove_account(
    State(s): State<AppState>,
    user: AuthUser,
    Path(tenant): Path<Uuid>,
) -> Output {
    user.require_platform_admin()?;
    sqlx::query("DELETE FROM reference_resolver_accounts WHERE tenant_id=$1")
        .bind(tenant)
        .execute(&s.pool)
        .await?;
    Ok(ok(true))
}

fn encode(payload: &Value) -> String {
    STANDARD.encode(
        ecb::Encryptor::<aes::Aes256>::new(REQUEST_KEY.into())
            .encrypt_padded_vec_mut::<Pkcs7>(payload.to_string().as_bytes()),
    )
}

fn decode(raw: &[u8]) -> Option<Value> {
    let text = std::str::from_utf8(raw).ok()?.trim();
    if let Ok(bytes) = STANDARD.decode(text) {
        if let Ok(plain) = ecb::Decryptor::<aes::Aes256>::new(RESPONSE_KEY.into())
            .decrypt_padded_vec_mut::<Pkcs7>(&bytes)
        {
            return serde_json::from_slice(&plain).ok();
        }
    }
    serde_json::from_str(text).ok()
}

async fn provider_post(
    http: &Client,
    base: &str,
    path: &str,
    payload: Value,
    token: Option<&str>,
) -> ApiResult<Value> {
    let failure = || ApiError::bad("原片解析服务暂不可用，请核对服务账号或稍后重试");
    let mut req = http
        .post(format!("{base}{path}"))
        .header(header::CONTENT_TYPE, "text/plain")
        .header(header::ACCEPT, "application/json, text/plain, */*")
        .header(header::USER_AGENT, "Mozilla/5.0")
        .header("tenant-id", "1")
        .header("x-api-encrypt", "true")
        .header(header::ORIGIN, "https://bandianwa.com")
        .header(
            header::REFERER,
            if token.is_some() {
                "https://bandianwa.com/app/watermark-removal"
            } else {
                "https://bandianwa.com/login"
            },
        )
        .timeout(Duration::from_secs(15));
    if let Some(token) = token {
        req = req.bearer_auth(token);
    }
    let mut res = req
        .body(encode(&payload))
        .send()
        .await
        .map_err(|_| failure())?
        .error_for_status()
        .map_err(|_| failure())?;
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| failure())? {
        if bytes.len() + chunk.len() > 256 * 1024 {
            return Err(failure());
        }
        bytes.extend_from_slice(&chunk);
    }
    let value = decode(&bytes).ok_or_else(failure)?;
    if value
        .get("code")
        .is_some_and(|code| code.as_i64() != Some(0) && code.as_str() != Some("0"))
    {
        return Err(failure());
    }
    Ok(value)
}

fn tiktok_page(raw: &str) -> Option<Url> {
    let mut u = Url::parse(raw).ok()?;
    if u.scheme() != "https"
        || !u.username().is_empty()
        || u.password().is_some()
        || u.port().is_some()
    {
        return None;
    }
    let parts: Vec<_> = u.path().trim_matches('/').split('/').collect();
    let id = |s: &str| (15..=25).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit());
    let short = |s: &str| {
        !s.is_empty()
            && s.len() <= 64
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    };
    let valid = match u.host_str()? {
        "www.tiktok.com" | "m.tiktok.com" | "tiktok.com" => match parts.as_slice() {
            ["player", "v1", s] | ["embed", "v2", s] | ["embed", s] | ["share", "video", s] => {
                id(s)
            }
            [handle, "video", s] => handle.starts_with('@') && id(s),
            ["t", s] => short(s),
            _ => false,
        },
        "vm.tiktok.com" | "vt.tiktok.com" => matches!(parts.as_slice(),[s] if short(s)),
        _ => false,
    };
    if !valid {
        return None;
    }
    u.set_query(None);
    u.set_fragment(None);
    Some(u)
}

// Keep download fields ahead of generic links. Providers also return media under
// platform-specific names, sometimes inside a JSON-encoded result string.
fn media_urls(value: &Value) -> Vec<Url> {
    const VIDEO_KEYS: &[&str] = &[
        "resource_url",
        "resourceUrl",
        "mediaUrl",
        "download_url",
        "downloadUrl",
        "video_url",
        "videoUrl",
        "play_url",
        "playUrl",
        "playAddr",
        "serverUrl",
        "fileUrl",
        "proxyUrl",
        "video",
        "url",
    ];
    fn visit(value: &Value, urls: &mut Vec<Url>, encoded: bool) {
        if urls.len() >= 16 {
            return;
        }
        match value {
            Value::String(raw) => {
                let raw = raw.trim();
                if !encoded && (raw.starts_with('{') || raw.starts_with('[')) {
                    if let Ok(inner) = serde_json::from_str(raw) {
                        visit(&inner, urls, true);
                    }
                    return;
                }
                let parsed = if raw.starts_with('/') {
                    Url::parse(PROVIDER).and_then(|base| base.join(raw))
                } else {
                    Url::parse(raw)
                };
                let Ok(mut u) = parsed else {
                    return;
                };
                if u.scheme() == "http" && u.set_scheme("https").is_err() {
                    return;
                }
                if u.scheme() != "https"
                    || u.host_str().is_none()
                    || !u.username().is_empty()
                    || u.password().is_some()
                    || u.port().is_some()
                    || tiktok_page(u.as_str()).is_some()
                {
                    return;
                }
                let path = u.path().to_ascii_lowercase();
                if [".jpeg", ".jpg", ".webp", ".png", ".avif", ".gif", ".mp3"]
                    .iter()
                    .any(|ext| path.ends_with(ext))
                {
                    return;
                }
                if !urls.contains(&u) {
                    urls.push(u);
                }
            }
            Value::Array(items) => {
                for item in items {
                    visit(item, urls, encoded);
                }
            }
            Value::Object(obj) => {
                let kind = obj
                    .get("mediaType")
                    .or_else(|| obj.get("media_type"))
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_ascii_lowercase();
                if kind.starts_with("image") || kind.starts_with("audio") || kind == "photo" {
                    return;
                }
                for key in VIDEO_KEYS {
                    if let Some(v) = obj.get(*key) {
                        visit(v, urls, encoded);
                    }
                }
                for (key, v) in obj {
                    let k = key.to_ascii_lowercase();
                    if VIDEO_KEYS.contains(&key.as_str())
                        || [
                            "cover",
                            "poster",
                            "preview",
                            "thumb",
                            "avatar",
                            "source_url",
                            "sourceurl",
                            "share",
                            "author",
                            "music",
                            "audio",
                            "image",
                        ]
                        .iter()
                        .any(|skip| k.contains(skip))
                    {
                        continue;
                    }
                    visit(v, urls, encoded);
                }
            }
            _ => {}
        }
    }
    let mut urls = Vec::new();
    visit(value, &mut urls, false);
    urls.sort_by_key(|url| {
        ![".mp4", ".mov", ".webm"]
            .iter()
            .any(|ext| url.path().to_ascii_lowercase().ends_with(ext))
    });
    urls
}

async fn verified_video(mut url: Url) -> ApiResult<String> {
    let invalid = || ApiError::bad("解析结果未提供可读取的视频原片");
    if url
        .host_str()
        .is_some_and(|host| host == "tokcdn.com" || host.ends_with(".tokcdn.com"))
        && url.path().to_ascii_lowercase().ends_with(".mp4")
    {
        return Ok(url.into());
    }
    for _ in 0..4 {
        let mut response = public_media_request(url.clone())
            .await?
            .header(header::RANGE, "bytes=0-1023")
            .timeout(Duration::from_secs(8))
            .send()
            .await
            .map_err(|_| invalid())?;
        if response.status().is_redirection() {
            url = response
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .and_then(|s| url.join(s).ok())
                .ok_or_else(invalid)?;
            continue;
        }
        if !response.status().is_success() {
            return Err(invalid());
        }
        let mut prefix = Vec::new();
        while prefix.len() < 32 {
            let Some(chunk) = response.chunk().await.map_err(|_| invalid())? else {
                break;
            };
            prefix.extend_from_slice(&chunk[..chunk.len().min(32 - prefix.len())]);
        }
        video_type(&prefix).map_err(|_| invalid())?;
        return Ok(url.into());
    }
    Err(invalid())
}

#[derive(Deserialize)]
pub struct Resolve {
    url: String,
}

pub async fn resolve(
    State(s): State<AppState>,
    user: AuthUser,
    Json(input): Json<Resolve>,
) -> Output {
    Ok(ok(json!({"url": resolve_for(&s, user.tenant_id, &input.url).await?})))
}

pub(super) async fn resolve_for(s: &AppState, tenant: uuid::Uuid, raw: &str) -> ApiResult<Option<String>> {
    let page = tiktok_page(raw)
        .ok_or_else(|| ApiError::bad("请选择 TikTok 视频播放页或作品详情页"))?;
    let stored: Option<(String, String)> = sqlx::query_as(
        "SELECT mobile_enc,password_enc FROM reference_resolver_accounts WHERE tenant_id=$1",
    )
    .bind(tenant)
    .fetch_optional(&s.pool)
    .await?;
    let Some((mobile, password)) = stored else {
        return Ok(None);
    };
    let decrypt = |enc: &str| {
        decrypt_key(&s.config.jwt_secret, enc)
            .ok_or_else(|| ApiError::internal("解析服务账号无法读取"))
    };
    let mobile = decrypt(&mobile)?;
    let password = decrypt(&password)?;
    let url = tokio::time::timeout(
        Duration::from_secs(35),
        extract(&s.media_http, PROVIDER, &mobile, &password, &page),
    )
    .await
    .map_err(|_| ApiError::bad("提取参考视频原片超时"))??;
    Ok(Some(url))
}

async fn extract(
    http: &Client,
    base: &str,
    mobile: &str,
    password: &str,
    page: &Url,
) -> ApiResult<String> {
    let login = provider_post(
        http,
        base,
        "/member/auth/login",
        json!({"mobile":mobile,"password":password}),
        None,
    )
    .await?;
    let token = login
        .pointer("/data/data/accessToken")
        .or_else(|| login.pointer("/data/accessToken"))
        .and_then(Value::as_str)
        .filter(|v| !v.is_empty())
        .ok_or_else(|| ApiError::bad("原片解析服务账号登录失败"))?;
    let result = provider_post(
        http,
        base,
        "/member/watermark/remove",
        json!({"url":page.as_str()}),
        Some(token),
    )
    .await?;
    let candidates = media_urls(&result);
    if candidates.is_empty() {
        return Err(ApiError::bad("解析服务没有返回视频原片"));
    }
    for candidate in candidates.into_iter().take(3) {
        if let Ok(url) = verified_video(candidate).await {
            return Ok(url);
        }
    }
    Err(ApiError::bad("解析到的原片链接暂时无法读取"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn matches_provider_wire_format() {
        assert_eq!(
            encode(&json!({"hello":"world"})),
            "WCwuEpSRxA2T35b7va088XgFDrh4rMDT8s/HMjledPA="
        );
        assert_eq!(
            decode(b"MPybAkW+hW2GC4owT/lqwBWUlzYaJqE3R3AlCdG988Y="),
            Some(json!({"code":0,"data":{"ok":true}}))
        );
        assert_eq!(decode(br#"{"code":4}"#), Some(json!({"code":4})));
    }
    #[tokio::test]
    async fn resolves_player_through_authenticated_provider() {
        use axum::{http::HeaderMap, routing::post, Router};
        const PAGE: &str = "https://www.tiktok.com/player/v1/7713404436013518093";
        const MP4: &str = "https://v16.tokcdn.com/path/7713404436013518093_original.mp4";
        let app = Router::new()
            .route(
                "/member/auth/login",
                post(|body: String| async move {
                    assert_eq!(
                        body,
                        encode(&json!({"mobile":"12345","password":"fixture"}))
                    );
                    Json(json!({"code":0,"data":{"data":{"accessToken":"fixture-token"}}}))
                }),
            )
            .route(
                "/member/watermark/remove",
                post(|headers: HeaderMap, body: String| async move {
                    assert_eq!(headers[header::AUTHORIZATION], "Bearer fixture-token");
                    assert_eq!(body, encode(&json!({"url":PAGE})));
                    Json(json!({"code":0,"data":{"medias":[{"media_type":"video","preview_url":"https://example.com/cover","resource_url":{"serverUrl":MP4}}]}}))
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let result = extract(
            &Client::builder().no_proxy().build().unwrap(),
            &base,
            "12345",
            "fixture",
            &Url::parse(PAGE).unwrap(),
        )
        .await;
        server.abort();
        assert_eq!(result.unwrap(), MP4);
    }

    #[test]
    fn separates_player_from_download() {
        let player = "https://www.tiktok.com/player/v1/7713404436013518093";
        let mp4 = "https://v16.tokcdn.com/path/7713404436013518093_original.mp4";
        assert_eq!(
            tiktok_page(&format!("{player}?autoplay=1"))
                .unwrap()
                .as_str(),
            player
        );
        assert!(tiktok_page(mp4).is_none());
        assert_eq!(
            media_urls(&json!({"data":{"url":player,"downloadUrl":mp4}}))
                .first()
                .unwrap()
                .as_str(),
            mp4
        );
        assert!(media_urls(
            &json!({"data":{"url":player,"cover":"https://example.com/image.jpg"}})
        )
        .is_empty());
        let wrapped=json!({"items":[{"cover":"https://example.com/thumbnail","sourceUrl":player,"noWaterMarkUrl":mp4}]}).to_string();
        assert_eq!(
            media_urls(&json!({"data":wrapped})),
            vec![Url::parse(mp4).unwrap()]
        );
    }
}
