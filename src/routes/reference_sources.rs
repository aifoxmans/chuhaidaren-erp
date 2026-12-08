use crate::{
    ai::{decrypt_key, encrypt_key},
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    routes::{
        analytics,
        business::{self, Output},
        business_proxy,
    },
    tiktok, AppState,
};
use axum::extract::{Path, Query, State};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

#[derive(Deserialize)]
pub struct TenantQuery {
    tenant_id: Option<Uuid>,
}

pub async fn connections(
    State(s): State<AppState>,
    user: AuthUser,
    Query(q): Query<TenantQuery>,
) -> Output {
    if q.tenant_id.is_some() {
        user.require_platform_admin()?;
    }
    let rows: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id',c.id,'app_id',c.app_id,'app_name',b.name,'kind',c.kind,'external_id',c.external_id)
         FROM reference_connections c JOIN business_app b USING(app_id) WHERE c.tenant_id=$1
         AND ($2 OR (b.enabled AND (cardinality(b.allowed_tenants)=0 OR c.tenant_id=ANY(b.allowed_tenants))))
         ORDER BY b.name,c.kind,c.external_id")
        .bind(q.tenant_id.unwrap_or(user.tenant_id)).bind(q.tenant_id.is_some()).fetch_all(&s.pool).await?;
    Ok(ok(rows))
}

#[derive(Deserialize)]
pub struct Credential {
    tenant_id: Uuid,
    app_id: String,
    kind: String,
    external_id: String,
    token: String,
}

fn numeric_id(value: &str) -> ApiResult<&str> {
    if value.is_empty() || value.len() > 32 || !value.bytes().all(|b| b.is_ascii_digit()) {
        return Err(ApiError::bad("平台 ID 应为数字"));
    }
    Ok(value)
}

