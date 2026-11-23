use crate::{
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    tiktok::{self, TikTokApp},
    AppState,
};
use axum::{
    extract::{Path, Query, State},
    response::Redirect,
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

pub async fn load_app(state: &AppState, app_id: Uuid) -> ApiResult<TikTokApp> {
    let row: Option<(String, String, String, String, String)> = sqlx::query_as(
        "SELECT app_key, app_secret, service_id, api_base_url, auth_base_url FROM platform_apps WHERE id = $1 AND status = 'active'",
    )
    .bind(app_id)
    .fetch_optional(&state.pool)
    .await?;
    let (app_key, app_secret, service_id, api_base_url, auth_base_url) =
        row.ok_or_else(|| ApiError::not_found("platform app not found"))?;
    if app_secret.is_empty() {
        return Err(ApiError::bad("platform app secret is not configured"));
    }
    Ok(TikTokApp { app_key, app_secret, service_id, api_base_url, auth_base_url })
}

pub async fn shop_token(state: &AppState, shop_id: Uuid) -> ApiResult<(String, String)> {
    let row: Option<(String, String)> =
        sqlx::query_as("SELECT access_token, shop_cipher FROM shop_tokens t JOIN shops s ON s.id = t.shop_id WHERE t.shop_id = $1")
            .bind(shop_id)
            .fetch_optional(&state.pool)
            .await?;
    row.ok_or_else(|| ApiError::bad("shop has no token; authorize it first"))
}

pub async fn save_tokens(
    state: &AppState,
    shop_id: Uuid,
    tokens: &tiktok::TokenSet,
) -> Result<(), sqlx::Error> {
    let now = chrono::Utc::now();
    sqlx::query(
        "INSERT INTO shop_tokens (shop_id, access_token, access_token_expires_at, refresh_token, refresh_token_expires_at, granted_scopes, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6, now())
         ON CONFLICT (shop_id) DO UPDATE SET access_token = EXCLUDED.access_token,
           access_token_expires_at = EXCLUDED.access_token_expires_at,
           refresh_token = EXCLUDED.refresh_token,
           refresh_token_expires_at = EXCLUDED.refresh_token_expires_at,
           granted_scopes = EXCLUDED.granted_scopes, updated_at = now()",
    )
    .bind(shop_id)
    .bind(&tokens.access_token)
    .bind(now + chrono::Duration::seconds(tokens.access_token_expire_in))
    .bind(&tokens.refresh_token)
    .bind(now + chrono::Duration::seconds(tokens.refresh_token_expire_in))
    .bind(&tokens.granted_scopes)
    .execute(&state.pool)
    .await?;
    Ok(())
}

// ---------- authorize ----------

#[derive(Deserialize)]
pub struct AuthorizeUrlReq {
    pub platform_app_id: Uuid,
}

pub async fn authorize_url(
    State(state): State<AppState>,
    user: AuthUser,
    Json(req): Json<AuthorizeUrlReq>,
) -> ApiResult<Json<Value>> {
    let app = load_app(&state, req.platform_app_id).await?;
    // TikTok's authorize page only takes service_id; tenant/app context travels in `state`
    // which TikTok echoes back to the redirect URL.
    let url = format!(
        "{}&state={}:{}",
        tiktok::authorize_url(&app),
        user.tenant_id,
        req.platform_app_id
    );
    Ok(ok(json!({"url": url})))
}

#[derive(Deserialize)]
pub struct CallbackQuery {
    pub code: Option<String>,
    pub auth_code: Option<String>,
    pub state: Option<String>,
}

/// Public OAuth callback — must match the Redirect URL registered in Partner Center:
/// https://erp.kuaxixing.com/auth/tiktok/callback
pub async fn tiktok_callback(
    State(state): State<AppState>,
    Query(q): Query<CallbackQuery>,
) -> ApiResult<Redirect> {
    let code = q.code.or(q.auth_code).ok_or_else(|| ApiError::bad("missing authorization code"))?;
    let raw_state = q.state.ok_or_else(|| ApiError::bad("missing state"))?;
    let mut it = raw_state.splitn(2, ':');
    let tenant_id: Uuid = it
        .next()
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| ApiError::bad("bad state"))?;
    let app_id: Uuid = it
        .next()
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| ApiError::bad("bad state"))?;

    let app = load_app(&state, app_id).await?;
    let log = tiktok::ApiLogCtx {
        pool: state.pool.clone(),
        tenant_id: Some(tenant_id),
        shop_id: None,
        platform_app_id: Some(app_id),
        trigger: "auth",
    };
    let tokens = tiktok::exchange_auth_code(&state.http, &app, &code, Some(&log))
        .await
        .map_err(ApiError::from)?;
    let shops = tiktok::get_authorized_shops(&state.http, &app, &tokens.access_token, Some(&log))
        .await
        .map_err(ApiError::from)?;

    let platform_id: Uuid = sqlx::query_scalar("SELECT platform_id FROM platform_apps WHERE id = $1")
        .bind(app_id)
        .fetch_one(&state.pool)
        .await?;

    for s in &shops {
        let ext_id = s.get("id").and_then(|v| v.as_i64()).map(|i| i.to_string())
            .or_else(|| s.get("id").and_then(|v| v.as_str()).map(|x| x.to_string()))
            .unwrap_or_default();
        if ext_id.is_empty() {
            continue;
        }
        let shop_id: Uuid = sqlx::query_scalar(
            "INSERT INTO shops (tenant_id, platform_id, platform_app_id, shop_id_external, shop_cipher, shop_name, shop_code, region, seller_type, status, authorized_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'authorized', now())
             ON CONFLICT (tenant_id, platform_id, shop_id_external) DO UPDATE SET
               shop_cipher = EXCLUDED.shop_cipher, shop_name = EXCLUDED.shop_name,
               shop_code = EXCLUDED.shop_code, region = EXCLUDED.region,
               seller_type = EXCLUDED.seller_type, status = 'authorized',
               authorized_at = now(), updated_at = now()
             RETURNING id",
        )
        .bind(tenant_id)
        .bind(platform_id)
        .bind(app_id)
        .bind(&ext_id)
        .bind(s.get("cipher").and_then(|v| v.as_str()).unwrap_or_default())
        .bind(s.get("name").and_then(|v| v.as_str()).unwrap_or_default())
        .bind(s.get("code").and_then(|v| v.as_str()).unwrap_or_default())
        .bind(s.get("region").and_then(|v| v.as_str()).unwrap_or_default())
        .bind(s.get("seller_type").and_then(|v| v.as_str()).unwrap_or_default())
        .fetch_one(&state.pool)
        .await?;
        save_tokens(&state, shop_id, &tokens).await?;
    }

    Ok(Redirect::to("/shops?authorized=1"))
}

