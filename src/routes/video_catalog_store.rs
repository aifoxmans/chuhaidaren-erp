use super::{
    video_catalog,
    video_models::{self, Profile},
};
use crate::{
    ai::{self, AiSettings},
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    AppState,
};
use axum::{
    extract::{Query, State},
    Json,
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::Instant;
use uuid::Uuid;

fn config_hash(s: &AiSettings) -> String {
    let mut digest = Sha256::new();
    digest.update(s.base_url.trim_end_matches('/'));
    digest.update([0]);
    digest.update(&s.api_key);
    hex::encode(digest.finalize())
}

fn decode_snapshot(value: Value) -> ApiResult<Vec<Profile>> {
    let mut models: Vec<Profile> =
        serde_json::from_value(value).map_err(|_| ApiError::bad("视频模型目录需要重新同步"))?;
    for model in &mut models {
        model.apply_route_contract();
    }
    Ok(models)
}

pub(super) async fn saved(
    state: &AppState,
    tenant: Uuid,
    settings: &AiSettings,
) -> ApiResult<Vec<Profile>> {
    let data:Option<Value>=sqlx::query_scalar("SELECT models FROM video_model_catalogs WHERE tenant_id=$1 AND config_hash=$2 AND models IS NOT NULL")
        .bind(tenant).bind(config_hash(settings)).fetch_optional(&state.pool).await?;
    decode_snapshot(data.ok_or_else(|| ApiError::bad("请先同步当前网关的视频模型目录"))?)
}

#[derive(Deserialize)]
pub struct CatalogQuery {
    #[serde(default)]
    cached_only: bool,
}

pub async fn catalog(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<CatalogQuery>,
) -> ApiResult<Json<Value>> {
    let settings = ai::load_settings(&state, user.tenant_id).await?;
    let tenant = user.tenant_id;
    let hash = config_hash(&settings);
    if !q.cached_only && !settings.api_key.is_empty() && !settings.base_url.is_empty() {
        let id = Uuid::new_v4();
        let claimed=sqlx::query("INSERT INTO video_model_catalogs (tenant_id,config_hash,refresh_id,refresh_started)
            VALUES ($1,$2,$3,now()) ON CONFLICT (tenant_id) DO UPDATE SET
            config_hash=$2, refresh_id=$3, refresh_started=now(), last_error=NULL,
            models=CASE WHEN video_model_catalogs.config_hash=$2 THEN video_model_catalogs.models END,
            synced_at=CASE WHEN video_model_catalogs.config_hash=$2 THEN video_model_catalogs.synced_at END,
            duration_ms=CASE WHEN video_model_catalogs.config_hash=$2 THEN video_model_catalogs.duration_ms END
            WHERE video_model_catalogs.config_hash<>$2 OR video_model_catalogs.refresh_id IS NULL OR video_model_catalogs.refresh_started < now()-interval '30 seconds'")
            .bind(tenant).bind(&hash).bind(id).execute(&state.pool).await?.rows_affected();
        if claimed == 1 {
            let pool = state.pool.clone();
            let http = state.http.clone();
            let settings = settings.clone();
            tokio::spawn(async move {
                let start = Instant::now();
                let stored=match video_catalog::fetch(&http,&settings.base_url,Some(&settings.api_key)).await {
                    Ok(models)=>sqlx::query("UPDATE video_model_catalogs SET models=$3,synced_at=now(),duration_ms=$4,refresh_id=NULL,last_error=NULL WHERE tenant_id=$1 AND refresh_id=$2")
                        .bind(tenant).bind(id).bind(json!(models)).bind(start.elapsed().as_millis() as i64).execute(&pool).await,
                    Err(_)=>sqlx::query("UPDATE video_model_catalogs SET refresh_id=NULL,last_error='上游目录同步失败，请稍后重试。' WHERE tenant_id=$1 AND refresh_id=$2")
                        .bind(tenant).bind(id).execute(&pool).await,
                };
                if let Err(e) = stored {
                    tracing::error!("video catalog write failed: {e}");
                }
            });
        }
    }
    type Snapshot = (
        Option<Value>,
        Option<DateTime<Utc>>,
        Option<i64>,
        bool,
        Option<String>,
    );
    let row: Option<Snapshot> = sqlx::query_as(
        "SELECT models,synced_at,duration_ms,
        (refresh_id IS NOT NULL AND refresh_started > now()-interval '30 seconds'),last_error
        FROM video_model_catalogs WHERE tenant_id=$1 AND config_hash=$2",
    )
    .bind(tenant)
    .bind(hash)
    .fetch_optional(&state.pool)
    .await?;
    let (models, synced_at, duration_ms, syncing, error) = row.unwrap_or_default();
    let source = if models.is_some() {
        "gateway"
    } else {
        "presets"
    };
    let models = match models {
        Some(value) => decode_snapshot(value)?,
        None => video_models::presets(&settings),
    };
    Ok(ok(json!({"models":models,
        "source":source,"syncing":syncing,"synced_at":synced_at,"duration_ms":duration_ms,"error":error})))
}