pub async fn save(State(s): State<AppState>, user: AuthUser, Json(c): Json<Credential>) -> Output {
    user.require_platform_admin()?;
    let id = numeric_id(c.external_id.trim())?;
    let token = c.token.trim();
    if !matches!(c.kind.as_str(), "advertiser" | "tto")
        || token.is_empty()
        || token.len() > 4096
        || !token.bytes().all(|b| b.is_ascii_graphic())
    {
        return Err(ApiError::bad(
            "请填写有效的授权类型、账号 ID 和 Access Token",
        ));
    }
    let saved = sqlx::query("INSERT INTO reference_connections(tenant_id,app_id,kind,external_id,token_enc)
        SELECT t.id,b.app_id,$3,$4,$5 FROM tenants t JOIN business_app b ON b.app_id=$2 AND b.enabled
        AND (cardinality(b.allowed_tenants)=0 OR t.id=ANY(b.allowed_tenants)) WHERE t.id=$1
        ON CONFLICT(tenant_id,app_id,kind,external_id) DO UPDATE SET token_enc=excluded.token_enc")
        .bind(c.tenant_id).bind(c.app_id).bind(c.kind).bind(id).bind(encrypt_key(&s.config.jwt_secret,token)).execute(&s.pool).await?;
    if saved.rows_affected() == 0 {
        return Err(ApiError::bad("该租户没有可用的 Business 应用"));
    }
    Ok(ok(true))
}

pub async fn remove(State(s): State<AppState>, user: AuthUser, Path(id): Path<Uuid>) -> Output {
    user.require_platform_admin()?;
    sqlx::query("DELETE FROM reference_connections WHERE id=$1")
        .bind(id)
        .execute(&s.pool)
        .await?;
    Ok(ok(true))
}

#[derive(Deserialize)]
pub struct Affiliate {
    shop_id: Uuid,
    product_id: String,
    page_token: Option<String>,
}

pub async fn collaborations(
    State(s): State<AppState>,
    user: AuthUser,
    Query(q): Query<Affiliate>,
) -> Output {
    let product = numeric_id(&q.product_id)?;
    let ctx = analytics::load_shop_ctx(&s, user.tenant_id, q.shop_id).await?;
    let log = analytics::shop_log(&s, user.tenant_id, q.shop_id, ctx.app_id);
    let mut params = vec![
        ("shop_cipher".into(), ctx.cipher),
        ("product_id".into(), product.to_owned()),
        ("page_size".into(), "20".into()),
    ];
    if let Some(token) = q.page_token.filter(|v| !v.is_empty()) {
        params.push(("page_token".into(), token));
    }
    let data = tiktok::api_call(
        &s.http,
        &ctx.app,
        &ctx.token,
        "GET",
        "/affiliate_seller/202508/open_collaborations/creator_content_details",
        &params,
        None,
        Some(&log),
    )
    .await
    .map_err(|e| {
        let msg=e.to_string();
        if msg.contains("code=105005") { ApiError::forbidden("该店铺的应用尚未获得读取卖家联盟合作权限（seller.affiliate_collaboration.read，TikTok 105005）。请在 Partner Center 核对应用权限后重新授权店铺。") }
        else { ApiError::bad(msg) }
    })?;
    Ok(ok(data))
}

#[derive(Deserialize, Default)]
pub struct ReferenceQuery {
    connection: Option<Uuid>,
    account: Option<Uuid>,
    country: Option<String>,
    period: Option<String>,
    topic: Option<String>,
    store: Option<String>,
    bc: Option<String>,
    identity: Option<String>,
    page: Option<u32>,
}

fn discovery_params(q: &ReferenceQuery, music: bool) -> ApiResult<Vec<(&'static str, String)>> {
    let country = q.country.as_deref().unwrap_or("US");
    let period = q.period.as_deref().unwrap_or("7DAY");
    if country.len() != 2
        || !country.bytes().all(|v| v.is_ascii_uppercase())
        || !(matches!(period, "1DAY" | "7DAY" | "30DAY")
            || period == if music { "90DAY" } else { "120DAY" })
    {
        return Err(ApiError::bad("地区或统计周期无效"));
    }
    let mut params = vec![("country_code", country.to_owned())];
    if !music || q.topic.is_none() {
        params.push(("date_range", period.to_owned()));
    }
    if !music {
        params.push(("discovery_type", "HASHTAG".into()));
    }
    if let Some(topic) = &q.topic {
        let id = numeric_id(topic)?;
        params.push(if music {
            ("commercial_music_id", id.to_owned())
        } else {
            ("hashtag_ids", json!([id]).to_string())
        });
    }
    Ok(params)
}

fn identity_filter(input: &str) -> ApiResult<String> {
    let bad = || ApiError::bad("请选择有效的推广身份");
    if input.len() > 1024 {
        return Err(bad());
    }
    let v: Value = serde_json::from_str(input).map_err(|_| bad())?;
    let kind = v["identity_type"].as_str().ok_or_else(bad)?;
    if !matches!(kind, "TT_USER" | "BC_AUTH_TT" | "TTS_TT") {
        return Err(bad());
    }
    let mut identity = json!({"identity_type":kind});
    for key in [
        "identity_id",
        "store_id",
        "identity_authorized_bc_id",
        "identity_authorized_shop_id",
    ] {
        if let Some(val) = v[key]
            .as_str()
            .filter(|id| !id.is_empty() && id.len() <= 128)
        {
            identity[key] = json!(val);
        }
    }
    if identity["identity_id"].is_null() {
        return Err(bad());
    }
    Ok(json!([identity]).to_string())
}

pub async fn business_source(
    State(s): State<AppState>,
    user: AuthUser,
    Path(source): Path<String>,
    Query(q): Query<ReferenceQuery>,
) -> Output {
    if source == "music" {
        let mut params = discovery_params(&q, true)?;
        let a = business::account(
            &s,
            user.tenant_id,
            q.account
                .ok_or_else(|| ApiError::bad("请选择已授权的 TikTok 账号"))?,
        )
        .await?;
        params.push(("business_id", a.open));
        let path = if q.topic.is_some() {
            "discovery/cml/video_list"
        } else {
            "discovery/cml/trending_list"
        };
        return Ok(ok(business::call(
            &a.client,
            path,
            Some(&a.token),
            &params,
            None,
        )
        .await?));
    }
    let (kind, path) = match source.as_str() {
        "hashtags" => (
            "advertiser",
            if q.topic.is_some() {
                "discovery/video_list"
            } else {
                "discovery/trending_list"
            },
        ),
        "gmv-stores" => ("advertiser", "gmv_max/store/list"),
        "gmv-identities" => ("advertiser", "gmv_max/identity/get"),
        "gmv" => ("advertiser", "gmv_max/video/get"),
        "ads" => ("tto", "symphony/trend/top_ad/get"),
        _ => return Err(ApiError::not_found("没有该参考来源")),
    };
    let (id,enc,proxy):(String,String,Option<String>)=sqlx::query_as(
        "SELECT c.external_id,c.token_enc,coalesce(b.proxy_enc,(SELECT url_enc FROM business_proxy WHERE singleton))
         FROM reference_connections c JOIN business_app b USING(app_id) WHERE c.id=$1 AND c.tenant_id=$2 AND c.kind=$3
         AND b.enabled AND (cardinality(b.allowed_tenants)=0 OR c.tenant_id=ANY(b.allowed_tenants))")
        .bind(q.connection).bind(user.tenant_id).bind(kind).fetch_optional(&s.pool).await?
        .ok_or_else(||ApiError::forbidden("当前租户没有可用的对应授权，请联系平台管理员"))?;
    let client = business_proxy::client_for(&s, proxy.as_deref())?;
    let token = decrypt_key(&s.config.jwt_secret, &enc)
        .ok_or_else(|| ApiError::internal("参考来源凭据无法解密"))?;
    let mut params = vec![(
        if kind == "tto" {
            "tto_id"
        } else {
            "advertiser_id"
        },
        id,
    )];
    if source == "hashtags" {
        params.extend(discovery_params(&q, false)?);
    }
    if matches!(source.as_str(), "gmv" | "gmv-identities") {
        params.push((
            "store_id",
            numeric_id(q.store.as_deref().unwrap_or(""))?.to_owned(),
        ));
        params.push((
            "store_authorized_bc_id",
            numeric_id(q.bc.as_deref().unwrap_or(""))?.to_owned(),
        ));
    }
    if source == "gmv" {
        if let Some(identity) = &q.identity {
            params.push(("identity_list", identity_filter(identity)?));
        } else {
            params.push(("need_auth_code_video", "true".into()));
        }
    }
    if matches!(source.as_str(), "gmv" | "ads") {
        params.extend([
            ("page", q.page.unwrap_or(1).max(1).to_string()),
            ("page_size", "20".into()),
        ]);
    }
    Ok(ok(business::call(
        &client,
        path,
        Some(&token),
        &params,
        None,
    )
    .await?))
}
