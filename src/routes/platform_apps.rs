use super::{business::Output, business_proxy::proxy_url};
use crate::{
    ai::{decrypt_key, encrypt_key},
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    AppState,
};
use axum::{
    extract::{Path, State},
    Json,
};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::Row;
use uuid::Uuid;

#[derive(Deserialize)]
pub struct ProxyInput {
    mode: String,
    #[serde(default)]
    url: String,
}

pub fn proxy_value(
    s: &AppState,
    update: Option<&ProxyInput>,
    previous: Option<String>,
) -> ApiResult<Option<String>> {
    let Some(p) = update else { return Ok(previous) };
    match p.mode.as_str() {
        "default" => Ok(None),
        "direct" => Ok(Some(String::new())),
        "custom" if p.url.is_empty() => previous
            .filter(|v| !v.is_empty())
            .map(Some)
            .ok_or_else(|| ApiError::bad("请填写指定代理地址")),
        "custom" => Ok(Some(encrypt_key(
            &s.config.jwt_secret,
            proxy_url(p.url.trim())?.as_str(),
        ))),
        _ => Err(ApiError::bad("请选择有效的代理模式")),
    }
}

pub fn proxy_info(s: &AppState, key: Option<&str>) -> Value {
    match key {
        None => json!({"mode":"default"}),
        Some("") => json!({"mode":"direct"}),
        Some(key) => {
            let origin = decrypt_key(&s.config.jwt_secret, key)
                .and_then(|v| proxy_url(&v).ok())
                .map(|v| v.origin().ascii_serialization());
            json!({"mode":"custom","endpoint":origin})
        }
    }
}

pub fn secret(s: &AppState, encrypted: &str, legacy: String) -> ApiResult<String> {
    if encrypted.is_empty() {
        return Ok(legacy);
    }
    decrypt_key(&s.config.jwt_secret, encrypted)
        .ok_or_else(|| ApiError::internal("无法读取应用密钥，请重新配置"))
}

pub async fn list(State(s): State<AppState>, user: AuthUser) -> Output {
    user.require_platform_admin()?;
    let rows = sqlx::query("SELECT to_jsonb(a) - ARRAY['app_secret','secret_enc','proxy_enc'] AS info, proxy_enc FROM platform_apps a ORDER BY created_at")
        .fetch_all(&s.pool).await?;
    let mut apps = Vec::with_capacity(rows.len());
    for row in rows {
        let mut app: Value = row.get("info");
        app["proxy"] = proxy_info(&s, row.get("proxy_enc"));
        apps.push(app);
    }
    Ok(ok(apps))
}

#[derive(Deserialize, Serialize)]
struct ShopRule {
    tenant_id: Uuid,
    shop_id: String,
}

#[derive(Deserialize)]
pub struct AppInput {
    platform_code: String,
    region: String,
    app_key: String,
    service_id: String,
    api_base_url: String,
    auth_base_url: String,
    redirect_url: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    app_secret: String,
    status: Option<String>,
    proxy: Option<ProxyInput>,
    #[serde(default)]
    allowed_tenants: Vec<Uuid>,
    #[serde(default)]
    allowed_shops: Vec<ShopRule>,
}

pub async fn create(State(s): State<AppState>, user: AuthUser, Json(p): Json<AppInput>) -> Output {
    user.require_platform_admin()?;
    save(&s, None, p).await
}
pub async fn update(
    State(s): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(p): Json<AppInput>,
) -> Output {
    user.require_platform_admin()?;
    save(&s, Some(id), p).await
}

pub async fn validate_tenants(s: &AppState, ids: &[Uuid]) -> ApiResult<()> {
    if ids.len() > 1000 {
        return Err(ApiError::bad("白名单过长"));
    }
    let valid:bool=sqlx::query_scalar("SELECT NOT EXISTS(SELECT 1 FROM unnest($1::uuid[]) AS k(id) WHERE NOT EXISTS(SELECT 1 FROM tenants t WHERE t.id=k.id))")
        .bind(ids).fetch_one(&s.pool).await?;
    if !valid {
        return Err(ApiError::bad("租户白名单包含不存在的租户"));
    }
    Ok(())
}

