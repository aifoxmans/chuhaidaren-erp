use super::{playback, studio};
use crate::{
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    media_store, AppState,
};
use axum::{
    body::Body,
    extract::{Multipart, Path, State},
    http::{header, HeaderMap, Method},
    response::Response,
    Json,
};
use chrono::{Duration, Utc};
use hmac::{Hmac, Mac};
use serde_json::{json, Value};
use sha2::Sha256;
use uuid::Uuid;

type Output = ApiResult<Json<Value>>;

pub(super) async fn generation_object(
    s: &AppState,
    tenant: Uuid,
    id: Uuid,
) -> ApiResult<Option<Uuid>> {
    Ok(sqlx::query_scalar("SELECT media_object_id FROM ai_tasks WHERE tenant_id=$1 AND id=$2 AND media_object_id IS NOT NULL")
        .bind(tenant).bind(id).fetch_optional(&s.pool).await?)
}

async fn archive_generation(s: &AppState, tenant: Uuid, id: Uuid) -> ApiResult<Uuid> {
    if let Some(object) = generation_object(s, tenant, id).await? {
        return Ok(object);
    }
    media_store::require_configured(s).await?;
    let archived: Option<Uuid> = sqlx::query_scalar("SELECT m.post_id FROM content_posts p JOIN content_video_media m ON m.post_id=p.id
        WHERE p.tenant_id=$1 AND p.payload->>'ai_task_id'=$2 ORDER BY m.object_id NULLS LAST,p.created_at LIMIT 1")
        .bind(tenant).bind(id.to_string()).fetch_optional(&s.pool).await?;
    let object = match archived {
        Some(post) => post_object(s, tenant, post).await?,
        None => {
            let bytes = studio::download_generation(s, tenant, id).await?;
            media_store::store(s, tenant, studio::video_type(&bytes)?, bytes.into()).await?
        }
    };
    Ok(sqlx::query_scalar(
        "UPDATE ai_tasks SET media_object_id=COALESCE(media_object_id,$3), archive_retry_at=NULL
        WHERE tenant_id=$1 AND id=$2 RETURNING media_object_id",
    )
    .bind(tenant)
    .bind(id)
    .bind(object)
    .fetch_one(&s.pool)
    .await?)
}

async fn post_object(s: &AppState, tenant: Uuid, post: Uuid) -> ApiResult<Uuid> {
    let (stored,mime,legacy): (Option<Uuid>,String,Option<Vec<u8>>) = sqlx::query_as(
        "SELECT m.object_id,m.mime,m.media FROM content_video_media m JOIN content_posts p ON p.id=m.post_id
         WHERE p.tenant_id=$1 AND p.id=$2")
        .bind(tenant).bind(post).fetch_optional(&s.pool).await?.ok_or_else(||ApiError::not_found("该作品没有归档原片"))?;
    if let Some(id) = stored {
        return Ok(id);
    }
    let bytes = legacy.ok_or_else(|| ApiError::not_found("找不到历史原片"))?;
    let id = media_store::store(s, tenant, &mime, bytes.into()).await?;
    // Match the migration worker's integrity check before retiring the legacy copy.
    media_store::read(s, id).await?;
    sqlx::query("UPDATE content_video_media SET object_id=$2,media=NULL,retry_after=NULL WHERE post_id=$1 AND object_id IS NULL")
        .bind(post).bind(id).execute(&s.pool).await?;
    Ok(id)
}

pub async fn archive_next(s: &AppState) -> ApiResult<bool> {
    let task: Option<(Uuid, Uuid)> = sqlx::query_as("UPDATE ai_tasks SET archive_retry_at=now()+interval '15 minutes'
        WHERE id=(SELECT id FROM ai_tasks WHERE work_deleted_at IS NULL AND media_object_id IS NULL AND studio_input IS NOT NULL AND gateway_task_id IS NOT NULL
          AND kind='video' AND status IN ('completed','succeeded') AND (archive_retry_at IS NULL OR archive_retry_at<=now())
          ORDER BY archive_retry_at NULLS FIRST, created_at DESC FOR UPDATE SKIP LOCKED LIMIT 1)
        RETURNING tenant_id,id").fetch_optional(&s.pool).await?;
    if let Some((tenant, id)) = task {
        archive_generation(s, tenant, id).await?;
        return Ok(true);
    }
    Ok(false)
}

fn filename(mime: &str) -> Option<&'static str> {
    match mime {
        "video/mp4" => Some("video.mp4"),
        "video/quicktime" => Some("video.mov"),
        "video/webm" => Some("video.webm"),
        "image/jpeg" => Some("photo.jpg"),
        "image/png" => Some("photo.png"),
        "audio/mpeg" => Some("voice.mp3"),
        "audio/wav" => Some("voice.wav"),
        "image/webp" => Some("photo.webp"),
        _ => None,
    }
}

fn mac(secret: &str, id: Uuid, expiry: i64) -> Hmac<Sha256> {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC key");
    mac.update(format!("erp-material-delivery-v1\n{id}\n{expiry}").as_bytes());
    mac
}

fn verify(key: &str, secret: &str, now: i64) -> Option<Uuid> {
    let mut parts = key.split('.');
    let id = parts.next()?.parse().ok()?;
    let expiry = parts.next()?.parse().ok()?;
    let sig = hex::decode(parts.next()?).ok()?;
    if parts.next().is_some() || expiry <= now {
        return None;
    }
    mac(secret, id, expiry).verify_slice(&sig).ok()?;
    Some(id)
}

pub(super) async fn object_link(
    s: &AppState,
    tenant: Uuid,
    object: Uuid,
) -> ApiResult<(String, i64)> {
    let mime: String = sqlx::query_scalar(
        "SELECT mime FROM media_objects WHERE id=$1 AND tenant_id=$2 AND committed",
    )
    .bind(object)
    .bind(tenant)
    .fetch_optional(&s.pool)
    .await?
    .ok_or_else(|| ApiError::not_found("素材尚未归档"))?;
    let name = filename(&mime).ok_or_else(|| ApiError::bad("该格式不支持发布"))?;
    let expiry = (Utc::now() + Duration::days(7)).timestamp();
    let sig = hex::encode(
        mac(&s.config.jwt_secret, object, expiry)
            .finalize()
            .into_bytes(),
    );
    Ok((
        format!(
            "{}/api/assets/files/{object}.{expiry}.{sig}/{name}",
            s.config.public_base_url.trim_end_matches('/')
        ),
        expiry,
    ))
}

// Only authenticated callers resolving a saved tenant-owned record may renew an expired link.
pub(super) async fn linked_video(
    s: &AppState,
    tenant: Uuid,
    url: &str,
    now: i64,
) -> ApiResult<Option<Uuid>> {
    let prefix = format!(
        "{}/api/assets/files/",
        s.config.public_base_url.trim_end_matches('/')
    );
    let Some(path) = url.strip_prefix(&prefix) else {
        return Ok(None);
    };
    let invalid = || ApiError::bad("素材链接已过期或不可用，请从素材库重新选择");
    let (key, name) = path.split_once('/').ok_or_else(invalid)?;
    let id = verify(key, &s.config.jwt_secret, now).ok_or_else(invalid)?;
    let mime: String = sqlx::query_scalar(
        "SELECT mime FROM media_objects WHERE id=$1 AND tenant_id=$2 AND committed",
    )
    .bind(id)
    .bind(tenant)
    .fetch_optional(&s.pool)
    .await?
    .ok_or_else(invalid)?;
    if !mime.starts_with("video/") || filename(&mime) != Some(name) {
        return Err(invalid());
    }
    Ok(Some(id))
}

pub(super) async fn is_ai_video(s: &AppState, tenant: Uuid, object: Uuid) -> ApiResult<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM ai_tasks WHERE tenant_id=$1 AND media_object_id=$2)
        OR EXISTS(SELECT 1 FROM content_posts p JOIN content_video_media m ON m.post_id=p.id
        WHERE p.tenant_id=$1 AND m.object_id=$2 AND p.payload->>'mode'='ai')",
    )
    .bind(tenant)
    .bind(object)
    .fetch_one(&s.pool)
    .await?)
}

