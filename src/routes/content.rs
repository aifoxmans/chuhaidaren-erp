use crate::{
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    routes::{creators::creator_token, shops::load_app},
    tiktok::{self, TikTokApp},
    AppState,
};
use axum::{
    extract::{Multipart, Path, Query, State},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

pub(super) struct CreatorCtx {
    pub(super) app: TikTokApp,
    pub(super) app_id: Uuid,
    pub(super) token: String,
}

pub(super) async fn load_creator_ctx(state: &AppState, tenant_id: Uuid, creator_id: Uuid) -> ApiResult<CreatorCtx> {
    let app_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT platform_app_id FROM creators WHERE id = $1 AND tenant_id = $2",
    )
    .bind(creator_id)
    .bind(tenant_id)
    .fetch_optional(&state.pool)
    .await?;
    let app_id = app_id.ok_or_else(|| ApiError::not_found("creator not found"))?;
    let app = load_app(state, app_id).await?;
    let token = creator_token(state, creator_id).await?;
    Ok(CreatorCtx { app, app_id, token })
}

pub(super) fn log_ctx(state: &AppState, tenant_id: Uuid, app_id: Uuid) -> tiktok::ApiLogCtx {
    tiktok::ApiLogCtx {
        pool: state.pool.clone(),
        tenant_id: Some(tenant_id),
        shop_id: None,
        platform_app_id: Some(app_id),
        trigger: "manual",
    }
}
async fn store_and_upload(s:&AppState,tenant:Uuid,creator:Uuid,ctx:&CreatorCtx,log:&tiktok::ApiLogCtx,filename:&str,bytes:Vec<u8>)->ApiResult<String>{
    let mime=super::studio::video_type(&bytes).unwrap_or("application/octet-stream");
    let object=crate::media_store::store(s,tenant,mime,axum::body::Bytes::copy_from_slice(&bytes)).await?;
    let file=tiktok::upload_shoppable_video_file(&s.http,&ctx.app,&ctx.token,filename,bytes,Some(log)).await.map_err(|e|ApiError::bad(e.to_string()))?;
    sqlx::query("INSERT INTO creator_uploaded_files(tenant_id,creator_id,file_id,object_id) VALUES($1,$2,$3,$4)
        ON CONFLICT(tenant_id,creator_id,file_id) DO UPDATE SET object_id=excluded.object_id")
        .bind(tenant).bind(creator).bind(&file).bind(object).execute(&s.pool).await?;
    Ok(file)
}


// ---------- upload ----------

/// Upload a video file through the ERP to TikTok (creator-scoped). The file
/// is archived in S3 Center and forwarded as multipart to the platform.
pub async fn upload_video(
    State(state): State<AppState>,
    user: AuthUser,
    mut mp: Multipart,
) -> ApiResult<Json<Value>> {
    let mut creator_id: Option<Uuid> = None;
    let mut file_name = "video.mp4".to_string();
    let mut bytes: Vec<u8> = Vec::new();
    while let Some(field) = mp.next_field().await.map_err(|e| ApiError::bad(&format!("multipart error: {e}")))? {
        match field.name() {
            Some("creator_id") => {
                let t = field.text().await.unwrap_or_default();
                creator_id = t.parse().ok();
            }
            Some("file") => {
                if let Some(n) = field.file_name() {
                    if !n.is_empty() {
                        file_name = n.to_string();
                    }
                }
                bytes = field.bytes().await.map_err(|e| ApiError::bad(&format!("read upload failed: {e}")))?.to_vec();
            }
            _ => {
                let _ = field.bytes().await;
            }
        }
    }
    let creator_id = creator_id.ok_or_else(|| ApiError::bad("creator_id is required"))?;
    if bytes.is_empty() {
        return Err(ApiError::bad("file is required"));
    }
    if bytes.len() > 100 * 1024 * 1024 {
        return Err(ApiError::bad("file exceeds 100MB"));
    }
    let ctx = load_creator_ctx(&state, user.tenant_id, creator_id).await?;
    let log = log_ctx(&state, user.tenant_id, ctx.app_id);
    let file_id = store_and_upload(&state,user.tenant_id,creator_id,&ctx,&log,&file_name,bytes).await?;
    Ok(ok(json!({"file_id": file_id})))
}

// ---------- posts ----------

#[derive(Deserialize)]
pub struct CreatePostReq {
    pub creator_id: Uuid,
    pub file_id: String,
    pub title: String,
    pub product_id: String,
    pub anchor_title: String,
    pub precheck: Option<bool>,
}

pub async fn create_post(
    State(state): State<AppState>,
    user: AuthUser,
    Json(req): Json<CreatePostReq>,
) -> ApiResult<Json<Value>> {
    if req.file_id.is_empty() || req.product_id.is_empty() {
        return Err(ApiError::bad("file_id and product_id are required"));
    }
    if req.anchor_title.chars().count() > 30 {
        return Err(ApiError::bad("anchor title must be at most 30 characters"));
    }
    let ctx = load_creator_ctx(&state, user.tenant_id, req.creator_id).await?;
    run_video_post(
        &state,
        &user,
        &ctx,
        req.creator_id,
        &req.file_id,
        &req.title,
        &req.product_id,
        &req.anchor_title,
        req.precheck.unwrap_or(false),
        None,
    )
    .await
}

/// Shared video-post pipeline: insert the task row, optional precheck, then
/// submit to the platform. Used by direct upload posts and link posts.
#[allow(clippy::too_many_arguments)]
async fn run_video_post(
    state: &AppState,
    user: &AuthUser,
    ctx: &CreatorCtx,
    creator_id: Uuid,
    file_id: &str,
    title: &str,
    product_id: &str,
    anchor_title: &str,
    precheck: bool,
    payload: Option<Value>,
) -> ApiResult<Json<Value>> {
    let log = log_ctx(state, user.tenant_id, ctx.app_id);

    let object:Option<(Uuid,String)>=sqlx::query_as("SELECT o.id,o.mime FROM creator_uploaded_files f JOIN media_objects o ON o.id=f.object_id
        WHERE f.tenant_id=$1 AND f.creator_id=$2 AND f.file_id=$3 AND o.committed").bind(user.tenant_id).bind(creator_id).bind(file_id).fetch_optional(&state.pool).await?;
    let ai_generated = match object.as_ref() {
        Some((id,_)) => super::materials::is_ai_video(state,user.tenant_id,*id).await?,
        None => false
    };
    let mut tx=state.pool.begin().await?;
    let mut payload=payload;
    if object.is_some(){payload.get_or_insert_with(||json!({}))["stored_media"]=json!(true);}
    let post_id: Uuid = sqlx::query_scalar(
        "INSERT INTO content_posts (tenant_id, creator_id, kind, caption, product_id_external, anchor_title, file_id, status, payload)
         VALUES ($1,$2,'video',$3,$4,$5,$6,'posting',$7) RETURNING id",
    )
    .bind(user.tenant_id)
    .bind(creator_id)
    .bind(title)
    .bind(product_id)
    .bind(anchor_title)
    .bind(file_id)
    .bind(payload)
    .fetch_one(&mut *tx)
    .await?;
    if let Some((object,mime))=object{
        sqlx::query("INSERT INTO content_video_media(post_id,mime,object_id) VALUES($1,$2,$3)")
            .bind(post_id).bind(mime).bind(object).execute(&mut *tx).await?;
    }
    tx.commit().await?;

    // Optional content precheck — best-effort, its outcome is recorded on the
    // post row and shown to the user; it never blocks the post silently.
    if precheck {
        match tiktok::create_video_precheck(&state.http, &ctx.app, &ctx.token, file_id, product_id, anchor_title, Some(&log)).await {
            Ok(v) => {
                let task_id = v.pointer("/precheck/task_id").or_else(|| v.get("task_id")).and_then(|x| x.as_str())
                    .or_else(|| v.get("id").and_then(|x| x.as_str()))
                    .unwrap_or_default()
                    .to_string();
                let _ = sqlx::query("UPDATE content_posts SET precheck_task_id = $1, precheck_status = 'created', updated_at = now() WHERE id = $2")
                    .bind(&task_id)
                    .bind(post_id)
                    .execute(&state.pool)
                    .await;
            }
            Err(e) => {
                let _ = sqlx::query("UPDATE content_posts SET precheck_status = $1, updated_at = now() WHERE id = $2")
                    .bind(format!("failed: {e}"))
                    .bind(post_id)
                    .execute(&state.pool)
                    .await;
            }
        }
    }

    match tiktok::post_shoppable_video(
        &state.http, &ctx.app, &ctx.token, file_id, title, product_id, anchor_title, ai_generated, Some(&log),
    )
    .await
    {
        Ok(v) => {
            let video_id = v.get("video_id").and_then(|x| x.as_str())
                .or_else(|| v.get("id").and_then(|x| x.as_str()))
                .or_else(|| v.get("video").and_then(|x| x.get("id")).and_then(|x| x.as_str()))
                .unwrap_or_default()
                .to_string();
            let _ = sqlx::query(
                "UPDATE content_posts SET tiktok_video_id = $1, status = 'processing', raw_post = $2, updated_at = now() WHERE id = $3",
            )
            .bind(if video_id.is_empty() { None } else { Some(video_id) })
            .bind(json!(v))
            .bind(post_id)
            .execute(&state.pool)
            .await;
            Ok(ok(json!({"id": post_id, "status": "processing"})))
        }
        Err(e) => {
            let msg = e.to_string();
            let _ = sqlx::query("UPDATE content_posts SET status = 'failed', error = $1, updated_at = now() WHERE id = $2")
                .bind(&msg)
                .bind(post_id)
                .execute(&state.pool)
                .await;
            Err(ApiError::bad(&format!("post failed: {msg}")))
        }
    }
}

// ---------- link posts ----------

#[derive(Deserialize)]
pub struct CreateFromLinkReq {
    pub creator_id: Uuid,
    pub url: String,
    pub title: String,
    pub product_id: String,
    pub anchor_title: String,
    pub precheck: Option<bool>,
}

async fn download_link(http: &reqwest::Client, url: &str) -> ApiResult<Vec<u8>> {
    let mut resp = http
        .get(url)
        .send()
        .await
        .map_err(|_| ApiError::bad("无法读取视频原片，请检查网址和有效期"))?;
    if !resp.status().is_success() {
        return Err(ApiError::bad(&format!(
            "download failed: HTTP {}",
            resp.status()
        )));
    }
    let mut bytes: Vec<u8> = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|_| ApiError::bad("无法读取视频原片，请检查网址和有效期"))?
    {
        if bytes.len() + chunk.len() > 100 * 1024 * 1024 {
            return Err(ApiError::bad("file exceeds 100MB"));
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.is_empty() {
        return Err(ApiError::bad("downloaded file is empty"));
    }
    Ok(bytes)
}

/// Publish a shoppable video from a remote video URL: the server downloads
/// the file (http/https only, 100MB cap), uploads it through the normal
/// creator upload, then runs the standard post pipeline.
pub async fn create_post_from_link(
    State(state): State<AppState>,
    user: AuthUser,
    Json(req): Json<CreateFromLinkReq>,
) -> ApiResult<Json<Value>> {
    let url = req.url.trim().to_string();
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err(ApiError::bad("url must start with http:// or https://"));
    }
    if req.product_id.is_empty() {
        return Err(ApiError::bad("product_id is required"));
    }
    if req.anchor_title.chars().count() > 30 {
        return Err(ApiError::bad("anchor title must be at most 30 characters"));
    }
    let ctx = load_creator_ctx(&state, user.tenant_id, req.creator_id).await?;
    let log = log_ctx(&state, user.tenant_id, ctx.app_id);

    let bytes = match super::materials::linked_video(&state,user.tenant_id,&url,chrono::Utc::now().timestamp()).await? {
        Some(object) => crate::media_store::read(&state,object).await?,
        None => download_link(&state.http,&url).await?,
    };
    let file_name = url
        .split('?')
        .next()
        .and_then(|u| u.rsplit('/').next())
        .filter(|n| !n.is_empty() && n.contains('.'))
        .unwrap_or("video.mp4")
        .to_string();
    let file_id = store_and_upload(&state,user.tenant_id,req.creator_id,&ctx,&log,&file_name,bytes).await?;

    run_video_post(
        &state,
        &user,
        &ctx,
        req.creator_id,
        &file_id,
        &req.title,
        &req.product_id,
        &req.anchor_title,
        req.precheck.unwrap_or(false),
        None,
    )
    .await
}

pub async fn retired_photo_task(_: AuthUser) -> ApiResult<Json<Value>> {
    Err(ApiError::new(
        axum::http::StatusCode::GONE,
        "带货图文已下线，图文请使用自然流量发布",
    ))
}

// ---------- task queue ----------

#[derive(Deserialize)]
pub struct ListPostsQuery {
    #[serde(default)] pub history: bool,
    pub flow: Option<String>,
    pub status: Option<String>,
    pub kind: Option<String>,
    pub product_id: Option<Uuid>,
    pub tiktok_video_id: Option<String>,
    pub offset: Option<i64>,
}

pub async fn list_posts(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<ListPostsQuery>,
) -> ApiResult<Json<Value>> {
    let rows: Vec<(Uuid, Option<Uuid>, String, String, String, String, Option<String>, String, Option<String>, Option<String>, Option<String>, Option<Value>, Option<String>, chrono::DateTime<chrono::Utc>, Option<Value>)> =
        sqlx::query_as(
            "SELECT id, creator_id, kind, caption, product_id_external, anchor_title, tiktok_video_id, status, precheck_status, error, file_id, payload, cover_url, created_at,
             (SELECT jsonb_build_object('id', m.id, 'title', m.title) FROM (
                SELECT p.id,p.title,p.id::text=c.payload->>'catalog_id' AS exact, count(*) OVER () AS candidates
                FROM products p WHERE p.tenant_id=c.tenant_id AND (p.id::text=c.payload->>'catalog_id' OR
                  (p.tiktok_product_id=NULLIF(c.product_id_external,'') AND
                   (NULLIF(c.payload->>'shop_id','') IS NULL OR p.shop_id::text=c.payload->>'shop_id')))
             ) m WHERE m.exact OR m.candidates=1 LIMIT 1) AS linked_product
             FROM content_posts c
             WHERE tenant_id = $1 AND (CASE WHEN $8 THEN c.work_deleted_at IS NULL AND COALESCE(c.payload->>'mode','')<>'library' ELSE c.task_deleted_at IS NULL END)
               AND ($2::text IS NULL OR status = $2)
               AND ($3::text IS NULL OR kind = $3)
               AND ($4::uuid IS NULL OR payload->>'catalog_id'=$4::uuid::text OR
                 product_id_external=(SELECT NULLIF(tiktok_product_id,'') FROM products WHERE id=$4 AND tenant_id=$1))
               AND ($6::text IS NULL OR tiktok_video_id = $6) AND ($7::text IS NULL OR COALESCE(payload->>'flow','shoppable')=$7)
             ORDER BY created_at DESC,id DESC LIMIT 100 OFFSET $5",
        )
        .bind(user.tenant_id)
        .bind(q.status.as_deref())
        .bind(q.kind.as_deref())
        .bind(q.product_id)
        .bind(q.offset.unwrap_or(0).max(0))
        .bind(q.tiktok_video_id.as_deref()).bind(q.flow.as_deref()).bind(q.history)
        .fetch_all(&state.pool)
        .await?;
    Ok(ok(rows
        .iter()
        .map(|r| json!({
            "id": r.0, "creator_id": r.1, "kind": r.2, "caption": r.3,
            "product_id_external": r.4, "anchor_title": r.5, "tiktok_video_id": r.6,
            "status": r.7, "precheck_status": r.8, "error": r.9, "file_id": r.10,
            "payload": r.11,
            "cover_url": r.12,
            "created_at": r.13, "linked_product": r.14
        }))
        .collect::<Vec<_>>()))
}

pub async fn delete_task(State(s): State<AppState>, user: AuthUser, Path(id): Path<Uuid>) -> ApiResult<Json<Value>> {
    let result=sqlx::query("UPDATE content_posts SET task_deleted_at=COALESCE(task_deleted_at,now()) WHERE id=$1 AND tenant_id=$2")
        .bind(id).bind(user.tenant_id).execute(&s.pool).await?;
    if result.rows_affected()==0 { return Err(ApiError::not_found("找不到运营任务")); }
    Ok(ok(true))
}

pub(super) fn publishing_status(v: &Value) -> &'static str {
    let raw = v.pointer("/video/post_status").and_then(|x| x.as_str())
        .or_else(|| v.get("post_status").and_then(|x| x.as_str()))
        .or_else(|| v.get("status").and_then(|x| x.as_str()))
        .or_else(|| v.get("video_status").and_then(|x| x.as_str()))
        .or_else(|| v.get("state").and_then(|x| x.as_str()))
        .unwrap_or_default()
        .to_uppercase();
    match raw.as_str() {
        "SUCCESS" | "SUCCEEDED" | "PUBLISHED" => "success",
        "FAIL" | "FAILED" | "FAILURE" => "failed",
        _ => "processing",
    }
}

/// Query the platform for one post's status and persist it. Shared by the
/// manual refresh endpoint and the background poller.
pub async fn sync_post_status(state: &AppState, tenant_id: Uuid, post_id: Uuid) -> Result<String, String> {
    let row: Option<(Uuid, Option<String>)> = sqlx::query_as(
        "SELECT creator_id, tiktok_video_id FROM content_posts WHERE id = $1 AND tenant_id = $2",
    )
    .bind(post_id)
    .bind(tenant_id)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| e.to_string())?;
    let (creator_id, video_id) = row.ok_or("post not found")?;
    let video_id = video_id.ok_or("post has no tiktok video id yet")?;
    let ctx = load_creator_ctx(state, tenant_id, creator_id).await.map_err(|e| e.msg.clone())?;
    let log = log_ctx(state, tenant_id, ctx.app_id);
    let v = tiktok::get_shoppable_video_status(&state.http, &ctx.app, &ctx.token, &video_id, Some(&log))
        .await
        .map_err(|e| e.to_string())?;
    let status = publishing_status(&v);
    let fail_reason = v.get("fail_reason").and_then(|x| x.as_str())
        .or_else(|| v.get("failure_reason").and_then(|x| x.as_str()))
        .or_else(|| v.get("message").and_then(|x| x.as_str()))
        .unwrap_or_default()
        .to_string();
    // Harvest a cover image if the status payload carries one (any of the
    // usual shapes, nested objects included); previously every field other
    // than status/fail_reason was discarded, so published videos never had
    // a preview. Store the whole status payload in payload.status_raw too,
    // so future fields stay inspectable.
    let mut cover = String::new();
    for k in ["cover_url", "cover", "thumbnail_url", "thumbnail", "video_cover", "poster_url"] {
        if let Some(cv) = v.get(k) {
            let u = crate::worker::img_from(cv);
            if u.starts_with("http") {
                cover = u;
                break;
            }
        }
    }
    if cover.is_empty() {
        if let Some(vi) = v.get("video_info").or_else(|| v.get("video")) {
            for k in ["cover_url", "cover", "thumbnail_url", "thumbnail"] {
                if let Some(cv) = vi.get(k) {
                    let u = crate::worker::img_from(cv);
                    if u.starts_with("http") {
                        cover = u;
                        break;
                    }
                }
            }
        }
    }
    let saved:String=sqlx::query_scalar(
        "UPDATE content_posts SET status = CASE WHEN status IN ('success','failed') AND $1='processing' THEN status ELSE $1 END,
                error = CASE WHEN status IN ('success','failed') AND $1='processing' THEN error ELSE $2 END,
                cover_url = COALESCE(NULLIF($4, ''), cover_url),
                payload = jsonb_set(COALESCE(payload, '{}'::jsonb), '{status_raw}', $5),
                updated_at = now()
         WHERE id = $3 AND tenant_id=$6 RETURNING status",
    )
    .bind(status)
    .bind(if status == "failed" && !fail_reason.is_empty() { Some(fail_reason) } else { None })
    .bind(post_id)
    .bind(&cover)
    .bind(&v)
    .bind(tenant_id)
    .fetch_one(&state.pool)
    .await.map_err(|e|e.to_string())?;
    Ok(saved)
}

