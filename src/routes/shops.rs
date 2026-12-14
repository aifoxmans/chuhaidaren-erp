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
    let row: Option<(String, String, String, String, String, String, Option<String>)> = sqlx::query_as(
        "SELECT app_key, app_secret, service_id, api_base_url, auth_base_url, secret_enc, proxy_enc FROM platform_apps WHERE id = $1 AND status = 'active'",
    )
    .bind(app_id)
    .fetch_optional(&state.pool)
    .await?;
    let (app_key, legacy, service_id, api_base_url, auth_base_url, secret_enc, proxy_enc) =
        row.ok_or_else(|| ApiError::not_found("platform app not found"))?;
    let app_secret = super::platform_apps::secret(state, &secret_enc, legacy)?;
    let http_override = proxy_enc.as_deref().map(|key| super::business_proxy::client_for(state, Some(key))).transpose()?;
    if app_secret.is_empty() {
        return Err(ApiError::bad("platform app secret is not configured"));
    }
    Ok(TikTokApp { http_override, app_key, app_secret, service_id, api_base_url, auth_base_url })
}

async fn read_shop_token(
    state: &AppState,
    shop_id: Uuid,
    app_id: Uuid,
) -> ApiResult<Option<(String, String, chrono::DateTime<chrono::Utc>, Uuid)>> {
    Ok(sqlx::query_as(
        "SELECT t.access_token, s.shop_cipher, t.access_token_expires_at, s.tenant_id \
         FROM shop_tokens t JOIN eligible_app_shops s ON s.id = t.shop_id WHERE t.shop_id = $1 AND s.platform_app_id=$2",
    )
    .bind(shop_id).bind(app_id)
    .fetch_optional(&state.pool)
    .await?)
}