pub async fn deliver(
    State(s): State<AppState>,
    Path((key, name)): Path<(String, String)>,
    method: Method,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let missing = || ApiError::not_found("素材链接无效或已过期，请从素材库重新复制");
    let object = verify(&key, &s.config.jwt_secret, Utc::now().timestamp()).ok_or_else(missing)?;
    let (tenant, mime, size): (Uuid, String, i64) = sqlx::query_as(
        "SELECT tenant_id,mime,byte_size FROM media_objects WHERE id=$1 AND committed",
    )
    .bind(object)
    .fetch_optional(&s.pool)
    .await?
    .ok_or_else(missing)?;
    if filename(&mime) != Some(name.as_str()) {
        return Err(missing());
    }
    let mut response = if method == Method::HEAD {
        Response::builder()
            .header(header::CONTENT_LENGTH, size)
            .body(Body::empty())
            .unwrap()
    } else {
        let req =
            media_store::preview_request(&s, tenant, object, headers.get(header::RANGE)).await?;
        playback::upstream_media(req, Some(&mime)).await?.0
    };
    let h = response.headers_mut();
    h.insert(header::CONTENT_TYPE, mime.parse().unwrap());
    h.insert(header::ACCEPT_RANGES, "bytes".parse().unwrap());
    h.insert(header::CACHE_CONTROL, "private, no-store".parse().unwrap());
    h.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        "sandbox; default-src 'none'".parse().unwrap(),
    );
    Ok(response)
}