async fn save(s: &AppState, id: Option<Uuid>, p: AppInput) -> Output {
    let status = p.status.as_deref().unwrap_or("active");
    if !matches!(status, "active" | "disabled")
        || p.app_key.trim().is_empty()
        || p.region.trim().is_empty()
        || p.name.len() > 180
        || p.app_key.len() > 256
        || p.app_secret.len() > 2048
        || p.allowed_shops.len() > 1000
    {
        return Err(ApiError::bad("请检查应用标识、区域和启用状态"));
    }
    for address in [&p.api_base_url, &p.auth_base_url, &p.redirect_url] {
        let valid = Url::parse(address).is_ok_and(|u| {
            u.scheme() == "https"
                && u.has_host()
                && u.username().is_empty()
                && u.password().is_none()
                && u.query().is_none()
                && u.fragment().is_none()
        });
        if !valid {
            return Err(ApiError::bad("API、令牌和回调地址须为有效的 HTTPS 地址"));
        }
    }
    let mut tenants = p.allowed_tenants.clone();
    for rule in &p.allowed_shops {
        if rule.shop_id.is_empty()
            || rule.shop_id.len() > 100
            || !rule
                .shop_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            || (!p.allowed_tenants.is_empty() && !p.allowed_tenants.contains(&rule.tenant_id))
        {
            return Err(ApiError::bad(
                "请核对店铺外部 ID 和所属租户，店铺须在选定的租户范围内",
            ));
        }
        tenants.push(rule.tenant_id);
    }
    tenants.sort_unstable();
    tenants.dedup();
    validate_tenants(s, &tenants).await?;
    let mut tx = s.pool.begin().await?;
    let platform: Uuid = sqlx::query_scalar("SELECT id FROM platforms WHERE code=$1")
        .bind(&p.platform_code)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| ApiError::bad("未知平台"))?;
    let previous = if let Some(id) = id {
        let r = sqlx::query(
            "SELECT platform_id,app_key,proxy_enc FROM platform_apps WHERE id=$1 FOR UPDATE",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| ApiError::not_found("应用不存在"))?;
        if r.get::<Uuid, _>("platform_id") != platform || r.get::<&str, _>("app_key") != p.app_key {
            return Err(ApiError::bad("请新建应用以使用不同的 App Key 或平台"));
        }
        r.get("proxy_enc")
    } else {
        if p.app_secret.trim().is_empty() {
            return Err(ApiError::bad("新应用需要密钥"));
        }
        None
    };
    let key = proxy_value(s, p.proxy.as_ref(), previous)?;
    let id = id.unwrap_or_else(Uuid::new_v4);
    sqlx::query("INSERT INTO platform_apps(id,platform_id,region,app_key,secret_enc,service_id,api_base_url,auth_base_url,redirect_url,name,status,allowed_tenants,allowed_shops,proxy_enc)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
        ON CONFLICT(id) DO UPDATE SET region=excluded.region,
        secret_enc=CASE WHEN excluded.secret_enc='' THEN platform_apps.secret_enc ELSE excluded.secret_enc END,
        app_secret=CASE WHEN excluded.secret_enc='' THEN platform_apps.app_secret ELSE '' END,
        service_id=excluded.service_id,api_base_url=excluded.api_base_url,auth_base_url=excluded.auth_base_url,
        redirect_url=excluded.redirect_url,name=excluded.name,status=excluded.status,
        allowed_tenants=excluded.allowed_tenants,allowed_shops=excluded.allowed_shops,proxy_enc=excluded.proxy_enc")
        .bind(id).bind(platform).bind(p.region.trim()).bind(p.app_key.trim()).bind(encrypt_key(&s.config.jwt_secret,p.app_secret.trim()))
        .bind(p.service_id.trim()).bind(p.api_base_url.trim_end_matches('/')).bind(p.auth_base_url.trim_end_matches('/')).bind(p.redirect_url.trim())
        .bind(p.name.trim()).bind(status).bind(p.allowed_tenants).bind(json!(p.allowed_shops)).bind(key)
        .execute(&mut *tx).await.map_err(|e|if e.as_database_error().is_some_and(|d|d.is_unique_violation()) {
            ApiError::bad("此区域已配置相同的应用") }else{e.into()})?;
    tx.commit().await?;
    Ok(ok(json!({"id":id})))
}

pub async fn authorize(s: &AppState, id: Uuid, tenant: Uuid, creator: bool) -> ApiResult<()> {
    let allowed:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM platform_apps a JOIN platforms p ON p.id=a.platform_id
        WHERE a.id=$1 AND a.status='active' AND p.code='tiktok_shop' AND p.enabled AND app_allows(a.allowed_tenants,a.allowed_shops,$2,$3))")
        .bind(id).bind(tenant).bind(if creator {Some("")}else{None}).fetch_one(&s.pool).await?;
    if !allowed {
        return Err(ApiError::forbidden("此应用未开放给当前租户或授权类型"));
    }
    Ok(())
}
