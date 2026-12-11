use crate::{
    ai::{decrypt_key, encrypt_key},
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    AppState,
};
use axum::{body::Bytes, extract::State, http::StatusCode, Json};
use chrono::{DateTime, Utc};
use reqwest::{Client, Method, Response, Url};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::FromRow;
use std::{collections::BTreeMap, time::Duration};
use uuid::Uuid;

const DEFAULT_BASE: &str = "https://s3-api.aiid.qzz.io";
const SINGLE_LIMIT: usize = 256 * 1024 * 1024;
const PART_SIZE: usize = 16 * 1024 * 1024;
const MAX_READ: i64 = 100 * 1024 * 1024;
type Output = ApiResult<Json<Value>>;
fn unavailable(msg: &str) -> ApiError {
    ApiError::new(StatusCode::SERVICE_UNAVAILABLE, msg)
}

pub fn client() -> anyhow::Result<Client> {
    Ok(Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .build()?)
}

#[derive(Deserialize)]
pub struct Settings {
    api_base: String,
    bucket: String,
    prefix: String,
    #[serde(default)]
    token: String,
}
impl Settings {
    fn env() -> Self {
        let var = |key: &str, fallback: &str| {
            std::env::var(key)
                .ok()
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| fallback.to_owned())
        };
        Self {
            api_base: var("S3_CENTER_API_BASE", DEFAULT_BASE),
            bucket: var("S3_CENTER_BUCKET", "assets"),
            prefix: var("S3_CENTER_PREFIX", "chuhaidaren-erp/"),
            token: var("S3_CENTER_TOKEN", ""),
        }
    }
    fn public(&self) -> Value {
        json!({"api_base":self.api_base,"bucket":self.bucket,"prefix":self.prefix,"configured":!self.token.is_empty()})
    }
    fn validate(&mut self) -> ApiResult<()> {
        let url =
            Url::parse(self.api_base.trim()).map_err(|_| ApiError::bad("控制 API 地址无效"))?;
        if !allowed_url(&url)
            || url.query().is_some()
            || url.fragment().is_some()
            || url.path() != "/"
        {
            return Err(ApiError::bad("请输入 S3 Center 的 HTTPS 控制 API 根地址"));
        }
        self.api_base = url.origin().ascii_serialization();
        let valid = |v: &str| {
            !v.is_empty()
                && v != "."
                && v != ".."
                && v.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        };
        self.prefix = self.prefix.trim().trim_end_matches('/').to_owned();
        if !valid(&self.bucket)
            || self.bucket.len() > 128
            || self.prefix.len() > 512
            || !self.prefix.split('/').all(valid)
        {
            return Err(ApiError::bad("请填写逻辑 Bucket 和已授权的相对对象前缀"));
        }
        self.prefix.push('/');
        if self.token.trim().is_empty() {
            return Err(unavailable("请先由平台管理员配置 S3 Center 存储"));
        }
        if self.token.len() > 8192
            || self
                .token
                .chars()
                .any(|c| c.is_control() || c.is_whitespace())
        {
            return Err(ApiError::bad("S3 Center Token 格式无效"));
        }
        Ok(())
    }
}
fn allowed_url(u: &Url) -> bool {
    (u.scheme() == "https"
        || (cfg!(debug_assertions) && u.scheme() == "http" && u.host_str() == Some("127.0.0.1")))
        && u.has_host()
        && u.username().is_empty()
        && u.password().is_none()
}
async fn settings(s: &AppState) -> ApiResult<Settings> {
    let row: Option<(String, String, String, String)> = sqlx::query_as(
        "SELECT api_base,bucket,prefix,token_enc FROM media_store_settings WHERE singleton",
    )
    .fetch_optional(&s.pool)
    .await?;
    match row {
        Some((api_base, bucket, prefix, key)) => Ok(Settings {
            api_base,
            bucket,
            prefix,
            token: decrypt_key(&s.config.jwt_secret, &key)
                .ok_or_else(|| unavailable("无法读取存储凭据，请重新配置"))?,
        }),
        None => Ok(Settings::env()),
    }
}
pub async fn require_configured(s: &AppState) -> ApiResult<()> {
    settings(s).await?.validate()
}