/// The publication form can display a selection while its original is being prepared.
pub async fn selection(
    State(s): State<AppState>, user: AuthUser, Path((source, id)): Path<(String, Uuid)>,
) -> Output {
    let selection: Value = sqlx::query_scalar(include_str!("material_selection.sql"))
        .bind(user.tenant_id).bind(id).bind(source)
        .fetch_optional(&s.pool).await?.ok_or_else(|| ApiError::not_found("该素材已删除或不存在"))?;
    Ok(ok(selection))
}

pub async fn resolve(
    State(s): State<AppState>,
    user: AuthUser,
    Path((source, id)): Path<(String, Uuid)>,
) -> Output {
    {
        let mut db=s.pool.acquire().await?;
        super::assets::lock_work(&mut db,user.tenant_id,&source,id).await?;
    }
    Ok(ok(library_material(&s, user.tenant_id, &source, id).await?.0))
}

pub async fn task_material(State(s): State<AppState>, user: AuthUser, Path(id): Path<Uuid>) -> Output {
    let found:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM content_posts WHERE id=$1 AND tenant_id=$2 AND task_deleted_at IS NULL)")
        .bind(id).bind(user.tenant_id).fetch_one(&s.pool).await?;
    if !found {return Err(ApiError::not_found("找不到运营任务"));}
    Ok(ok(library_material(&s,user.tenant_id,"post",id).await?.0))
}

