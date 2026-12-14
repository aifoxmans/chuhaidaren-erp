use crate::{
    ai,
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    AppState,
};
use axum::{extract::{State, Query}, Json};
use serde::Deserialize;
use serde_json::{json, Value};

/// GET /api/ai/settings — current tenant's AI gateway settings (key masked).
pub async fn get_settings(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    let s = ai::load_settings(&state, user.tenant_id).await?;
    Ok(ok(json!({
        "base_url": s.base_url,
        "api_key_masked": ai::mask_key(&s.api_key),
        "has_api_key": !s.api_key.is_empty(),
        "text_model": s.text_model,
        "image_model": s.image_model,
        "video_model": s.video_model,
        "budget_monthly": s.budget_monthly,
    })))
}

#[derive(Deserialize)]
pub struct SaveSettings {
    pub base_url: String,
    /// Empty / omitted keeps the stored key; a new value replaces it.
    pub api_key: Option<String>,
    pub text_model: String,
    pub image_model: String,
    pub video_model: String,
    pub budget_monthly: Option<f64>,
}

/// PUT /api/ai/settings
pub async fn save_settings(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<SaveSettings>,
) -> ApiResult<Json<Value>> {
    let current = ai::load_settings(&state, user.tenant_id).await?;
    let key_plain = match body.api_key.as_deref() {
        Some(k) if !k.trim().is_empty() => k.trim().to_string(),
        _ => current.api_key.clone(),
    };
    let enc = ai::encrypt_key(&state.config.jwt_secret, &key_plain);
    sqlx::query(
        "INSERT INTO ai_settings (tenant_id, base_url, api_key_enc, text_model, image_model, video_model, budget_monthly, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, now())
         ON CONFLICT (tenant_id) DO UPDATE SET base_url = EXCLUDED.base_url,
           api_key_enc = EXCLUDED.api_key_enc, text_model = EXCLUDED.text_model,
           image_model = EXCLUDED.image_model, video_model = EXCLUDED.video_model,
           budget_monthly = EXCLUDED.budget_monthly, updated_at = now()",
    )
    .bind(user.tenant_id)
    .bind(body.base_url.trim())
    .bind(enc)
    .bind(body.text_model.trim())
    .bind(body.image_model.trim())
    .bind(body.video_model.trim())
    .bind(body.budget_monthly)
    .execute(&state.pool)
    .await?;
    get_settings(State(state), user).await
}

/// POST /api/ai/settings/test — one minimal chat call to verify base URL + key.
pub async fn test_settings(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    let s = ai::load_settings(&state, user.tenant_id).await?;
    let out = ai::chat(&state, &s, "You are a connectivity check.", "Reply with exactly: OK").await?;
    Ok(ok(json!({ "reply": out.trim(), "model": s.text_model })))
}

/// GET /api/ai/tasks — this tenant's async AI tasks (newest first).
#[derive(Deserialize)]
pub struct TaskQuery { product_id: Option<uuid::Uuid>, offset: Option<i64>, studio: Option<bool>, flow: Option<String> }
pub async fn list_tasks(State(state): State<AppState>, user: AuthUser, Query(q): Query<TaskQuery>) -> ApiResult<Json<Value>> {
    let rows: Vec<(uuid::Uuid, String, String, Option<String>, String, Option<String>, Option<String>, Option<String>, chrono::DateTime<chrono::Utc>, Option<Value>,Option<String>,Option<String>)> =
        sqlx::query_as(
            "SELECT id, kind, model, gateway_task_id, status, input_ref, result_url, error, created_at, studio_input,remix_stage,remix_error
             FROM ai_tasks WHERE tenant_id = $1 AND work_deleted_at IS NULL AND ($2::text IS NULL OR input_ref=$2)
             AND (NOT $3 OR studio_input IS NOT NULL) AND ($5::text IS NULL OR COALESCE(studio_input->>'flow','shoppable')=$5) ORDER BY created_at DESC,id DESC LIMIT 100 OFFSET $4",
        )
        .bind(user.tenant_id)
        .bind(q.product_id.map(|id|id.to_string())).bind(q.studio.unwrap_or(false)).bind(q.offset.unwrap_or(0).max(0)).bind(q.flow.as_deref())
        .fetch_all(&state.pool)
        .await?;
    Ok(ok(json!({
        "items": rows.iter().map(|r| json!({
            "id": r.0, "kind": r.1, "model": r.2, "gateway_task_id": r.3, "status": r.4,
            "input_ref": r.5, "result_url": r.6, "error": r.7, "created_at": r.8, "studio_input":r.9,"remix_stage":r.10,"remix_error":r.11,
            "submission_uncertain": r.3.is_none() && r.4 == "failed" && r.7.as_deref().is_some_and(ai::submission_uncertain),
        })).collect::<Vec<_>>()
    })))
}
