use crate::{
    error::{ApiError, ApiResult},
    media_store, AppState,
};
use chrono::{DateTime, Utc};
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
    media_store::require_configured(s).await?;
    let (response, mime) =
        super::super::shop_video_file::fetch_potential_cover(s, tenant, video, source).await?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(ApiError::bad("未取得完整封面"));
    }
    let bytes = axum::body::to_bytes(response.into_body(), MAX_COVER_BYTES)
        .await
        .map_err(|_| ApiError::bad("封面传输中断或超过 8 MB"))?;
    if !super::super::studio::valid_media_header(&mime, &bytes) {
        return Err(ApiError::bad("封面内容与图片格式不一致"));
    }
    media_store::store(s, tenant, &mime, bytes).await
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
        _ => {
            sqlx::query("UPDATE trend_works SET cover_failures=least(cover_failures+1,12),
                cover_retry_at=now()+interval '1 minute'*least(power(2,cover_failures),360)
                WHERE tenant_id=$1 AND video_id=$2 AND cover_retry_at=$3 AND cover_object_id IS NULL")
                .bind(tenant).bind(&video).bind(lease).execute(&s.pool).await?;
        }
    }
    Ok(true)
}