pub(super) async fn library_material(s: &AppState, tenant: Uuid, source: &str, id: Uuid) -> ApiResult<(Value, Option<Uuid>)> {
    let missing = || ApiError::not_found("找不到该创作素材");
    let (object, kind, title, product, anchor, source_url) = match source {
        "ai_task" => {
            let (title,product): (String,Option<String>) = sqlx::query_as("SELECT COALESCE(p.title,t.studio_input->>'prompt',''),p.tiktok_product_id FROM ai_tasks t
                LEFT JOIN products p ON p.id::text=t.input_ref AND p.tenant_id=t.tenant_id
                WHERE t.tenant_id=$1 AND t.id=$2 AND t.kind='video' AND t.studio_input IS NOT NULL AND t.status IN ('succeeded','completed')")
                .bind(tenant).bind(id).fetch_optional(&s.pool).await?.ok_or_else(missing)?;
            (
                archive_generation(&s, tenant, id).await?,
                String::from("video"),
                title,
                product,
                None,
                None,
            )
        }
        "post" => {
            let (kind, title, product, anchor, payload, source_url): (
                String,
                String,
                Option<String>,
                Option<String>,
                Value,
                Option<String>,
            ) = sqlx::query_as(
                "SELECT kind,caption,product_id_external,anchor_title,COALESCE(payload,'{}'::jsonb),COALESCE(NULLIF(tiktok_video_id,''),NULLIF(payload->>'source_url',''))
                    FROM content_posts WHERE tenant_id=$1 AND id=$2",
            )
            .bind(tenant)
            .bind(id)
            .fetch_optional(&s.pool)
            .await?
            .ok_or_else(missing)?;
            if kind == "photo" {
                if let Some(object) = payload["photo_object"].as_str().and_then(|id| id.parse().ok()) {
                    let (url, expiry) = object_link(s,tenant,object).await?;
                    return Ok((json!({"id":id,"kind":kind,"caption":title,"source_url":source_url,"urls":[url],"expires_at":expiry}),Some(object)));
                }
                let urls = payload["image_urls"]
                    .as_array()
                    .filter(|a| !a.is_empty())
                    .ok_or_else(missing)?;
                if !urls.iter().all(|v| {
                    v.as_str()
                        .and_then(|s| reqwest::Url::parse(s).ok())
                        .is_some_and(|u| u.scheme() == "https" && u.host().is_some())
                }) {
                    return Err(ApiError::bad(
                        "历史图片缺少有效的 HTTPS 原图链接，请在图文发布表单上传原图",
                    ));
                }
                return Ok((json!({"id":id,"kind":kind,"caption":title,"source_url":source_url,"urls":urls,"expires_at":null}),None));
            }
            (
                post_object(&s, tenant, id).await?,
                kind,
                title,
                product,
                anchor,
                source_url,
            )
        }
        "upload" => {
            let (mime,title): (String,String) = sqlx::query_as("SELECT o.mime,u.title FROM library_uploads u JOIN media_objects o ON o.id=u.object_id
                WHERE o.id=$1 AND o.tenant_id=$2 AND o.committed").bind(id).bind(tenant).fetch_optional(&s.pool).await?.ok_or_else(missing)?;
            (
                id,
                String::from(if mime.starts_with("image/") {
                    "photo"
                } else {
                    "video"
                }),
                title,
                None,
                None,
                None,
            )
        }
        _ => return Err(missing()),
    };
    let ai = kind == "video" && is_ai_video(&s, tenant, object).await?;
    let (url, expiry) = object_link(&s, tenant, object).await?;
    Ok((json!({"id":id,"kind":kind,"caption":title,"source_url":source_url,"urls":[url],"product_id":product,"anchor":anchor,"ai_generated":ai,"expires_at":expiry}), Some(object)))
}

pub async fn upload(State(s): State<AppState>, user: AuthUser, mut fields: Multipart) -> Output {
    let f = fields
        .next_field()
        .await
        .map_err(|_| ApiError::bad("读取素材失败"))?
        .ok_or_else(|| ApiError::bad("请选择文件"))?;
    let title: String = f
        .file_name()
        .unwrap_or("上传素材")
        .chars()
        .take(255)
        .collect();
    let bytes = f
        .bytes()
        .await
        .map_err(|_| ApiError::bad("素材过大或上传中断"))?;
    let photo = ["image/jpeg", "image/webp"]
        .into_iter()
        .find(|m| studio::valid_media_header(m, &bytes));
    let mime = match photo {
        Some(_) if bytes.len() > 20 * 1024 * 1024 => {
            return Err(ApiError::bad("每张图片最多 20 MB"))
        }
        Some(mime) => mime,
        None if bytes.len() > 100 * 1024 * 1024 => return Err(ApiError::bad("视频最多 100 MB")),
        None => studio::video_type(&bytes)
            .map_err(|_| ApiError::bad("请上传 JPG、WebP 图片或 MP4、MOV、WebM 视频"))?,
    };
    let id = media_store::store(&s, user.tenant_id, mime, bytes).await?;
    sqlx::query("INSERT INTO library_uploads(object_id,title) VALUES($1,$2) ON CONFLICT(object_id) DO UPDATE SET title=EXCLUDED.title,created_at=now(),work_deleted_at=NULL WHERE library_uploads.work_deleted_at IS NOT NULL")
        .bind(id).bind(title).execute(&s.pool).await?;
    resolve(State(s), user, Path(("upload".into(), id))).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn delivery_ticket_expires_and_binds_exact_object() {
        let id = Uuid::new_v4();
        let sig = hex::encode(mac("test", id, 100).finalize().into_bytes());
        let key = format!("{id}.100.{sig}");
        assert_eq!(verify(&key, "test", 99), Some(id));
        assert_eq!(verify(&key, "test", 100), None);
        assert_eq!(verify(&key, "other", 99), None);
        assert_eq!(
            verify(&format!("{}.100.{sig}", Uuid::new_v4()), "test", 99),
            None
        );
        assert_eq!(verify(&format!("{id}.101.{sig}"), "test", 99), None);
    }
}