pub async fn shop_token(state: &AppState, shop_id: Uuid, app_id: Uuid) -> ApiResult<(String, String)> {
    let row = read_shop_token(state, shop_id, app_id).await?;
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
                    read_shop_token(state, shop_id, app_id).await?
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
    tx: &mut sqlx::Transaction<'_,sqlx::Postgres>,
    shop_id: Uuid,
    tokens: &tiktok::TokenSet,
) -> Result<(), sqlx::Error> {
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
    .bind(tokens.access_token_expires_at)
    .bind(&tokens.refresh_token)
    .bind(tokens.refresh_token_expires_at)
    .bind(&tokens.granted_scopes)
    .execute(&mut **tx)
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
    super::platform_apps::authorize(&state, req.platform_app_id, user.tenant_id, false).await?;
    let app = load_app(&state, req.platform_app_id).await?;
    let nonce = Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO oauth_states(state,tenant_id,platform_app_id,kind) VALUES ($1,$2,$3,'seller')")
        .bind(&nonce).bind(user.tenant_id).bind(req.platform_app_id).execute(&state.pool).await?;
    let url = format!("{}&state={}",tiktok::authorize_url(&app),nonce);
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
    // Consume the server-issued state and record its callback in a single statement.
    let callback: Option<(Uuid,String)> = sqlx::query_as(
        "WITH issued AS (UPDATE oauth_states SET used_at=now() WHERE state=$1 AND used_at IS NULL
         AND created_at>now()-interval '30 minutes' RETURNING tenant_id,platform_app_id,kind)
         INSERT INTO oauth_callbacks (tenant_id,platform_app_id,kind,auth_code)
         SELECT tenant_id,platform_app_id,kind,$2 FROM issued RETURNING id,kind")
        .bind(raw_state).bind(code).fetch_optional(&state.pool).await.ok().flatten();
    let Some((cb_id,kind))=callback else { return Redirect::to("/shops?authorized=0"); };
    // Inline attempt; failures stay recorded and the worker keeps retrying.
    let _ = process_oauth_callback(&state, cb_id).await;
    let status: Option<String> = sqlx::query_scalar("SELECT status FROM oauth_callbacks WHERE id = $1")
        .bind(cb_id)
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten();
    let page=if kind=="creator" {"creators"} else {"shops"};
    Redirect::to(&format!("/{page}?authorized={}",u8::from(status.as_deref()==Some("succeeded"))))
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
        super::platform_apps::authorize(state,app_id,tenant_id,false).await.map_err(|e|e.msg)?;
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
            tiktok::TokenSet {
                access_token: at,
                access_token_expires_at: at_exp.unwrap_or_else(chrono::Utc::now),
                refresh_token: rt,
                refresh_token_expires_at: rt_exp.unwrap_or_else(chrono::Utc::now),
                granted_scopes: scopes.clone(),
                seller_name: String::new(),
                seller_base_region: String::new(),
                open_id: String::new(),
            }
        } else {
            let t = tiktok::exchange_auth_code(&state.http, &app, &code, Some(&log))
                .await
                .map_err(|e| e.to_string())?;
            let _ = sqlx::query(
                "UPDATE oauth_callbacks SET access_token = $1, access_token_expires_at = $2,
                        refresh_token = $3, refresh_token_expires_at = $4, granted_scopes = $5, updated_at = now()
                 WHERE id = $6",
            )
            .bind(&t.access_token)
            .bind(t.access_token_expires_at)
            .bind(&t.refresh_token)
            .bind(t.refresh_token_expires_at)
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
        let mut linked = 0;
        for s in &shops {
            let ext_id = s.get("id").and_then(|v| v.as_i64()).map(|i| i.to_string())
                .or_else(|| s.get("id").and_then(|v| v.as_str()).map(|x| x.to_string()))
                .unwrap_or_default();
            if ext_id.is_empty() {
                continue;
            }
            let mut tx=state.pool.begin().await.map_err(|e|e.to_string())?;
            let shop_id: Option<Uuid> = sqlx::query_scalar(
                "INSERT INTO shops (tenant_id, platform_id, platform_app_id, shop_id_external, shop_cipher, shop_name, shop_code, region, seller_type, status, authorized_at)
                 SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,'authorized',now() FROM platform_apps a WHERE a.id=$3 AND a.status='active' AND app_allows(a.allowed_tenants,a.allowed_shops,$1,$4)
                 ON CONFLICT (tenant_id, platform_id, shop_id_external) DO UPDATE SET
                   platform_app_id = EXCLUDED.platform_app_id, shop_cipher = EXCLUDED.shop_cipher, shop_name = EXCLUDED.shop_name,
                   shop_code = EXCLUDED.shop_code, region = EXCLUDED.region,
                   seller_type = EXCLUDED.seller_type, status = 'authorized',
                   webhook_checked_at = NULL, webhook_status = 'pending', webhook_error = NULL,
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
            .fetch_optional(&mut *tx).await.map_err(|e|e.to_string())?;
            if let Some(shop_id)=shop_id {
                save_tokens(&mut tx, shop_id, &tokens).await.map_err(|e|e.to_string())?;
                tx.commit().await.map_err(|e|e.to_string())?;
                linked+=1;
            }
        }
        if linked==0 {
            sqlx::query("UPDATE oauth_callbacks SET status='denied',auth_code='',access_token=NULL,refresh_token=NULL,error='授权结果没有符合应用白名单的店铺',updated_at=now() WHERE id=$1")
                .bind(cb_id).execute(&state.pool).await.map_err(|e|e.to_string())?;
            return Err("授权结果没有符合应用白名单的店铺".into());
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
                "UPDATE oauth_callbacks SET status = 'failed', error = $1, updated_at = now() WHERE id = $2 AND status <> 'denied'",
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
    let rows: Vec<(Uuid, String, String, String, String, String, Option<chrono::DateTime<chrono::Utc>>, Option<chrono::DateTime<chrono::Utc>>, String, Option<String>, Option<chrono::DateTime<chrono::Utc>>)> =
        sqlx::query_as(
            "SELECT s.id, p.code, s.shop_id_external, s.shop_name, s.region, s.status, s.authorized_at, t.access_token_expires_at, s.webhook_status, s.webhook_error, s.webhook_checked_at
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
            "region": r.4, "status": r.5, "authorized_at": r.6, "token_expires_at": r.7, "webhook_status": r.8, "webhook_error": r.9, "webhook_checked_at": r.10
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

pub async fn order_sync_status(
    State(state): State<AppState>,
    user: AuthUser,
    Path((shop_id, job_id)): Path<(Uuid, Uuid)>,
) -> ApiResult<Json<Value>> {
    let (status, fetched): (String, i64) = sqlx::query_as(
        "SELECT status, fetched_count FROM sync_jobs WHERE id=$1 AND shop_id=$2 AND tenant_id=$3 AND kind='orders'"
    ).bind(job_id).bind(shop_id).bind(user.tenant_id).fetch_optional(&state.pool).await?
        .ok_or_else(|| ApiError::not_found("未找到订单同步任务"))?;
    Ok(ok(json!({"status": status, "fetched_count": fetched})))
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
#[derive(Deserialize)]
pub struct AppList {kind:Option<String>}
pub async fn list_authorize_apps(
    State(state): State<AppState>,
    user: AuthUser, Query(q): Query<AppList>,
) -> ApiResult<Json<Value>> {
    let rows: Vec<(Uuid, String, String,String)> = sqlx::query_as(
        "SELECT pa.id, pa.region, p.code, COALESCE(NULLIF(pa.name,''),pa.app_key) FROM platform_apps pa JOIN platforms p ON p.id = pa.platform_id WHERE pa.status='active' AND p.enabled AND p.code='tiktok_shop' AND app_allows(pa.allowed_tenants,pa.allowed_shops,$1,$2) ORDER BY pa.created_at",
    )
    .bind(user.tenant_id).bind(if q.kind.as_deref()==Some("creator"){Some("")}else{None}).fetch_all(&state.pool)
    .await?;
    Ok(ok(rows
        .iter()
        .map(|r| json!({"id": r.0, "region": r.1, "platform_code": r.2, "name":r.3}))
        .collect::<Vec<_>>()))
}
