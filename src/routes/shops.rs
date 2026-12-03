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

async fn read_shop_token(
    state: &AppState,
    shop_id: Uuid,
) -> ApiResult<Option<(String, String, chrono::DateTime<chrono::Utc>, Uuid)>> {
    Ok(sqlx::query_as(
        "SELECT t.access_token, s.shop_cipher, t.access_token_expires_at, s.tenant_id \
         FROM shop_tokens t JOIN shops s ON s.id = t.shop_id WHERE t.shop_id = $1",
    )
    .bind(shop_id)
    .fetch_optional(&state.pool)
    .await?)
}

pub async fn shop_token(state: &AppState, shop_id: Uuid) -> ApiResult<(String, String)> {
    let row = read_shop_token(state, shop_id).await?;
    let (access_token, cipher, expires_at, tenant_id) =
        row.ok_or_else(|| ApiError::bad("shop has no token; authorize it first"))?;
    // Self-heal: if the stored access token is expired (or about to expire),
    // refresh it on the spot instead of surfacing the platform's 105002
    // "Expired credentials" error to the caller. If the refresh itself fails
    // (e.g. the refresh token is dead), fall through with the old token so the
    // platform error and its API log still show the real cause.
    if expires_at < chrono::Utc::now() + chrono::Duration::minutes(5) {
        match crate::worker::refresh_shop(state, tenant_id, shop_id).await {
            Ok(()) => {
                if let Some((fresh_token, fresh_cipher, _, _)) =
                    read_shop_token(state, shop_id).await?
                {
                    return Ok((fresh_token, fresh_cipher));
                }
            }
            Err(e) => {
                tracing::warn!("on-demand token refresh failed for shop {shop_id}: {e}");
            }
        }
    }
    Ok((access_token, cipher))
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
///
/// The callback is durable: the code is persisted first, tokens are stored
/// the moment they are exchanged, and completion is retried by a background
/// worker if any step fails — the user's browser only ever sees a redirect
/// back to the shops page, never a raw error, and a mid-flow failure no
/// longer loses the authorization.
pub async fn tiktok_callback(
    State(state): State<AppState>,
    Query(q): Query<CallbackQuery>,
) -> Redirect {
    let Some(code) = q.code.or(q.auth_code) else {
        return Redirect::to("/shops?authorized=0");
    };
    let Some(raw_state) = q.state else {
        return Redirect::to("/shops?authorized=0");
    };
    // Creator flow: the state is a server-issued, single-use token stored in
    // oauth_states (TikTok's creator auth endpoint requires such a state and
    // uses a different link format from the seller flow). A match here means
    // this callback is a creator authorization, regardless of its shape.
    let creator_state: Option<(Uuid, Uuid)> = sqlx::query_as(
        "SELECT tenant_id, platform_app_id FROM oauth_states WHERE state = $1 AND kind = 'creator' AND used_at IS NULL",
    )
    .bind(&raw_state)
    .fetch_optional(&state.pool)
    .await
    .ok()
    .flatten();
    if let Some((tenant_id, app_id)) = creator_state {
        let _ = sqlx::query("UPDATE oauth_states SET used_at = now() WHERE state = $1")
            .bind(&raw_state)
            .execute(&state.pool)
            .await;
        let cb_id: Option<Uuid> = sqlx::query_scalar(
            "INSERT INTO oauth_callbacks (tenant_id, platform_app_id, auth_code, kind) VALUES ($1,$2,$3,'creator') RETURNING id",
        )
        .bind(tenant_id)
        .bind(app_id)
        .bind(&code)
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten();
        let Some(cb_id) = cb_id else {
            return Redirect::to("/creators?authorized=0");
        };
        let _ = crate::routes::creators::process_creator_callback(&state, cb_id).await;
        let status: Option<String> = sqlx::query_scalar("SELECT status FROM oauth_callbacks WHERE id = $1")
            .bind(cb_id)
            .fetch_optional(&state.pool)
            .await
            .ok()
            .flatten();
        return if status.as_deref() == Some("succeeded") {
            Redirect::to("/creators?authorized=1")
        } else {
            Redirect::to("/creators?authorized=0")
        };
    }
    let mut it = raw_state.splitn(2, ':');
    let (Some(tenant_id), Some(app_id)) = (
        it.next().and_then(|x| x.parse::<Uuid>().ok()),
        it.next().and_then(|x| x.parse::<Uuid>().ok()),
    ) else {
        return Redirect::to("/shops?authorized=0");
    };
    let cb_id: Option<Uuid> = sqlx::query_scalar(
        "INSERT INTO oauth_callbacks (tenant_id, platform_app_id, auth_code) VALUES ($1,$2,$3) RETURNING id",
    )
    .bind(tenant_id)
    .bind(app_id)
    .bind(&code)
    .fetch_optional(&state.pool)
    .await
    .ok()
    .flatten();
    let Some(cb_id) = cb_id else {
        return Redirect::to("/shops?authorized=0");
    };
    // Inline attempt; failures stay recorded and the worker keeps retrying.
    let _ = process_oauth_callback(&state, cb_id).await;
    let status: Option<String> = sqlx::query_scalar("SELECT status FROM oauth_callbacks WHERE id = $1")
        .bind(cb_id)
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten();
    if status.as_deref() == Some("succeeded") {
        Redirect::to("/shops?authorized=1")
    } else {
        Redirect::to("/shops?authorized=0")
    }
}

/// Drive one persisted callback to completion. Resumes from stored tokens
/// when the exchange already happened, so a retry never needs a fresh code.
pub async fn process_oauth_callback(state: &AppState, cb_id: Uuid) -> Result<(), String> {
    let row: Option<(
        Uuid, Uuid, String, String, Option<String>,
        Option<chrono::DateTime<chrono::Utc>>, Option<String>,
        Option<chrono::DateTime<chrono::Utc>>, String,
    )> = sqlx::query_as(
        "SELECT tenant_id, platform_app_id, auth_code, status, access_token, access_token_expires_at,
                refresh_token, refresh_token_expires_at, granted_scopes
         FROM oauth_callbacks WHERE id = $1",
    )
    .bind(cb_id)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| e.to_string())?;
    let Some((tenant_id, app_id, code, status, at, at_exp, rt, rt_exp, scopes)) = row else {
        return Err("callback not found".into());
    };
    if status == "succeeded" {
        return Ok(());
    }
    let kind: Option<String> = sqlx::query_scalar("SELECT kind FROM oauth_callbacks WHERE id = $1")
        .bind(cb_id)
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten();
    if kind.as_deref() == Some("creator") {
        return crate::routes::creators::process_creator_callback(state, cb_id).await;
    }
    let _ = sqlx::query(
        "UPDATE oauth_callbacks SET status = 'processing', attempts = attempts + 1, updated_at = now() WHERE id = $1",
    )
    .bind(cb_id)
    .execute(&state.pool)
    .await;

    let outcome: Result<(), String> = async {
        let app = load_app(state, app_id).await.map_err(|e| e.msg.clone())?;
        let log = tiktok::ApiLogCtx {
            pool: state.pool.clone(),
            tenant_id: Some(tenant_id),
            shop_id: None,
            platform_app_id: Some(app_id),
            trigger: "auth",
        };
        // Step 1: tokens — exchange once, then persist immediately.
        let tokens = if let (Some(at), Some(rt)) = (at.clone(), rt.clone()) {
            let now = chrono::Utc::now();
            tiktok::TokenSet {
                access_token: at,
                access_token_expire_in: at_exp.map(|t| (t - now).num_seconds()).unwrap_or(0),
                refresh_token: rt,
                refresh_token_expire_in: rt_exp.map(|t| (t - now).num_seconds()).unwrap_or(0),
                granted_scopes: scopes.clone(),
                seller_name: String::new(),
                seller_base_region: String::new(),
                open_id: String::new(),
            }
        } else {
            let t = tiktok::exchange_auth_code(&state.http, &app, &code, Some(&log))
                .await
                .map_err(|e| e.to_string())?;
            let now = chrono::Utc::now();
            let _ = sqlx::query(
                "UPDATE oauth_callbacks SET access_token = $1, access_token_expires_at = $2,
                        refresh_token = $3, refresh_token_expires_at = $4, granted_scopes = $5, updated_at = now()
                 WHERE id = $6",
            )
            .bind(&t.access_token)
            .bind(now + chrono::Duration::seconds(t.access_token_expire_in))
            .bind(&t.refresh_token)
            .bind(now + chrono::Duration::seconds(t.refresh_token_expire_in))
            .bind(&t.granted_scopes)
            .bind(cb_id)
            .execute(&state.pool)
            .await;
            t
        };
        // Step 2: authorized shops -> upsert + save tokens per shop.
        let shops = tiktok::get_authorized_shops(&state.http, &app, &tokens.access_token, Some(&log))
            .await
            .map_err(|e| e.to_string())?;
        let platform_id: Uuid = sqlx::query_scalar("SELECT platform_id FROM platform_apps WHERE id = $1")
            .bind(app_id)
            .fetch_one(&state.pool)
            .await
            .map_err(|e| e.to_string())?;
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
            .await
            .map_err(|e| e.to_string())?;
            save_tokens(state, shop_id, &tokens).await.map_err(|e| e.to_string())?;
        }
        Ok(())
    }
    .await;

    match outcome {
        Ok(()) => {
            let _ = sqlx::query(
                "UPDATE oauth_callbacks SET status = 'succeeded', error = NULL, updated_at = now() WHERE id = $1",
            )
            .bind(cb_id)
            .execute(&state.pool)
            .await;
            Ok(())
        }
        Err(e) => {
            let _ = sqlx::query(
                "UPDATE oauth_callbacks SET status = 'failed', error = $1, updated_at = now() WHERE id = $2",
            )
            .bind(&e)
            .bind(cb_id)
            .execute(&state.pool)
            .await;
            Err(e)
        }
    }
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

/// Tenant-safe app picker for the authorize button: ids and regions only,
/// no credentials or config (the full platform-app list is admin-only).
pub async fn list_authorize_apps(
    State(state): State<AppState>,
    _user: AuthUser,
) -> ApiResult<Json<Value>> {
    let rows: Vec<(Uuid, String, String)> = sqlx::query_as(
        "SELECT pa.id, pa.region, p.code FROM platform_apps pa JOIN platforms p ON p.id = pa.platform_id WHERE pa.status = 'active' ORDER BY pa.created_at",
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(ok(rows
        .iter()
        .map(|r| json!({"id": r.0, "region": r.1, "platform_code": r.2}))
        .collect::<Vec<_>>()))
}
