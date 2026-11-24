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

struct CreatorCtx {
    app: TikTokApp,
    app_id: Uuid,
    token: String,
}

async fn load_creator_ctx(state: &AppState, tenant_id: Uuid, creator_id: Uuid) -> ApiResult<CreatorCtx> {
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

fn log_ctx(state: &AppState, tenant_id: Uuid, app_id: Uuid) -> tiktok::ApiLogCtx {
    tiktok::ApiLogCtx {
        pool: state.pool.clone(),
        tenant_id: Some(tenant_id),
        shop_id: None,
        platform_app_id: Some(app_id),
        trigger: "manual",
    }
}

// ---------- upload ----------

/// Upload a video file through the ERP to TikTok (creator-scoped). The file
/// never lands on disk; bytes are forwarded as multipart to the platform.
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
    let file_id = tiktok::upload_shoppable_video_file(
        &state.http, &ctx.app, &ctx.token, &file_name, bytes, Some(&log),
    )
    .await
    .map_err(|e| ApiError::bad(e.to_string()))?;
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
    let log = log_ctx(&state, user.tenant_id, ctx.app_id);
    let post_id: Uuid = sqlx::query_scalar(
        "INSERT INTO content_posts (tenant_id, creator_id, kind, caption, product_id_external, anchor_title, file_id, status)
         VALUES ($1,$2,'video',$3,$4,$5,$6,'posting') RETURNING id",
    )
    .bind(user.tenant_id)
    .bind(req.creator_id)
    .bind(&req.title)
    .bind(&req.product_id)
    .bind(&req.anchor_title)
    .bind(&req.file_id)
    .fetch_one(&state.pool)
    .await?;

    // Optional content precheck — best-effort, its outcome is recorded on the
    // post row and shown to the user; it never blocks the post silently.
    if req.precheck.unwrap_or(false) {
        match tiktok::create_video_precheck(&state.http, &ctx.app, &ctx.token, &req.file_id, Some(&log)).await {
            Ok(v) => {
                let task_id = v.get("task_id").and_then(|x| x.as_str())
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
        &state.http, &ctx.app, &ctx.token, &req.file_id, &req.title, &req.product_id, &req.anchor_title, Some(&log),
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

pub async fn list_posts(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    let rows: Vec<(Uuid, Uuid, String, String, String, String, Option<String>, String, Option<String>, Option<String>, Option<String>, chrono::DateTime<chrono::Utc>)> =
        sqlx::query_as(
            "SELECT id, creator_id, kind, caption, product_id_external, anchor_title, tiktok_video_id, status, precheck_status, error, file_id, created_at
             FROM content_posts WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 100",
        )
        .bind(user.tenant_id)
        .fetch_all(&state.pool)
        .await?;
    Ok(ok(rows
        .iter()
        .map(|r| json!({
            "id": r.0, "creator_id": r.1, "kind": r.2, "caption": r.3,
            "product_id_external": r.4, "anchor_title": r.5, "tiktok_video_id": r.6,
            "status": r.7, "precheck_status": r.8, "error": r.9, "file_id": r.10,
            "created_at": r.11
        }))
        .collect::<Vec<_>>()))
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
    let raw = v.get("status").and_then(|x| x.as_str())
        .or_else(|| v.get("video_status").and_then(|x| x.as_str()))
        .or_else(|| v.get("state").and_then(|x| x.as_str()))
        .unwrap_or_default()
        .to_uppercase();
    let status = match raw.as_str() {
        "SUCCESS" | "SUCCEEDED" | "PUBLISHED" => "success",
        "FAIL" | "FAILED" | "FAILURE" => "failed",
        _ => "processing",
    };
    let fail_reason = v.get("fail_reason").and_then(|x| x.as_str())
        .or_else(|| v.get("failure_reason").and_then(|x| x.as_str()))
        .or_else(|| v.get("message").and_then(|x| x.as_str()))
        .unwrap_or_default()
        .to_string();
    let _ = sqlx::query("UPDATE content_posts SET status = $1, error = $2, updated_at = now() WHERE id = $3")
        .bind(status)
        .bind(if status == "failed" && !fail_reason.is_empty() { Some(fail_reason) } else { None })
        .bind(post_id)
        .execute(&state.pool)
        .await;
    Ok(status.to_string())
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

pub async fn creator_showcase(
    State(state): State<AppState>,
    user: AuthUser,
    Path(creator_id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let ctx = load_creator_ctx(&state, user.tenant_id, creator_id).await?;
    let log = log_ctx(&state, user.tenant_id, ctx.app_id);
    let v = tiktok::get_showcase_products(&state.http, &ctx.app, &ctx.token, 50, Some(&log))
        .await
        .map_err(|e| ApiError::bad(e.to_string()))?;
    Ok(ok(v))
}

#[derive(Deserialize)]
pub struct ShopProductsQuery {
    pub q: Option<String>,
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
        &state.http, &ctx.app, &ctx.token, q.q.as_deref().unwrap_or(""), Some(&log),
    )
    .await
    .map_err(|e| ApiError::bad(e.to_string()))?;
    Ok(ok(v))
}
