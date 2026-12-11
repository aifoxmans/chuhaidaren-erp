use super::{materials, studio};
use crate::{
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    media_store, AppState,
};
use axum::{
    body::Bytes,
    extract::{Path, Query, State},
    http::header,
    response::Response,
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

#[derive(Deserialize)]
pub struct Source {
    url: String,
}
pub async fn relay(_: AuthUser, Json(input): Json<Source>) -> ApiResult<Response> {
    let url = reqwest::Url::parse(&input.url).map_err(|_| ApiError::bad("原片网址无效"))?;
    let host = url.host_str().unwrap_or_default();
    if ![
        "tokcdn.com",
        "tiktokcdn.com",
        "tiktokcdn-us.com",
        "tiktokcdn-eu.com",
        "tiktokv.com",
        "byteoversea.com",
        "muscdn.com",
    ]
    .iter()
    .any(|d| host == *d || host.ends_with(&format!(".{d}")))
    {
        return Err(ApiError::bad("此素材来源不支持代读，请上传原片"));
    }
    let (mut response, _) =
        super::playback::upstream_media(studio::public_media_request(url).await?, None).await?;
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        "application/octet-stream".parse().unwrap(),
    );
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, "private, no-store".parse().unwrap());
    Ok(response)
}

#[derive(Deserialize)]
pub struct Info {
    duration: f64,
    width: i32,
    height: i32,
    has_audio: bool,
}
pub async fn archive(
    State(s): State<AppState>,
    u: AuthUser,
    Query(info): Query<Info>,
    data: Bytes,
) -> ApiResult<Json<Value>> {
    if data.is_empty()
        || data.len() > 40 * 1024 * 1024
        || !info.duration.is_finite()
        || info.duration <= 0.
        || info.width <= 0
        || info.height <= 0
    {
        return Err(ApiError::bad("参考视频元数据无效或超过 40 MiB"));
    }
    let mime = studio::video_type(&data)?;
    let id = media_store::store(&s, u.tenant_id, mime, data).await?;
    sqlx::query(
        "INSERT INTO studio_reference_videos (object_id,duration_seconds,width,height,has_audio) VALUES($1,$2,$3,$4,$5) ON CONFLICT(object_id) DO NOTHING",
    )
    .bind(id)
    .bind(info.duration)
    .bind(info.width)
    .bind(info.height)
    .bind(info.has_audio)
    .execute(&s.pool)
    .await?;
    metadata(State(s), u, Path(id)).await
}

pub async fn metadata(
    State(s): State<AppState>,
    u: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let row:(f64,i32,i32,i64,bool)=sqlx::query_as("SELECT duration_seconds,width,height,byte_size,has_audio FROM studio_reference_videos r JOIN media_objects m ON m.id=r.object_id WHERE m.tenant_id=$1 AND r.object_id=$2 AND m.committed")
        .bind(u.tenant_id).bind(id).fetch_optional(&s.pool).await?.ok_or_else(||ApiError::not_found("参考素材不存在"))?;
    let (url, _) = materials::object_link(&s, u.tenant_id, id).await?;
    Ok(ok(
        json!({"id":id,"url":url,"duration":row.0,"width":row.1,"height":row.2,"size":row.3,"has_audio":row.4}),
    ))
}
