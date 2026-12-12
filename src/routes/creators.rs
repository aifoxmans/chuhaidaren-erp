use crate::{
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    routes::shops::load_app,
    tiktok::{self},
    AppState,
};
use axum::{extract::{Path, State}, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

// ---------- creator tokens ----------

pub async fn creator_token(state: &AppState, creator_id: Uuid) -> ApiResult<String> {
    let row: Option<(String, Option<chrono::DateTime<chrono::Utc>>, Uuid)> = sqlx::query_as(
        "SELECT t.access_token, t.access_token_expires_at, c.tenant_id
         FROM creator_tokens t JOIN eligible_app_creators c ON c.id = t.creator_id
         WHERE t.creator_id = $1",
    )
    .bind(creator_id)
    .fetch_optional(&state.pool)
    .await?;
    let (access_token, expires_at, tenant_id) =
        row.ok_or_else(|| ApiError::bad("creator has no token; authorize it first"))?;
    // Self-heal, mirroring shops::shop_token: if the stored access token is
    // expired (or about to expire), refresh it on the spot instead of
    // surfacing the platform's 105002. If the refresh itself fails (dead
    // refresh token), fall through with the old token so the real platform
    // error still shows. Every creator-token consumer (profile refresh,
    // content posting, live stats) gets this, not just one handler.
    let expiring = expires_at
        .map(|e| e < chrono::Utc::now() + chrono::Duration::minutes(5))
        .unwrap_or(true);
    if expiring {
        match crate::worker::refresh_creator(state, tenant_id, creator_id).await {
            Ok(()) => {
                if let Some(fresh) = sqlx::query_scalar::<_, String>(
                    "SELECT access_token FROM creator_tokens JOIN eligible_app_creators c ON c.id=creator_id WHERE creator_id = $1",
                )
                .bind(creator_id)
                .fetch_optional(&state.pool)
                .await?
                {
                    return Ok(fresh);
                }
            }
            Err(e) => {
                tracing::warn!("on-demand token refresh failed for creator {creator_id}: {e}");
            }
        }
    }
    Ok(access_token)
}

pub async fn save_creator_tokens(
    state: &AppState,
    creator_id: Uuid,
    tokens: &tiktok::TokenSet,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO creator_tokens (creator_id, access_token, access_token_expires_at, refresh_token, refresh_token_expires_at, granted_scopes, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6, now())
         ON CONFLICT (creator_id) DO UPDATE SET access_token = EXCLUDED.access_token,
           access_token_expires_at = EXCLUDED.access_token_expires_at,
           refresh_token = EXCLUDED.refresh_token,
           refresh_token_expires_at = EXCLUDED.refresh_token_expires_at,
           granted_scopes = EXCLUDED.granted_scopes, updated_at = now()",
    )
    .bind(creator_id)
    .bind(&tokens.access_token)
    .bind(tokens.access_token_expires_at)
    .bind(&tokens.refresh_token)
    .bind(tokens.refresh_token_expires_at)
    .bind(&tokens.granted_scopes)
    .execute(&state.pool)
    .await?;
    Ok(())
}

// ---------- authorize ----------

#[derive(Deserialize)]
pub struct CreatorAuthorizeReq {
    pub platform_app_id: Uuid,
}

/// Creator authorization link (TikTok creator authorization guide):
/// https://shop.tiktok.com/alliance/creator/auth?app_key={app_key}&state={state}
/// Unlike the seller link (service_id based), the creator link is app_key
/// based and REQUIRES a server-generated state, which we store single-use
/// in oauth_states and validate on callback.
pub async fn creator_authorize_url(
    State(state): State<AppState>,
    user: AuthUser,
    Json(req): Json<CreatorAuthorizeReq>,
) -> ApiResult<Json<Value>> {
    super::platform_apps::authorize(&state,req.platform_app_id,user.tenant_id,true).await?;
    let app = load_app(&state, req.platform_app_id).await?;
    let state_token = format!(
        "{}{}",
        Uuid::new_v4().simple(),
        Uuid::new_v4().simple()
    );
    sqlx::query(
        "INSERT INTO oauth_states (state, tenant_id, platform_app_id, kind) VALUES ($1,$2,$3,'creator')",
    )
    .bind(&state_token)
    .bind(user.tenant_id)
    .bind(req.platform_app_id)
    .execute(&state.pool)
    .await?;
    let url = format!(
        "https://shop.tiktok.com/alliance/creator/auth?app_key={}&state={}",
        app.app_key, state_token
    );
    Ok(ok(json!({"url": url})))
}