async fn candidate(s: &AppState, mut p: Settings) -> ApiResult<Settings> {
    if p.token.is_empty() {
        let old = settings(s).await?;
        if old.api_base.trim_end_matches('/') != p.api_base.trim().trim_end_matches('/') {
            return Err(ApiError::bad("更换控制 API 地址时请同时填写新 Token"));
        }
        p.token = old.token;
    }
    p.validate()?;
    Ok(p)
}
pub async fn get(State(s): State<AppState>, u: AuthUser) -> Output {
    u.require_platform_admin()?;
    Ok(ok(settings(&s).await?.public()))
}
pub async fn migration_status(State(s): State<AppState>, u: AuthUser) -> Output {
    u.require_platform_admin()?;
    let (videos, references): (i64, i64) = sqlx::query_as(
        "SELECT
        (SELECT count(*) FROM content_video_media WHERE media IS NOT NULL),
        (SELECT count(*) FROM studio_video_assets WHERE media IS NOT NULL)",
    )
    .fetch_one(&s.pool)
    .await?;
    Ok(ok(json!({"videos":videos,"references":references})))
}
pub async fn save(State(s): State<AppState>, u: AuthUser, Json(p): Json<Settings>) -> Output {
    u.require_platform_admin()?;
    let cfg = candidate(&s, p).await?;
    sqlx::query("INSERT INTO media_store_settings(api_base,bucket,prefix,token_enc) VALUES($1,$2,$3,$4)
        ON CONFLICT(singleton) DO UPDATE SET api_base=excluded.api_base,bucket=excluded.bucket,prefix=excluded.prefix,token_enc=excluded.token_enc")
        .bind(&cfg.api_base).bind(&cfg.bucket).bind(&cfg.prefix).bind(encrypt_key(&s.config.jwt_secret,&cfg.token)).execute(&s.pool).await?;
    Ok(ok(cfg.public()))
}

#[derive(Deserialize)]
struct Signed {
    method: String,
    url: String,
    headers: BTreeMap<String, Value>,
    expires_at: DateTime<Utc>,
}
impl Signed {
    fn request(&self, http: &Client, method: Method) -> ApiResult<reqwest::RequestBuilder> {
        let bad = || unavailable("S3 Center 返回了无效或已过期的传输授权");
        let url = Url::parse(&self.url).map_err(|_| bad())?;
        if !allowed_url(&url) || self.method != method.as_str() || self.expires_at <= Utc::now() {
            return Err(bad());
        }
        let mut r = http.request(method, url).timeout(Duration::from_secs(180));
        for (k, val) in &self.headers {
            let values: Vec<&str> = match val {
                Value::String(v) => vec![v],
                Value::Array(items) => items
                    .iter()
                    .map(|v| v.as_str().ok_or_else(bad))
                    .collect::<ApiResult<_>>()?,
                _ => return Err(bad()),
            };
            for v in values {
                r = r.header(k, v);
            }
        }
        Ok(r)
    }
}
fn upstream(status: StatusCode) -> ApiError {
    ApiError::new(
        match status.as_u16() {
            404 => StatusCode::NOT_FOUND,
            409 => StatusCode::CONFLICT,
            410 => StatusCode::GONE,
            _ => StatusCode::BAD_GATEWAY,
        },
        format!("S3 Center 存储请求失败（HTTP {}）", status.as_u16()),
    )
}
async fn control(
    http: &Client,
    c: &Settings,
    method: Method,
    path: &str,
    body: Option<&Value>,
    idem: Option<Uuid>,
) -> ApiResult<Value> {
    for attempt in 0..3 {
        let mut r = http
            .request(method.clone(), format!("{}{path}", c.api_base))
            .bearer_auth(&c.token)
            .timeout(Duration::from_secs(35));
        if let Some(key) = idem {
            r = r.header("Idempotency-Key", key.to_string());
        }
        if let Some(data) = body {
            r = r.json(data);
        }
        match r.send().await {
            Ok(resp) if resp.status() == StatusCode::NO_CONTENT => return Ok(Value::Null),
            Ok(resp) if resp.status().is_success() => {
                return resp
                    .json()
                    .await
                    .map_err(|_| unavailable("S3 Center 返回格式错误"))
            }
            Ok(resp)
                if attempt == 2
                    || !(resp.status().is_server_error()
                        || matches!(resp.status().as_u16(), 408 | 429)) =>
            {
                return Err(upstream(resp.status()))
            }
            Err(_) if attempt == 2 => return Err(unavailable("无法连接 S3 Center 控制服务")),
            _ => tokio::time::sleep(Duration::from_millis(200 * (attempt + 1))).await,
        }
    }
    unreachable!()
}
fn signed(v: &Value) -> ApiResult<Signed> {
    serde_json::from_value(v.clone()).map_err(|_| unavailable("S3 Center 未返回有效传输授权"))
}

#[derive(FromRow)]
struct Object {
    id: Uuid,
    bucket: String,
    object_key: String,
    byte_size: i64,
    mime: String,
    sha256: String,
    upload_key: Uuid,
    committed: bool,
}

async fn grant(http: &Client, c: &Settings, o: &Object, method: &str) -> ApiResult<Signed> {
    let r = control(
        http,
        c,
        Method::POST,
        "/v1/objects/presign",
        Some(&json!({"bucket":o.bucket,"key":o.object_key,"method":method})),
        None,
    )
    .await?;
    if r["bucket"] != o.bucket
        || r["key"] != o.object_key
        || r["size_bytes"].as_i64() != Some(o.byte_size)
    {
        return Err(unavailable("存储索引与素材记录不一致"));
    }
    signed(&r["request"])
}

async fn put(http: &Client, auth: &Signed, bytes: Bytes) -> ApiResult<Response> {
    for attempt in 0..3 {
        let result = auth
            .request(http, Method::PUT)?
            .body(bytes.clone())
            .send()
            .await;
        match result {
            Ok(r) if r.status().is_success() => return Ok(r),
            Ok(r)
                if attempt == 2
                    || !(r.status().is_server_error()
                        || matches!(r.status().as_u16(), 408 | 429)) =>
            {
                return Err(upstream(r.status()))
            }
            Err(_) if attempt == 2 => return Err(unavailable("素材上传至对象存储失败")),
            _ => tokio::time::sleep(Duration::from_millis(250 * (attempt + 1))).await,
        }
    }
    unreachable!()
}

async fn parts(
    http: &Client,
    c: &Settings,
    path: &str,
    bytes: Bytes,
    part_size: usize,
) -> ApiResult<Value> {
    let mut list = Vec::new();
    for (idx, start) in (0..bytes.len()).step_by(part_size).enumerate() {
        let number = idx + 1;
        let r = control(
            http,
            c,
            Method::POST,
            &format!("{path}/parts/presign"),
            Some(&json!({"part_number":number})),
            None,
        )
        .await?;
        if r["part_number"].as_u64() != Some(number as u64) {
            return Err(unavailable("对象存储分片编号错误"));
        }
        let resp = put(
            http,
            &signed(&r["request"])?,
            bytes.slice(start..(start + part_size).min(bytes.len())),
        )
        .await?;
        let tag = resp
            .headers()
            .get("etag")
            .and_then(|v| v.to_str().ok())
            .filter(|v| !v.is_empty())
            .ok_or_else(|| unavailable("上游未返回分片 ETag"))?;
        list.push(json!({"part_number":number,"etag":tag}));
    }
    Ok(json!({"parts":list}))
}

// The caller persists upload_key before issuing any network requests. A lost complete
// response is reconciled through the object index, never by aborting that session.
async fn transfer(
    http: &Client,
    c: &Settings,
    o: &Object,
    bytes: Bytes,
    limit: usize,
    part_size: usize,
) -> ApiResult<()> {
    let multi = bytes.len() > limit;
    let base = if multi {
        "/v1/multipart"
    } else {
        "/v1/uploads"
    };
    let declaration =
        json!({"bucket":o.bucket,"key":o.object_key,"size":o.byte_size,"content_type":o.mime});
    let r = match control(
        http,
        c,
        Method::POST,
        base,
        Some(&declaration),
        Some(o.upload_key),
    )
    .await
    {
        Ok(r) => r,
        Err(e) if matches!(e.status, StatusCode::CONFLICT | StatusCode::GONE) => {
            match grant(http, c, o, "GET").await {
                Ok(_) => return Ok(()),
                Err(missing) if missing.status == StatusCode::NOT_FOUND => return Err(e),
                Err(other) => return Err(other),
            }
        }
        Err(e) => return Err(e),
    };
    if r["declared_bytes"].as_i64() != Some(o.byte_size) {
        return Err(unavailable("上传会话声明大小不一致"));
    }
    let logical = format!("{}/{}", o.bucket, o.object_key);
    if r["status"] == "committed" && r["logical_key"] == logical {
        return Ok(());
    }
    let session = r["id"]
        .as_str()
        .filter(|v| {
            !v.is_empty()
                && v.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        })
        .ok_or_else(|| unavailable("上传会话编号无效"))?;
    let path = format!("{base}/{session}");
    let upload = if multi {
        parts(http, c, &path, bytes, part_size).await
    } else {
        match signed(&r["upload"]) {
            Ok(auth) => put(http, &auth, bytes).await.map(|_| Value::Null),
            Err(e) => Err(e),
        }
    };
    let completed = match upload {
        Ok(v) => v,
        Err(e) => {
            let abort = if multi { format!("{path}/abort") } else { path };
            let _ = control(http, c, Method::DELETE, &abort, None, None).await;
            return Err(e);
        }
    };
    let r = control(
        http,
        c,
        Method::POST,
        &format!("{path}/complete"),
        multi.then_some(&completed),
        None,
    )
    .await?;
    if r["status"] != "committed"
        || r["logical_key"] != logical
        || r["declared_bytes"].as_i64() != Some(o.byte_size)
    {
        return Err(unavailable("S3 Center 尚未确认素材的逻辑路径和大小"));
    }
    Ok(())
}

pub async fn store(s: &AppState, tenant: Uuid, mime: &str, bytes: Bytes) -> ApiResult<Uuid> {
    let mut c = settings(s).await?;
    c.validate()?;
    if bytes.is_empty() || bytes.len() as i64 > MAX_READ {
        return Err(ApiError::bad("素材大小应在 1 字节至 100 MB 之间"));
    }
    let digest = hex::encode(Sha256::digest(&bytes));
    let key = format!("{}{}/{}", c.prefix, tenant, Uuid::new_v4());
    // Commit the idempotency key independently so retries after a process restart reuse it.
    sqlx::query("INSERT INTO media_objects(tenant_id,bucket,object_key,mime,byte_size,sha256) VALUES($1,$2,$3,$4,$5,$6)
        ON CONFLICT(tenant_id,sha256,mime) DO NOTHING")
        .bind(tenant).bind(&c.bucket).bind(key).bind(mime).bind(bytes.len() as i64).bind(&digest).execute(&s.pool).await?;
    for attempt in 0..2 {
        let mut tx = s.pool.begin().await?;
        let o: Object = sqlx::query_as(
            "SELECT * FROM media_objects WHERE tenant_id=$1 AND sha256=$2 AND mime=$3 FOR UPDATE",
        )
        .bind(tenant)
        .bind(&digest)
        .bind(mime)
        .fetch_one(&mut *tx)
        .await?;
        if o.committed {
            let exists = match grant(&s.media_http, &c, &o, "HEAD").await {
                Err(e) if e.status == StatusCode::NOT_FOUND => false,
                Err(e) => return Err(e),
                Ok(auth) => {
                    let r = auth
                        .request(&s.media_http, Method::HEAD)?
                        .send()
                        .await
                        .map_err(|_| unavailable("无法校验存储对象"))?;
                    if !r.status().is_success() && r.status() != StatusCode::NOT_FOUND {
                        return Err(upstream(r.status()));
                    }
                    r.status().is_success()
                }
            };
            if !exists {
                let key = format!("{}{}/{}", c.prefix, tenant, Uuid::new_v4());
                sqlx::query("UPDATE media_objects SET bucket=$2,object_key=$3,upload_key=gen_random_uuid(),committed=false WHERE id=$1")
                .bind(o.id).bind(&c.bucket).bind(key).execute(&mut *tx).await?;
                tx.commit().await?;
                continue;
            }
        } else {
            match transfer(
                &s.media_http,
                &c,
                &o,
                bytes.clone(),
                SINGLE_LIMIT,
                PART_SIZE,
            )
            .await
            {
                Ok(()) => {}
                Err(e) if matches!(e.status, StatusCode::CONFLICT | StatusCode::GONE) => {
                    // The previous session terminated without a committed object. Start a new
                    // reservation on the next attempt only after recording its idempotency key.
                    sqlx::query(
                        "UPDATE media_objects SET upload_key=gen_random_uuid() WHERE id=$1",
                    )
                    .bind(o.id)
                    .execute(&mut *tx)
                    .await?;
                    tx.commit().await?;
                    if attempt == 0 {
                        continue;
                    }
                    return Err(ApiError::bad("上传会话已结束，请重试"));
                }
                Err(e) => return Err(e),
            }
            sqlx::query("UPDATE media_objects SET committed=true WHERE id=$1")
                .bind(o.id)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        return Ok(o.id);
    }
    Err(unavailable("存储对象已过期，请再次提交素材"))
}

/// Link suitable for gateways that can only issue plain GET requests.
pub async fn delivery_url(s: &AppState, tenant: Uuid, id: Uuid) -> ApiResult<Option<String>> {
    let obj:Object=sqlx::query_as("SELECT * FROM media_objects WHERE tenant_id=$1 AND id=$2 AND committed")
        .bind(tenant).bind(id).fetch_optional(&s.pool).await?.ok_or_else(||ApiError::not_found("找不到参考素材"))?;
    let auth=grant(&s.media_http,&settings(s).await?,&obj,"GET").await?;
    auth.request(&s.media_http,Method::GET)?;
    Ok(auth.headers.is_empty().then_some(auth.url))
}

async fn download(http: &Client, c: &Settings, o: &Object) -> ApiResult<Vec<u8>> {
    let auth = grant(http, c, o, "GET").await?;
    let mut resp = auth
        .request(http, Method::GET)?
        .send()
        .await
        .map_err(|_| unavailable("无法从对象存储读取素材"))?;
    if !resp.status().is_success() {
        return Err(upstream(resp.status()));
    }
    let mut data = Vec::new();
    if !(1..=MAX_READ).contains(&o.byte_size) {
        return Err(unavailable("素材大小超出读取范围"));
    }
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|_| unavailable("对象存储读取中断"))?
    {
        if data.len() + chunk.len() > o.byte_size as usize {
            return Err(unavailable("素材大小校验失败"));
        }
        data.extend_from_slice(&chunk);
    }
    if data.len() != o.byte_size as usize || hex::encode(Sha256::digest(&data)) != o.sha256 {
        return Err(unavailable("素材完整性校验失败"));
    }
    Ok(data)
}
pub async fn read(s: &AppState, id: Uuid) -> ApiResult<Vec<u8>> {
    let mut c = settings(s).await?;
    c.validate()?;
    let o: Object = sqlx::query_as("SELECT * FROM media_objects WHERE id=$1 AND committed")
        .bind(id)
        .fetch_one(&s.pool)
        .await?;
    download(&s.media_http, &c, &o).await
}

pub async fn preview_request(s: &AppState, tenant: Uuid, id: Uuid, range: Option<&reqwest::header::HeaderValue>) -> ApiResult<reqwest::RequestBuilder> {
    let mut c = settings(s).await?;
    c.validate()?;
    let object: Object = sqlx::query_as("SELECT * FROM media_objects WHERE id=$1 AND tenant_id=$2 AND committed")
        .bind(id).bind(tenant).fetch_optional(&s.pool).await?
        .ok_or_else(|| ApiError::not_found("找不到视频素材"))?;
    let signed = grant(&s.media_http, &c, &object, "GET").await?;
    let mut request = signed.request(&s.media_http, Method::GET)?;
    if let Some(range) = range {
        if !signed.headers.keys().any(|name| name.eq_ignore_ascii_case("range")) {
            request = request.header(reqwest::header::RANGE, range);
        }
    }
    Ok(request)
}
pub async fn test(State(s): State<AppState>, u: AuthUser, Json(p): Json<Settings>) -> Output {
    u.require_platform_admin()?;
    let c = candidate(&s, p).await?;
    let id = Uuid::new_v4();
    let bytes = Bytes::from_static(b"ERP S3 Center connectivity check");
    let o = Object {
        id,
        bucket: c.bucket.clone(),
        object_key: format!("{}checks/{id}", c.prefix),
        mime: "text/plain".into(),
        byte_size: bytes.len() as i64,
        sha256: hex::encode(Sha256::digest(&bytes)),
        upload_key: id,
        committed: false,
    };
    transfer(&s.media_http, &c, &o, bytes, SINGLE_LIMIT, PART_SIZE).await?;
    let verified = download(&s.media_http, &c, &o).await;
    control(
        &s.media_http,
        &c,
        Method::POST,
        "/v1/objects/delete",
        Some(&json!({"bucket":o.bucket,"key":o.object_key})),
        None,
    )
    .await
    .map_err(|_| unavailable("测试对象已上传，清理失败，请检查 objects:delete 权限"))?;
    verified?;
    Ok(ok(json!({"verified":true})))
}

pub async fn resolve(
    s: &AppState,
    object: Option<Uuid>,
    legacy: Option<Vec<u8>>,
) -> ApiResult<Vec<u8>> {
    match (object, legacy) {
        (Some(id), _) => read(s, id).await,
        (_, Some(bytes)) => Ok(bytes),
        _ => Err(ApiError::not_found("素材不存在")),
    }
}

// Backfill a single legacy blob at a time. The legacy value remains available
// until the committed object has been fetched again and its checksum verified.
async fn migrate_one(s: &AppState) -> ApiResult<bool> {
    let next:Option<(bool,String,Uuid,String)>=sqlx::query_as("SELECT * FROM (
      (SELECT true AS post, m.post_id::text AS ref,p.tenant_id,m.mime FROM content_video_media m JOIN content_posts p ON p.id=m.post_id WHERE m.media IS NOT NULL AND (m.retry_after IS NULL OR m.retry_after<=now()) LIMIT 1)
      UNION ALL (SELECT false,m.token,t.tenant_id,m.mime FROM studio_video_assets m JOIN ai_tasks t ON t.id=m.task_id WHERE m.media IS NOT NULL AND (m.retry_after IS NULL OR m.retry_after<=now()) LIMIT 1)
      ) AS candidates LIMIT 1").fetch_optional(&s.pool).await?;
    let Some((post, key, tenant, mime)) = next else {
        return Ok(false);
    };
    let (select, update) = if post {
        ("UPDATE content_video_media SET retry_after=now()+interval '10 minutes' WHERE post_id=$1::text::uuid AND media IS NOT NULL AND (retry_after IS NULL OR retry_after<=now()) RETURNING media",
         "UPDATE content_video_media SET object_id=$2,media=NULL,retry_after=NULL WHERE post_id=$1::text::uuid AND media IS NOT NULL")
    } else {
        ("UPDATE studio_video_assets SET retry_after=now()+interval '10 minutes' WHERE token=$1 AND media IS NOT NULL AND (retry_after IS NULL OR retry_after<=now()) RETURNING media",
         "UPDATE studio_video_assets SET object_id=$2,media=NULL,retry_after=NULL WHERE token=$1 AND media IS NOT NULL")
    };
    if let Some(data) = sqlx::query_scalar::<_, Vec<u8>>(select)
        .bind(&key)
        .fetch_optional(&s.pool)
        .await?
    {
        let id = store(s, tenant, &mime, Bytes::from(data)).await?;
        read(s, id).await?;
        sqlx::query(update)
            .bind(key)
            .bind(id)
            .execute(&s.pool)
            .await?;
    }
    Ok(true)
}
pub fn start_migration(s: AppState) {
    tokio::spawn(async move {
        loop {
            let delay = match settings(&s).await {
                Ok(c) if !c.token.is_empty() => match migrate_one(&s).await {
                    Ok(true) => 1,
                    Ok(false) => match crate::routes::materials::archive_next(&s).await {
                        Ok(true) => 1,
                        Ok(false) => 30,
                        Err(e) => {
                            tracing::warn!(status = e.status.as_u16(), "Studio video archival will retry");
                            5
                        }
                    },
                    Err(e) => {
                        tracing::warn!(
                            status = e.status.as_u16(),
                            "S3 Center media migration will retry"
                        );
                        60
                    }
                },
                _ => 60,
            };
            tokio::time::sleep(Duration::from_secs(delay)).await;
        }
    });
}

pub async fn migrate(s: &AppState) -> ApiResult<()> {
    settings(s).await?.validate()?;
    while migrate_one(s).await? {}
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        extract::{Path, State},
        http::HeaderMap,
        response::IntoResponse,
        routing::{delete, post, put},
        Router,
    };
    use std::sync::{Arc, Mutex};
    #[derive(Clone)]
    struct Fixture {
        base: String,
        fail: bool,
        seen: Arc<Mutex<Vec<String>>>,
    }
    async fn multipart(State(f): State<Fixture>, h: HeaderMap) -> Json<Value> {
        assert_eq!(h["Authorization"], "Bearer fake");
        assert!(h.contains_key("idempotency-key"));
        f.seen.lock().unwrap().push("create".into());
        Json(json!({"id":"mp_1","declared_bytes":5,"status":"url_issued"}))
    }
    async fn sign(State(f): State<Fixture>, Json(v): Json<Value>) -> Json<Value> {
        let part = v["part_number"].as_u64().unwrap();
        Json(
            json!({"part_number":part,"request":{"method":"PUT","url":format!("{}/up/{part}",f.base),
            "headers":{"x-signed":["a","b"]},"expires_at":"2099-01-01T00:00:00Z"}}),
        )
    }
    async fn part(
        State(f): State<Fixture>,
        Path(n): Path<u8>,
        h: HeaderMap,
        bytes: Bytes,
    ) -> axum::response::Response {
        assert!(!h.contains_key("authorization"));
        assert_eq!(h.get_all("x-signed").iter().count(), 2);
        f.seen
            .lock()
            .unwrap()
            .push(format!("{n}:{}", String::from_utf8_lossy(&bytes)));
        if f.fail {
            return StatusCode::FORBIDDEN.into_response();
        }
        ([("etag", format!("\"tag-{n}\""))], "").into_response()
    }
    async fn complete(State(f): State<Fixture>, Json(v): Json<Value>) -> Json<Value> {
        let parts = v["parts"].as_array().unwrap();
        assert_eq!(parts.len(), 3);
        for (i, p) in parts.iter().enumerate() {
            assert_eq!(p["part_number"], i + 1);
            assert_eq!(p["etag"], format!("\"tag-{}\"", i + 1));
        }
        f.seen.lock().unwrap().push("complete".into());
        Json(json!({"status":"committed","logical_key":"assets/erp/check","declared_bytes":5}))
    }
    #[tokio::test]
    async fn multipart_preserves_signatures_checks_etags_and_aborts_failed_parts() {
        for fail in [false, true] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let f = Fixture {
                base: format!("http://{}", listener.local_addr().unwrap()),
                fail,
                seen: Default::default(),
            };
            let app = Router::new()
                .route("/v1/multipart", post(multipart))
                .route("/v1/multipart/mp_1/parts/presign", post(sign))
                .route("/up/:n", put(part))
                .route("/v1/multipart/mp_1/complete", post(complete))
                .route(
                    "/v1/multipart/mp_1/abort",
                    delete(|State(f): State<Fixture>| async move {
                        f.seen.lock().unwrap().push("abort".into());
                        StatusCode::NO_CONTENT
                    }),
                )
                .with_state(f.clone());
            let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
            let c = Settings {
                api_base: f.base.clone(),
                bucket: "assets".into(),
                prefix: "erp/".into(),
                token: "fake".into(),
            };
            let o = Object {
                id: Uuid::new_v4(),
                bucket: c.bucket.clone(),
                object_key: "erp/check".into(),
                sha256: String::new(),
                mime: "text/plain".into(),
                byte_size: 5,
                upload_key: Uuid::new_v4(),
                committed: false,
            };
            let result = transfer(
                &client().unwrap(),
                &c,
                &o,
                Bytes::from_static(b"abcde"),
                4,
                2,
            )
            .await;
            assert_eq!(result.is_err(), fail);
            let expected = if fail {
                vec!["create", "1:ab", "abort"]
            } else {
                vec!["create", "1:ab", "2:cd", "3:e", "complete"]
            };
            assert_eq!(*f.seen.lock().unwrap(), expected);
            server.abort();
        }
    }
}