// ---------- shops ----------

pub async fn list_shops(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    let rows: Vec<(Uuid, String, String, String, String, String, Option<chrono::DateTime<chrono::Utc>>, Option<chrono::DateTime<chrono::Utc>>)> =
        sqlx::query_as(
            "SELECT s.id, p.code, s.shop_id_external, s.shop_name, s.region, s.status, s.authorized_at, t.access_token_expires_at
             FROM shops s JOIN platforms p ON p.id = s.platform_id
             LEFT JOIN shop_tokens t ON t.shop_id = s.id
             WHERE s.tenant_id = $1 ORDER BY s.created_at",
        )
        .bind(user.tenant_id)
        .fetch_all(&state.pool)
        .await?;
    Ok(ok(rows
        .iter()
        .map(|r| json!({
            "id": r.0, "platform_code": r.1, "shop_id_external": r.2, "shop_name": r.3,
            "region": r.4, "status": r.5, "authorized_at": r.6, "token_expires_at": r.7
        }))
        .collect::<Vec<_>>()))
}

pub async fn refresh_shop_token(
    State(state): State<AppState>,
    user: AuthUser,
    Path(shop_id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    crate::worker::refresh_shop(&state, user.tenant_id, shop_id)
        .await
        .map_err(ApiError::from)?;
    Ok(ok(json!({"shop_id": shop_id, "refreshed": true})))
}

async fn enqueue_sync(
    state: &AppState,
    tenant_id: Uuid,
    shop_id: Uuid,
    kind: &str,
) -> ApiResult<Json<Value>> {
    // ownership check
    let exists: Option<Uuid> = sqlx::query_scalar("SELECT id FROM shops WHERE id = $1 AND tenant_id = $2")
        .bind(shop_id)
        .bind(tenant_id)
        .fetch_optional(&state.pool)
        .await?;
    if exists.is_none() {
        return Err(ApiError::not_found("shop not found"));
    }
    let job_id: Uuid = sqlx::query_scalar(
        "INSERT INTO sync_jobs (tenant_id, shop_id, kind) VALUES ($1,$2,$3) RETURNING id",
    )
    .bind(tenant_id)
    .bind(shop_id)
    .bind(kind)
    .fetch_one(&state.pool)
    .await?;
    Ok(ok(json!({"job_id": job_id, "status": "pending"})))
}

pub async fn sync_products(
    State(state): State<AppState>,
    user: AuthUser,
    Path(shop_id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    enqueue_sync(&state, user.tenant_id, shop_id, "products").await
}

pub async fn sync_orders(
    State(state): State<AppState>,
    user: AuthUser,
    Path(shop_id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    enqueue_sync(&state, user.tenant_id, shop_id, "orders").await
}