/// Drive one persisted creator callback to completion. Mirrors the seller
/// flow's durability: tokens (and the creator open_id) are persisted the
/// moment they are exchanged, so the background retry never needs a fresh
/// code. Called from the OAuth callback handler and, via the kind dispatch
/// in shops::process_oauth_callback, from the retry worker.
pub async fn process_creator_callback(state: &AppState, cb_id: Uuid) -> Result<(), String> {
    let row: Option<(
        Uuid, Uuid, String, String, Option<String>,
        Option<chrono::DateTime<chrono::Utc>>, Option<String>,
        Option<chrono::DateTime<chrono::Utc>>, String, Option<String>,
    )> = sqlx::query_as(
        "SELECT tenant_id, platform_app_id, auth_code, status, access_token, access_token_expires_at,
                refresh_token, refresh_token_expires_at, granted_scopes, subject_open_id
         FROM oauth_callbacks WHERE id = $1",
    )
    .bind(cb_id)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| e.to_string())?;
    let Some((tenant_id, app_id, code, status, at, at_exp, rt, rt_exp, scopes, subject)) = row else {
        return Err("callback not found".into());
    };
    if status == "succeeded" {
        return Ok(());
    }
    let _ = sqlx::query(
        "UPDATE oauth_callbacks SET status = 'processing', attempts = attempts + 1, updated_at = now() WHERE id = $1",
    )
    .bind(cb_id)
    .execute(&state.pool)
    .await;

    let outcome: Result<(), String> = async {
        super::platform_apps::authorize(state,app_id,tenant_id,true).await.map_err(|e|e.msg)?;
        let app = load_app(state, app_id).await.map_err(|e| e.msg.clone())?;
        let log = tiktok::ApiLogCtx {
            pool: state.pool.clone(),
            tenant_id: Some(tenant_id),
            shop_id: None,
            platform_app_id: Some(app_id),
            trigger: "auth",
        };
        // Step 1: tokens — exchange once, persist immediately (incl. open_id).
        let (tokens, open_id) = if let (Some(at), Some(rt)) = (at.clone(), rt.clone()) {
            (
                tiktok::TokenSet {
                    access_token: at,
                    access_token_expires_at: at_exp.unwrap_or_else(chrono::Utc::now),
                    refresh_token: rt,
                    refresh_token_expires_at: rt_exp.unwrap_or_else(chrono::Utc::now),
                    granted_scopes: scopes.clone(),
                    seller_name: String::new(),
                    seller_base_region: String::new(),
                    open_id: subject.clone().unwrap_or_default(),
                },
                subject.clone().unwrap_or_default(),
            )
        } else {
            let t = tiktok::exchange_auth_code(&state.http, &app, &code, Some(&log))
                .await
                .map_err(|e| e.to_string())?;
            let _ = sqlx::query(
                "UPDATE oauth_callbacks SET access_token = $1, access_token_expires_at = $2,
                        refresh_token = $3, refresh_token_expires_at = $4, granted_scopes = $5,
                        subject_open_id = $6, updated_at = now()
                 WHERE id = $7",
            )
            .bind(&t.access_token)
            .bind(t.access_token_expires_at)
            .bind(&t.refresh_token)
            .bind(t.refresh_token_expires_at)
            .bind(&t.granted_scopes)
            .bind(if t.open_id.is_empty() { None } else { Some(t.open_id.clone()) })
            .bind(cb_id)
            .execute(&state.pool)
            .await;
            let oid = t.open_id.clone();
            (t, oid)
        };
        // Step 2: creator profile (best-effort enrichment; identity falls back
        // to the token's open_id). Profile failure must not lose the grant.
        let profile = tiktok::get_creator_profile(&state.http, &app, &tokens.access_token, Some(&log))
            .await
            .unwrap_or(Value::Null);
        let p = find_profile(&profile);
        let username = pick(&p, &["username", "user_name", "creator_username"]);
        let nickname = pick(&p, &["nickname", "nick_name", "display_name", "name"]);
        let avatar = pick_image(&p, &["avatar_url", "avatar", "avatar_uri", "profile_image_url"]);
        let region = pick(&p, &["selection_region", "region", "sales_region"]);
        let open_id = if !open_id.is_empty() {
            open_id
        } else {
            pick(&p, &["open_id", "creator_open_id", "id"])
        };
        if open_id.is_empty() {
            return Err("could not determine creator open_id from token or profile".into());
        }
        let creator_id: Uuid = sqlx::query_scalar(
            "INSERT INTO creators (tenant_id, platform_app_id, creator_open_id, username, nickname, avatar_url, selection_region, status, authorized_at)
             SELECT $1,$2,$3,$4,$5,$6,$7,'authorized',now() FROM platform_apps a WHERE a.id=$2 AND a.status='active' AND app_allows(a.allowed_tenants,a.allowed_shops,$1,'')
             ON CONFLICT (tenant_id, platform_app_id, creator_open_id) DO UPDATE SET
               username = CASE WHEN EXCLUDED.username <> '' THEN EXCLUDED.username ELSE creators.username END,
               nickname = CASE WHEN EXCLUDED.nickname <> '' THEN EXCLUDED.nickname ELSE creators.nickname END,
               avatar_url = CASE WHEN EXCLUDED.avatar_url <> '' THEN EXCLUDED.avatar_url ELSE creators.avatar_url END,
               selection_region = CASE WHEN EXCLUDED.selection_region <> '' THEN EXCLUDED.selection_region ELSE creators.selection_region END,
               status = 'authorized', authorized_at = now(), updated_at = now()
             RETURNING id",
        )
        .bind(tenant_id)
        .bind(app_id)
        .bind(&open_id)
        .bind(&username)
        .bind(&nickname)
        .bind(&avatar)
        .bind(&region)
        .fetch_one(&state.pool)
        .await
        .map_err(|e| e.to_string())?;
        save_creator_tokens(state, creator_id, &tokens).await.map_err(|e| e.to_string())?;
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

/// Locate the profile object inside the ( variably shaped ) response data.
fn find_profile(v: &Value) -> Value {
    // get_creator_profile goes through api_call, which already returns the
    // envelope's `data` level — descending into v["data"] again yields Null
    // and every pick comes back empty (this is why authorized creators had
    // no name/avatar: extraction never matched, at grant time or on
    // refresh). Accept either level, then the known nesting keys.
    let root = if v.get("data").is_some_and(|d| d.is_object()) && v.get("code").is_some() {
        v.get("data").cloned().unwrap_or(Value::Null)
    } else {
        v.clone()
    };
    for key in ["creator_profile", "profile", "creator"] {
        if let Some(p) = root.get(key) {
            if p.is_object() {
                return p.clone();
            }
        }
    }
    root
}

fn pick(v: &Value, keys: &[&str]) -> String {
    for k in keys {
        if let Some(s) = v.get(k).and_then(|x| x.as_str()) {
            if !s.is_empty() {
                return s.to_string();
            }
        }
    }
    String::new()
}

/// pick() variant for image fields: the value may be a nested image object
/// ({urls[], thumb_urls[], url}) instead of a plain string — the same OEC
/// shape that broke bestselling images.
fn pick_image(v: &Value, keys: &[&str]) -> String {
    for k in keys {
        if let Some(x) = v.get(k) {
            let u = crate::worker::img_from(x);
            if u.starts_with("http") {
                return u;
            }
        }
    }
    String::new()
}

// ---------- creators ----------

pub async fn list_creators(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    let rows: Vec<(Uuid, String, String, String, String, String, String, Option<chrono::DateTime<chrono::Utc>>, Option<chrono::DateTime<chrono::Utc>>)> =
        sqlx::query_as(
            "SELECT c.id, c.creator_open_id, c.username, c.nickname, c.avatar_url, c.selection_region, c.status, c.authorized_at, t.access_token_expires_at
             FROM creators c LEFT JOIN creator_tokens t ON t.creator_id = c.id
             WHERE c.tenant_id = $1 ORDER BY c.created_at,c.id",
        )
        .bind(user.tenant_id)
        .fetch_all(&state.pool)
        .await?;
    Ok(ok(rows
        .iter()
        .map(|r| json!({
            "id": r.0, "creator_open_id": r.1, "username": r.2, "nickname": r.3,
            "avatar_url": r.4, "selection_region": r.5, "status": r.6,
            "authorized_at": r.7, "token_expires_at": r.8
        }))
        .collect::<Vec<_>>()))
}

pub async fn refresh_creator_token(
    State(state): State<AppState>,
    user: AuthUser,
    Path(creator_id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    crate::worker::refresh_creator(&state, user.tenant_id, creator_id)
        .await
        .map_err(ApiError::from)?;
    Ok(ok(json!({"creator_id": creator_id, "refreshed": true})))
}

/// Re-fetch the creator's profile with the stored creator token and backfill
/// username / avatar_url / selection_region, so creators authorized before
/// profile capture worked (or whose profile call failed at grant time) gain
/// a name and avatar WITHOUT re-authorizing. The official profile shape
/// (GET /affiliate_creator/202508/profiles) has no nickname field — username
/// is the display name; avatar is a nested {url} object. Only non-empty
/// values overwrite: a partial profile must never blank out stored data.
pub async fn refresh_creator_profile(
    State(state): State<AppState>,
    user: AuthUser,
    Path(creator_id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let app_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT platform_app_id FROM creators WHERE id = $1 AND tenant_id = $2",
    )
    .bind(creator_id)
    .bind(user.tenant_id)
    .fetch_optional(&state.pool)
    .await?;
    let app_id = app_id.ok_or_else(|| ApiError::not_found("creator not found"))?;
    let app = load_app(&state, app_id).await?;
    let token = creator_token(&state, creator_id).await?;
    let log = tiktok::ApiLogCtx {
        pool: state.pool.clone(),
        tenant_id: Some(user.tenant_id),
        shop_id: None,
        platform_app_id: Some(app_id),
        trigger: "manual",
    };
    let profile = tiktok::get_creator_profile(&state.http, &app, &token, Some(&log))
        .await
        .map_err(|e| ApiError::bad(e.to_string()))?;
    let p = find_profile(&profile);
    let username = pick(&p, &["username", "user_name", "creator_username"]);
    let avatar = pick_image(&p, &["avatar_url", "avatar", "avatar_uri", "profile_image_url"]);
    let region = pick(&p, &["selection_region", "region", "sales_region"]);
    if username.is_empty() && avatar.is_empty() {
        // Surface the real shape instead of a silent no-op: if the platform
        // profile fields ever move again, the excerpt shows where they went.
        let raw = serde_json::to_string(&profile).unwrap_or_default();
        let mut end = raw.len().min(400);
        while end > 0 && !raw.is_char_boundary(end) {
            end -= 1;
        }
        return Err(ApiError::bad(format!(
            "profile response carried no username/avatar; raw excerpt: {}",
            &raw[..end]
        )));
    }
    sqlx::query(
        "UPDATE creators SET
           username = CASE WHEN $2 <> '' THEN $2 ELSE username END,
           avatar_url = CASE WHEN $3 <> '' THEN $3 ELSE avatar_url END,
           selection_region = CASE WHEN $4 <> '' THEN $4 ELSE selection_region END,
           updated_at = now()
         WHERE id = $1 AND tenant_id = $5",
    )
    .bind(creator_id)
    .bind(&username)
    .bind(&avatar)
    .bind(&region)
    .bind(user.tenant_id)
    .execute(&state.pool)
    .await?;
    Ok(ok(json!({
        "creator_id": creator_id,
        "username": username,
        "avatar_url": avatar,
        "selection_region": region,
    })))
}
