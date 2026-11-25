//! Menu permission configuration (platform admin).
//!
//! The super admin can disable whole menu groups or single items, either
//! globally (scope = 'global') or for one tenant (scope = tenant UUID).
//! Only disabled keys are stored. The effective set for a user is
//! global ∪ their (effective) tenant — AuthUser already resolves the
//! admin tenant-view header into tenant_id, so the config follows the
//! tenant an admin is currently viewing.

use crate::{
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    AppState,
};
use axum::{extract::State, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

/// Effective disabled menu keys for the caller (global + own tenant).
pub async fn effective_config(
    State(state): State<AppState>,
    user: AuthUser,
) -> ApiResult<Json<Value>> {
    let keys: Vec<String> = sqlx::query_scalar(
        "SELECT menu_key FROM menu_config WHERE scope = 'global' OR scope = $1",
    )
    .bind(user.tenant_id.to_string())
    .fetch_all(&state.pool)
    .await?;
    Ok(ok(json!({ "disabled_keys": keys })))
}

/// All configured rows (platform admin only).
pub async fn admin_list(
    State(state): State<AppState>,
    user: AuthUser,
) -> ApiResult<Json<Value>> {
    user.require_platform_admin()?;
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT scope, menu_key FROM menu_config ORDER BY scope, menu_key",
    )
    .fetch_all(&state.pool)
    .await?;
    let items: Vec<Value> = rows
        .into_iter()
        .map(|(scope, menu_key)| json!({ "scope": scope, "menu_key": menu_key }))
        .collect();
    Ok(ok(json!({ "items": items })))
}

#[derive(Deserialize)]
pub struct MenuSetBody {
    pub scope: String,
    pub menu_key: String,
    pub disabled: bool,
}

/// Disable (insert) or enable (delete) one menu key for one scope.
pub async fn admin_set(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<MenuSetBody>,
) -> ApiResult<Json<Value>> {
    user.require_platform_admin()?;
    let key = body.menu_key.trim();
    if !(key.starts_with("g:") || key.starts_with("i:")) || key.len() <= 2 {
        return Err(ApiError::bad("menu_key must be 'g:<group>' or 'i:<path>'"));
    }
    let scope = body.scope.trim().to_string();
    if scope != "global" {
        let tid = Uuid::parse_str(&scope)
            .map_err(|_| ApiError::bad("scope must be 'global' or a tenant id"))?;
        let exists: Option<Uuid> =
            sqlx::query_scalar("SELECT id FROM tenants WHERE id = $1")
                .bind(tid)
                .fetch_optional(&state.pool)
                .await?;
        if exists.is_none() {
            return Err(ApiError::not_found("tenant not found"));
        }
    }
    if body.disabled {
        sqlx::query(
            "INSERT INTO menu_config (scope, menu_key) VALUES ($1, $2)
             ON CONFLICT (scope, menu_key) DO UPDATE SET updated_at = now()",
        )
        .bind(&scope)
        .bind(key)
        .execute(&state.pool)
        .await?;
    } else {
        sqlx::query("DELETE FROM menu_config WHERE scope = $1 AND menu_key = $2")
            .bind(&scope)
            .bind(key)
            .execute(&state.pool)
            .await?;
    }
    Ok(ok(json!({ "scope": scope, "menu_key": key, "disabled": body.disabled })))
}
