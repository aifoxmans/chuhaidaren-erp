use crate::ai;
use crate::{
    error::{ApiError, ApiResult},
    media_store, AppState,
};
use axum::{
    extract::{Path, State},
    http::header,
    response::Response,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use uuid::Uuid;

const MAX_COVER_BYTES: usize = 8 * 1024 * 1024;

pub(super) fn spawn(state: AppState) {
    tokio::spawn(async move {
        loop {
            match next(&state).await {
                Ok(true) => continue,
                Ok(false) => tokio::time::sleep(Duration::from_secs(4)).await,
                Err(_) => {
                    tracing::warn!("potential cover queue temporarily unavailable");
                    tokio::time::sleep(Duration::from_secs(30)).await;
                }
            }
        }
    });
}

async fn archive(s: &AppState, tenant: Uuid, video: &str, source: &str) -> ApiResult<Uuid> {
    media_store::require_configured(s)
        .await
        .map_err(|e| ApiError::new(e.status, "S3 Center 配置不可用"))?;
    let (response, mime) =
        super::super::shop_video_file::fetch_potential_cover(s, tenant, video, source)
            .await
            .map_err(|e| ApiError::new(e.status, "无法下载来源封面"))?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(ApiError::bad("未取得完整封面"));
    }
    let bytes = axum::body::to_bytes(response.into_body(), MAX_COVER_BYTES)
        .await
        .map_err(|_| ApiError::bad("封面传输中断或超过 8 MB"))?;
    if !super::super::studio::valid_media_header(&mime, &bytes) {
        return Err(ApiError::bad("封面内容与图片格式不一致"));
    }
    media_store::store(s, tenant, &mime, bytes)
        .await
        .map_err(|e| ApiError::new(e.status, "S3 Center 未完成封面归档"))
}

async fn next(s: &AppState) -> ApiResult<bool> {
    // A persisted lease lets another worker resume after restart. Download and upload
    // happen outside the claim transaction, independently of searches and snapshots.
    let job: Option<(Uuid, String, String, DateTime<Utc>)> = sqlx::query_as(
        "WITH due AS (SELECT tenant_id,video_id FROM trend_works
         WHERE cover_object_id IS NULL AND cover IS NOT NULL AND cover_retry_at<=now()
         ORDER BY cover_retry_at,first_seen LIMIT 1 FOR UPDATE SKIP LOCKED)
         UPDATE trend_works w SET cover_retry_at=now()+interval '5 minutes' FROM due
         WHERE w.tenant_id=due.tenant_id AND w.video_id=due.video_id
         RETURNING w.tenant_id,w.video_id,w.cover,w.cover_retry_at",
    )
    .fetch_optional(&s.pool)
    .await?;
    let Some((tenant, video, source, lease)) = job else {
        return Ok(false);
    };
    match tokio::time::timeout(
        Duration::from_secs(200),
        archive(s, tenant, &video, &source),
    )
    .await
    {
        Ok(Ok(object)) => {
            sqlx::query("UPDATE trend_works SET cover_object_id=$4,cover_failures=0
                WHERE tenant_id=$1 AND video_id=$2 AND cover_retry_at=$3 AND cover_object_id IS NULL")
                .bind(tenant).bind(&video).bind(lease).bind(object).execute(&s.pool).await?;
        }
        failed => {
            let reason = match &failed {
                Ok(Err(e)) => e.msg.as_str(),
                _ => "封面转存超时",
            };
            tracing::debug!(%tenant,%video,reason,"potential cover retry");
            sqlx::query("UPDATE trend_works SET cover_failures=least(cover_failures+1,12),
                cover_retry_at=now()+interval '1 minute'*least(power(2,cover_failures),360)
                WHERE tenant_id=$1 AND video_id=$2 AND cover_retry_at=$3 AND cover_object_id IS NULL")
                .bind(tenant).bind(&video).bind(lease).execute(&s.pool).await?;
        }
    }
    Ok(true)
}

#[derive(Serialize, Deserialize)]
struct StoredCover {
    tenant: Uuid,
    object: Uuid,
    until: i64,
}

pub(super) fn stored_cover_link(secret: &str, tenant: Uuid, object: Uuid) -> String {
    let ticket = StoredCover {
        tenant,
        object,
        until: Utc::now().timestamp() + 86400,
    };
    let sealed = ai::encrypt_key(
        &format!("potential-cover-storage-v1:{secret}"),
        &serde_json::to_string(&ticket).expect("serializable cover ticket"),
    );
    format!("/api/trends/stored-covers/{sealed}")
}

pub async fn stored_cover(
    State(s): State<AppState>,
    Path(sealed): Path<String>,
) -> ApiResult<Response> {
    let invalid = || ApiError::unauthorized("封面链接已过期，请刷新作品列表");
    if sealed.len() > 1024 {
        return Err(invalid());
    }
    let plain = ai::decrypt_key(
        &format!("potential-cover-storage-v1:{}", s.config.jwt_secret),
        &sealed,
    )
    .ok_or_else(invalid)?;
    let ticket: StoredCover = serde_json::from_str(&plain).map_err(|_| invalid())?;
    if ticket.until <= Utc::now().timestamp() {
        return Err(invalid());
    }
    let read = async {
        let req =
            crate::media_store::preview_request(&s, ticket.tenant, ticket.object, None).await?;
        super::super::playback::upstream_file(req, None, true).await
    }
    .await;
    match read {
        Ok((mut res, mime)) => {
            let h = res.headers_mut();
            h.insert(
                header::CONTENT_TYPE,
                mime.parse().map_err(|_| ApiError::bad("封面格式无效"))?,
            );
            h.insert(
                header::CACHE_CONTROL,
                "private, max-age=3600".parse().unwrap(),
            );
            h.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
            Ok(res)
        }
        Err(e) => {
            if matches!(
                e.status,
                reqwest::StatusCode::NOT_FOUND | reqwest::StatusCode::GONE
            ) {
                sqlx::query("UPDATE trend_works SET cover_object_id=NULL,cover_retry_at=now(),cover_failures=0 WHERE tenant_id=$1 AND cover_object_id=$2")
                    .bind(ticket.tenant).bind(ticket.object).execute(&s.pool).await?;
            }
            Err(e)
        }
    }
}
