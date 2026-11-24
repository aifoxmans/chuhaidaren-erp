use crate::{
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    routes::analytics::{load_shop_ctx, shop_log},
    tiktok, AppState,
};
use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

#[derive(Deserialize)]
pub struct ConvQuery {
    pub shop_id: Uuid,
    pub page_token: Option<String>,
}

#[derive(Deserialize)]
pub struct MsgQuery {
    pub shop_id: Uuid,
    pub page_token: Option<String>,
}

#[derive(Deserialize)]
pub struct SendBody {
    pub shop_id: Uuid,
    pub text: String,
}

#[derive(Deserialize)]
pub struct ShopBody {
    pub shop_id: Uuid,
}

/// GET /api/support/conversations — buyer conversations of a shop
/// (GET /customer_service/202309/conversations, page_size max 20).
pub async fn conversations(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<ConvQuery>,
) -> ApiResult<Json<Value>> {
    let ctx = load_shop_ctx(&state, user.tenant_id, q.shop_id).await?;
    let log = shop_log(&state, user.tenant_id, q.shop_id, ctx.app_id);
    let mut query = vec![
        ("shop_cipher".to_string(), ctx.cipher.clone()),
        ("page_size".to_string(), "20".to_string()),
    ];
    if let Some(t) = q.page_token.as_ref().filter(|s| !s.is_empty()) {
        query.push(("page_token".to_string(), t.clone()));
    }
    let v = tiktok::api_call(
        &state.http,
        &ctx.app,
        &ctx.token,
        "GET",
        "/customer_service/202309/conversations",
        &query,
        None,
        Some(&log),
    )
    .await
    .map_err(|e| ApiError::bad(e.to_string()))?;
    Ok(ok(v))
}

/// GET /api/support/conversations/:cid/messages — messages of one conversation
/// (GET /customer_service/202309/conversations/{id}/messages, page_size max 10,
/// newest first; reading does NOT mark messages as read on the platform).
pub async fn messages(
    State(state): State<AppState>,
    user: AuthUser,
    Path(cid): Path<String>,
    Query(q): Query<MsgQuery>,
) -> ApiResult<Json<Value>> {
    let ctx = load_shop_ctx(&state, user.tenant_id, q.shop_id).await?;
    let log = shop_log(&state, user.tenant_id, q.shop_id, ctx.app_id);
    let mut query = vec![
        ("shop_cipher".to_string(), ctx.cipher.clone()),
        ("page_size".to_string(), "10".to_string()),
        ("sort_order".to_string(), "DESC".to_string()),
        ("need_plaintext".to_string(), "true".to_string()),
    ];
    if let Some(t) = q.page_token.as_ref().filter(|s| !s.is_empty()) {
        query.push(("page_token".to_string(), t.clone()));
    }
    let path = format!("/customer_service/202309/conversations/{cid}/messages");
    let v = tiktok::api_call(&state.http, &ctx.app, &ctx.token, "GET", &path, &query, None, Some(&log))
        .await
        .map_err(|e| ApiError::bad(e.to_string()))?;
    Ok(ok(v))
}

/// POST /api/support/conversations/:cid/read — mark buyer messages as read
/// (POST /customer_service/202309/conversations/{id}/messages/read).
pub async fn mark_read(
    State(state): State<AppState>,
    user: AuthUser,
    Path(cid): Path<String>,
    Json(body): Json<ShopBody>,
) -> ApiResult<Json<Value>> {
    let ctx = load_shop_ctx(&state, user.tenant_id, body.shop_id).await?;
    let log = shop_log(&state, user.tenant_id, body.shop_id, ctx.app_id);
    let query = vec![("shop_cipher".to_string(), ctx.cipher.clone())];
    let path = format!("/customer_service/202309/conversations/{cid}/messages/read");
    let v = tiktok::api_call(
        &state.http,
        &ctx.app,
        &ctx.token,
        "POST",
        &path,
        &query,
        Some(json!({})),
        Some(&log),
    )
    .await
    .map_err(|e| ApiError::bad(e.to_string()))?;
    Ok(ok(v))
}

/// POST /api/support/conversations/:cid/send — send a TEXT message as customer
/// service (POST /customer_service/202606/conversations/{id}/messages; the
/// platform requires `content` to be a JSON-serialized string). Buyer messages
/// are marked read first, per the platform's own guidance (best-effort).
pub async fn send_message(
    State(state): State<AppState>,
    user: AuthUser,
    Path(cid): Path<String>,
    Json(body): Json<SendBody>,
) -> ApiResult<Json<Value>> {
    let text = body.text.trim().to_string();
    if text.is_empty() {
        return Err(ApiError::bad("message text is empty"));
    }
    if text.chars().count() > 2000 {
        return Err(ApiError::bad("message text too long (max 2000 chars)"));
    }
    let ctx = load_shop_ctx(&state, user.tenant_id, body.shop_id).await?;
    let log = shop_log(&state, user.tenant_id, body.shop_id, ctx.app_id);
    let query = vec![("shop_cipher".to_string(), ctx.cipher.clone())];
    let read_path = format!("/customer_service/202309/conversations/{cid}/messages/read");
    let _ = tiktok::api_call(
        &state.http,
        &ctx.app,
        &ctx.token,
        "POST",
        &read_path,
        &query,
        Some(json!({})),
        Some(&log),
    )
    .await;
    let content = json!({ "content": text }).to_string();
    let path = format!("/customer_service/202606/conversations/{cid}/messages");
    let v = tiktok::api_call(
        &state.http,
        &ctx.app,
        &ctx.token,
        "POST",
        &path,
        &query,
        Some(json!({
            "type": "TEXT",
            "content": content,
            "sender_role": "CUSTOMER_SERVICE",
        })),
        Some(&log),
    )
    .await
    .map_err(|e| ApiError::bad(e.to_string()))?;
    Ok(ok(v))
}