pub async fn refresh_post_status(
    State(state): State<AppState>,
    user: AuthUser,
    Path(post_id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let status = sync_post_status(&state, user.tenant_id, post_id)
        .await
        .map_err(ApiError::bad)?;
    Ok(ok(json!({"id": post_id, "status": status})))
}

// ---------- creator-scoped product views ----------

#[derive(Deserialize)]
pub struct ShowcaseQuery {
    pub page_token: Option<String>,
}

pub async fn creator_showcase(
    State(state): State<AppState>,
    user: AuthUser,
    Path(creator_id): Path<Uuid>,
    Query(q): Query<ShowcaseQuery>,
) -> ApiResult<Json<Value>> {
    let ctx = load_creator_ctx(&state, user.tenant_id, creator_id).await?;
    let log = log_ctx(&state, user.tenant_id, ctx.app_id);
    let v = tiktok::get_showcase_products(&state.http, &ctx.app, &ctx.token, q.page_token.as_deref(), Some(&log))
        .await
        .map_err(|e| ApiError::bad(e.to_string()))?;
    Ok(ok(v))
}

#[derive(Deserialize)]
pub struct ShopProductsQuery {
    pub q: Option<String>,
    pub page_token: Option<String>,
}

pub async fn creator_shop_products(
    State(state): State<AppState>,
    user: AuthUser,
    Path(creator_id): Path<Uuid>,
    Query(q): Query<ShopProductsQuery>,
) -> ApiResult<Json<Value>> {
    let ctx = load_creator_ctx(&state, user.tenant_id, creator_id).await?;
    let log = log_ctx(&state, user.tenant_id, ctx.app_id);
    let v = tiktok::get_creator_shop_products(
        &state.http, &ctx.app, &ctx.token, q.q.as_deref().unwrap_or(""), q.page_token.as_deref(), Some(&log),
    )
    .await
    .map_err(|e| ApiError::bad(e.to_string()))?;
    Ok(ok(v))
}

#[cfg(test)]
mod publish_status_tests {
    use super::*;
    #[test]
    fn reads_platform_video_post_status_without_treating_api_success_as_publication() {
        assert_eq!(publishing_status(&json!({"video":{"id":"123","post_status":"SUCCESS"}})),"success");
        assert_eq!(publishing_status(&json!({"video":{"post_status":"FAIL"}})),"failed");
        assert_eq!(publishing_status(&json!({"status":"SUCCESS","video":{"post_status":"PROCESSING"}})),"processing");
        assert_eq!(publishing_status(&json!({"code":0,"message":"Success"})),"processing");
        assert_eq!(publishing_status(&json!({"status":"PUBLISHED"})),"success");
        assert_eq!(publishing_status(&json!({"video":{"post_status":"UNKNOWN"}})),"processing");
    }
}
