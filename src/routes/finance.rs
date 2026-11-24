use crate::{
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    routes::analytics::{load_shop_ctx, shop_log},
    tiktok,
    AppState,
};
use axum::{extract::{Query, State}, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

#[derive(Deserialize)]
pub struct FinanceQuery {
    pub shop_id: Uuid,
    pub days: Option<i64>,
}

fn range(days: Option<i64>) -> (i64, i64) {
    let now = chrono::Utc::now().timestamp();
    let d = days.unwrap_or(30).clamp(1, 92);
    (now - d * 86400, now)
}

pub async fn statements(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<FinanceQuery>,
) -> ApiResult<Json<Value>> {
    let ctx = load_shop_ctx(&state, user.tenant_id, q.shop_id).await?;
    let log = shop_log(&state, user.tenant_id, q.shop_id, ctx.app_id);
    let (ge, lt) = range(q.days);
    let query = vec![
        ("shop_cipher".to_string(), ctx.cipher.clone()),
        ("sort_field".to_string(), "statement_time".to_string()),
        ("sort_order".to_string(), "DESC".to_string()),
        ("statement_time_ge".to_string(), ge.to_string()),
        ("statement_time_lt".to_string(), lt.to_string()),
        ("page_size".to_string(), "50".to_string()),
    ];
    let v = tiktok::api_call(&state.http, &ctx.app, &ctx.token, "GET", "/finance/202309/statements", &query, None, Some(&log))
        .await
        .map_err(|e| ApiError::bad(e.to_string()))?;
    Ok(ok(v))
}

pub async fn payments(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<FinanceQuery>,
) -> ApiResult<Json<Value>> {
    let ctx = load_shop_ctx(&state, user.tenant_id, q.shop_id).await?;
    let log = shop_log(&state, user.tenant_id, q.shop_id, ctx.app_id);
    let (ge, lt) = range(q.days);
    let query = vec![
        ("shop_cipher".to_string(), ctx.cipher.clone()),
        ("sort_field".to_string(), "create_time".to_string()),
        ("sort_order".to_string(), "DESC".to_string()),
        ("create_time_ge".to_string(), ge.to_string()),
        ("create_time_lt".to_string(), lt.to_string()),
        ("page_size".to_string(), "50".to_string()),
    ];
    let v = tiktok::api_call(&state.http, &ctx.app, &ctx.token, "GET", "/finance/202605/payments", &query, None, Some(&log))
        .await
        .map_err(|e| ApiError::bad(e.to_string()))?;
    Ok(ok(v))
}

#[derive(Deserialize)]
pub struct WithdrawalsQuery {
    pub shop_id: Uuid,
    pub types: Option<String>,
}

pub async fn withdrawals(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<WithdrawalsQuery>,
) -> ApiResult<Json<Value>> {
    let ctx = load_shop_ctx(&state, user.tenant_id, q.shop_id).await?;
    let log = shop_log(&state, user.tenant_id, q.shop_id, ctx.app_id);
    let query = vec![
        ("shop_cipher".to_string(), ctx.cipher.clone()),
        ("types".to_string(), q.types.clone().unwrap_or_else(|| "WITHDRAW".to_string())),
        ("page_size".to_string(), "50".to_string()),
    ];
    let v = tiktok::api_call(&state.http, &ctx.app, &ctx.token, "GET", "/finance/202309/withdrawals", &query, None, Some(&log))
        .await
        .map_err(|e| ApiError::bad(e.to_string()))?;
    Ok(ok(json!(v)))
}
