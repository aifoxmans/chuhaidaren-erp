use crate::{
    ai::{decrypt_key, encrypt_key},
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    AppState,
};
use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap},
    response::{IntoResponse, Redirect, Response},
    Json,
};
use chrono::{DateTime, Utc};
use reqwest::Url;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;
use std::time::Duration;
use uuid::Uuid;

pub fn deployment_proxy_url() -> String {
    std::env::var("TIKTOK_BUSINESS_PROXY_URL")
        .unwrap_or_else(|_| "http://host.docker.internal:10809".to_owned())
}

pub fn http_client(proxy: &str) -> anyhow::Result<reqwest::Client> {
    let mut client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(8));
    let value = proxy.trim();
    if !value.is_empty() {
        let invalid =
            || anyhow::anyhow!("Invalid TIKTOK_BUSINESS_PROXY_URL (expected HTTP or HTTPS)");
        let url = Url::parse(value).map_err(|_| invalid())?;
        if !matches!(url.scheme(), "http" | "https") || !url.has_host() {
            return Err(invalid());
        }
        client = client.proxy(reqwest::Proxy::all(url).map_err(|_| invalid())?);
    } else {
        client = client.no_proxy();
    }
    Ok(client.build()?)
}

const BASE: &str = "https://business-api.tiktok.com/open_api/v1.3/";

fn api_base() -> &'static str {
    #[cfg(debug_assertions)]
    if std::env::var("ERP_BUSINESS_SMOKE").as_deref() == Ok("1") {
        return "http://127.0.0.1:18129/open_api/v1.3/";
    }
    BASE
}

/// The token endpoint is POST-only. A GET verifies the TLS route without an account or credentials.
pub async fn check_egress(client: &reqwest::Client) -> anyhow::Result<()> {
    let response = client
        .get(format!("{}tt_user/oauth2/token/", api_base()))
        .timeout(Duration::from_secs(18))
        .send()
        .await
        .map_err(|err| anyhow::anyhow!(egress_failure(&err)))?;
    if response.status() == reqwest::StatusCode::PROXY_AUTHENTICATION_REQUIRED {
        anyhow::bail!("代理要求认证（HTTP 407），请核对代理用户名和密码");
    }
    anyhow::ensure!(
        response.status() == reqwest::StatusCode::METHOD_NOT_ALLOWED,
        "连接测试收到 HTTP {}，TikTok 令牌接口预期返回 405，请检查线路的访问策略",
        response.status().as_u16()
    );
    Ok(())
}

// Return fixed messages only. Transport errors can carry request or proxy details.
fn egress_failure(err: &reqwest::Error) -> &'static str {
    use std::{error::Error, io};
    if err.is_timeout() {
        return "连接超时，请检查 ERP 到代理及代理到 TikTok 的网络";
    }
    let mut cause = err.source();
    while let Some(error) = cause {
        if error.downcast_ref::<io::Error>()
            .is_some_and(|e| e.kind() == io::ErrorKind::ConnectionRefused)
        {
            return "连接被拒绝，请核对地址和端口；宿主机代理需允许 ERP 容器连接";
        }
        let detail = error.to_string().to_ascii_lowercase();
        if detail.contains("proxy authorization required") || detail.contains("proxy authentication required")
        {
            return "代理要求认证（HTTP 407），请核对代理用户名和密码";
        }
        if detail.contains("dns") || detail.contains("failed to lookup address") {
            return "域名解析失败，请检查 ERP 容器内的代理主机名及 DNS 设置";
        }
        if detail.contains("certificate") {
            return "TLS 证书验证失败，请检查代理线路及证书信任设置";
        }
        if detail.contains("tunnel error: unsuccessful") {
            return "代理未能建立到 TikTok 的 HTTPS 隧道，请检查代理出口及访问策略";
        }
        cause = error.source();
    }
    "未能建立到 TikTok Business API 的连接，请检查所选线路的网络和 TLS 设置"
}
const COOKIE: &str = "__Host-erp_business";
const FLOW_SECONDS: i32 = 30 * 60;
pub type Output = ApiResult<Json<Value>>;

#[derive(Deserialize)]
pub struct AppConfig {
    app_id: String,
    #[serde(default)]
    secret: String,
    authorize_url: String,
    #[serde(default)]
    name: String,
    enabled: Option<bool>,
    #[serde(default)]
    allowed_tenants: Vec<Uuid>,
    proxy: Option<super::platform_apps::ProxyInput>,
}

fn callback_url(state: &AppState) -> String {
    format!(
        "{}/auth/tiktok-business/callback/",
        state.config.public_base_url.trim_end_matches('/')
    )
}

fn authorization_url(input: &str, callback: &str) -> ApiResult<Url> {
    let bad = || ApiError::bad("请使用开发者后台的 TikTok 账号持有人授权网址，并核对回调地址");
    let original = Url::parse(input.trim()).map_err(|_| bad())?;
    if original.origin().ascii_serialization() != "https://www.tiktok.com"
        || original.path().trim_end_matches('/') != "/v2/auth/authorize"
        || !original.username().is_empty()
        || original.password().is_some()
    {
        return Err(bad());
    }
    let field = |name: &str| {
        original
            .query_pairs()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.into_owned())
            .filter(|v| !v.is_empty())
            .ok_or_else(bad)
    };
    if field("redirect_uri")? != callback || field("response_type")? != "code" {
        return Err(bad());
    }
    let mut url = Url::parse("https://www.tiktok.com/v2/auth/authorize/").unwrap();
    url.set_path(original.path());
    url.query_pairs_mut()
        .append_pair("client_key", &field("client_key")?)
        .append_pair("scope", &field("scope")?)
        .append_pair("redirect_uri", callback)
        .append_pair("response_type", "code");
    Ok(url)
}

pub async fn configure(
    State(s): State<AppState>,
    user: AuthUser,
    Json(p): Json<AppConfig>,
) -> Output {
    user.require_platform_admin()?;
    save_config(&s, p, false, false).await?;
    Ok(ok(json!({"configured":true})))
}

pub async fn seed_from_stdin(s: &AppState) -> anyhow::Result<()> {
    use std::io::Read;
    let mut input = String::new();
    std::io::stdin().take(16384).read_to_string(&mut input)?;
    let config = serde_json::from_str(&input)
        .map_err(|_| anyhow::anyhow!("Invalid Business app configuration"))?;
    save_config(s, config, true, false)
        .await
        .map_err(|e| anyhow::anyhow!("{}", e.msg))
}

pub async fn create(State(s): State<AppState>, user: AuthUser, Json(p): Json<AppConfig>) -> Output {
    user.require_platform_admin()?;
    save_config(&s, p, false, true).await?;
    Ok(ok(json!({"configured":true})))
}

async fn save_config(s: &AppState, p: AppConfig, seed: bool, create_only: bool) -> ApiResult<()> {
    if p.app_id.is_empty()
        || p.app_id.len() > 64
        || !p.app_id.bytes().all(|v| v.is_ascii_digit())
        || p.name.len() > 180
        || p.secret.len() > 512
    {
        return Err(ApiError::bad("请填写有效的应用 ID 和密钥"));
    }
    let url = authorization_url(&p.authorize_url, &callback_url(&s))?;
    super::platform_apps::validate_tenants(s, &p.allowed_tenants).await?;
    let mut tx = s.pool.begin().await?;
    let old =
        sqlx::query("SELECT secret_enc,proxy_enc FROM business_app WHERE app_id=$1 FOR UPDATE")
            .bind(&p.app_id)
            .fetch_optional(&mut *tx)
            .await?;
    if seed
        && sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT 1 FROM business_app)")
            .fetch_one(&mut *tx)
            .await?
    {
        return Ok(());
    }
    let secret = if p.secret.trim().is_empty() {
        old.as_ref()
            .map(|r| r.get("secret_enc"))
            .ok_or_else(|| ApiError::bad("新应用需要密钥"))?
    } else {
        encrypt_key(&s.config.jwt_secret, p.secret.trim())
    };
    let proxy = super::platform_apps::proxy_value(
        s,
        p.proxy.as_ref(),
        old.as_ref().and_then(|r| r.get("proxy_enc")),
    )?;
    let saved=sqlx::query("INSERT INTO business_app(app_id,secret_enc,authorize_url,name,enabled,allowed_tenants,proxy_enc) VALUES($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT(app_id) DO UPDATE SET secret_enc=excluded.secret_enc,authorize_url=excluded.authorize_url,name=excluded.name,
        enabled=excluded.enabled,allowed_tenants=excluded.allowed_tenants,proxy_enc=excluded.proxy_enc WHERE NOT $8")
        .bind(p.app_id).bind(secret).bind(url.as_str()).bind(p.name.trim()).bind(p.enabled.unwrap_or(true))
        .bind(p.allowed_tenants).bind(proxy).bind(seed || create_only).execute(&mut *tx).await?;
    if create_only && saved.rows_affected() == 0 {
        return Err(ApiError::bad("应用 ID 已存在，请编辑已有应用"));
    }
    tx.commit().await?;
    Ok(())
}

pub async fn list_apps(State(s): State<AppState>, user: AuthUser) -> Output {
    user.require_platform_admin()?;
    let rows=sqlx::query("SELECT to_jsonb(b)-ARRAY['secret_enc','proxy_enc'] AS info,proxy_enc FROM business_app b ORDER BY app_id")
        .fetch_all(&s.pool).await?;
    let mut apps = Vec::with_capacity(rows.len());
    for row in rows {
        let mut app: Value = row.get("info");
        app["proxy"] = super::platform_apps::proxy_info(&s, row.get("proxy_enc"));
        apps.push(app);
    }
    Ok(ok(apps))
}

pub async fn accounts(State(s): State<AppState>, user: AuthUser) -> Output {
    let apps:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('app_id',app_id,'name',coalesce(nullif(name,''),app_id)) FROM business_app
        WHERE enabled AND (cardinality(allowed_tenants)=0 OR $1=ANY(allowed_tenants)) ORDER BY name,app_id")
        .bind(user.tenant_id).fetch_all(&s.pool).await?;
    let rows: Vec<Value> = sqlx::query_scalar("SELECT jsonb_build_object('id',a.id,'app_id',a.app_id,'profile',profile,'profile_at',profile_at,'scopes',scopes,
        'disconnected',a.access_enc='' AND a.refresh_enc='',
        'ready',refresh_until>now() AND b.app_id IS NOT NULL,'refresh_until',refresh_until) FROM business_accounts a LEFT JOIN business_app b ON a.app_id=b.app_id AND b.enabled
        AND (cardinality(b.allowed_tenants)=0 OR a.tenant_id=ANY(b.allowed_tenants)) WHERE a.tenant_id=$1 AND a.removed_at IS NULL ORDER BY profile->>'username',a.id")
        .bind(user.tenant_id).fetch_all(&s.pool).await?;
    Ok(ok(
        json!({"configured":!apps.is_empty(),"apps":apps,"accounts":rows}),
    ))
}

#[derive(Deserialize)]
pub struct StartQuery {
    app_id: Option<String>,
}
pub async fn start(
    State(s): State<AppState>,
    user: AuthUser,
    Query(q): Query<StartQuery>,
) -> ApiResult<Response> {
    let mut choices:Vec<(String,String)>=sqlx::query_as("SELECT app_id,authorize_url FROM business_app WHERE enabled AND
        (cardinality(allowed_tenants)=0 OR $1=ANY(allowed_tenants)) AND ($2::text IS NULL OR app_id=$2) LIMIT 2")
        .bind(user.tenant_id).bind(q.app_id).fetch_all(&s.pool).await?;
    if choices.len() > 1 {
        return Err(ApiError::bad("请选择要授权的 Business 应用"));
    }
    let (app, base) = choices
        .pop()
        .ok_or_else(|| ApiError::forbidden("当前租户没有可用的 Business 应用"))?;
    let nonce = Uuid::new_v4();
    let browser = Uuid::new_v4();
    let mut url = authorization_url(&base, &callback_url(&s))?;
    url.query_pairs_mut()
        .append_pair("state", &nonce.to_string())
        .append_pair("disable_auto_auth", "1");
    sqlx::query("DELETE FROM business_oauth_states WHERE expires_at<=now()")
        .execute(&s.pool)
        .await?;
    sqlx::query(
        "INSERT INTO business_oauth_states(nonce,browser_id,tenant_id,app_id,expires_at)
         VALUES($1,$2,$3,$4,now()+make_interval(secs => $5))",
    )
    .bind(nonce)
    .bind(browser)
    .bind(user.tenant_id)
    .bind(app)
    .bind(f64::from(FLOW_SECONDS))
    .execute(&s.pool)
    .await?;
    // Parallel authorization tabs must not replace each other's browser binding.
    let cookie = format!("{COOKIE}_{nonce}={browser}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age={FLOW_SECONDS}");
    Ok((
        [
            (header::SET_COOKIE, cookie),
            (header::CACHE_CONTROL, "no-store".into()),
        ],
        ok(json!({"url":url.as_str()})),
    )
        .into_response())
}

pub async fn call(
    client: &reqwest::Client,
    path: &str,
    token: Option<&str>,
    params: &[(&str, String)],
    body: Option<Value>,
) -> ApiResult<Value> {
    business_request(client, path, token, params, body)
        .await
        .map_err(Into::into)
}

#[derive(Debug)]
enum ProviderError {
    Network,
    Response,
    Rejected {
        http: reqwest::StatusCode,
        code: Option<i64>,
        request_id: String,
        detail: String,
    },
}
impl From<ProviderError> for ApiError {
    fn from(error: ProviderError) -> Self {
        match error {
            ProviderError::Network => ApiError::new(
                axum::http::StatusCode::SERVICE_UNAVAILABLE,
                "ERP 暂时无法连接 TikTok Business，请联系管理员检查服务器出站连接",
            ),
            ProviderError::Response => ApiError::new(
                axum::http::StatusCode::BAD_GATEWAY,
                "TikTok 返回了无法识别的响应",
            ),
            ProviderError::Rejected {
                http,
                code,
                request_id,
                detail,
            } => ApiError::new(
                if http.is_server_error() {
                    axum::http::StatusCode::BAD_GATEWAY
                } else {
                    axum::http::StatusCode::BAD_REQUEST
                },
                format!(
                    "TikTok 请求未通过（HTTP {}，代码 {}，请求编号 {}）{detail}",
                    http.as_u16(),
                    code.unwrap_or(-1),
                    request_id
                ),
            ),
        }
    }
}

// A provider error can echo a signed media URL or account details. Return only
// recognized field names and validation reasons for publish requests.
fn publish_reason(path: &str, v: &Value) -> String {
    let label = match path {
        "business/video/publish" => "视频发布",
        "business/photo/publish" => "图文发布",
        _ => return String::new(),
    };
    let msg = ["/message", "/error/message", "/error_description", "/error"]
        .iter()
        .filter_map(|p| v.pointer(p).and_then(Value::as_str))
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    let reason = if msg.contains("ownership")
        || (msg.contains("verif") && (msg.contains("domain") || msg.contains("url")))
    {
        "请在本次授权使用的 Business 应用中验证素材域名或网址前缀"
    } else if msg.contains("download") || msg.contains("unreachable") {
        "平台无法下载素材，请检查原片是否可匿名读取以及链接是否过期"
    } else if msg.contains("duration") {
        "视频时长不符合平台要求"
    } else if msg.contains("format") || msg.contains("codec") {
        "参数格式或媒体编码不符合平台要求"
    } else if msg.contains("required") || msg.contains("missing") {
        "平台提示缺少必填参数"
    } else if msg.contains("permission") || msg.contains("scope") {
        "请核对该账号的发布权限"
    } else if msg.contains("length") || msg.contains("too long") {
        "参数长度超出平台允许范围"
    } else if v["code"] == 40002 {
        "参数校验失败，请核对素材网址归属及平台允许的发布设置"
    } else {
        "平台拒绝请求，可凭请求编号向 TikTok 查询"
    };
    let fields = [
        "video_url",
        "photo_images",
        "caption",
        "post_info",
        "title",
        "is_brand_organic",
        "is_branded_content",
        "is_ai_generated",
        "privacy_level",
        "business_id",
        "disable_comment",
        "disable_stitch",
        "disable_duet",
    ]
    .into_iter()
    .filter(|f| {
        msg.split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
            .any(|word| word == *f)
    })
    .collect::<Vec<_>>();
    if fields.is_empty() {
        format!(" · {label}：{reason}")
    } else {
        format!(" · {label}（{}）：{reason}", fields.join("、"))
    }
}

fn reference_reason(path: &str, response: &Value) -> Option<String> {
    if !path.starts_with("discovery/") && !path.starts_with("gmv_max/") && !path.starts_with("symphony/") { return None; }
    let msg=response["message"].as_str().unwrap_or_default().to_lowercase();
    let reason=if msg.contains("permission") || msg.contains("scope") || msg.contains("access to") || msg.contains("not authorized") {
        if path.starts_with("discovery/cml/") { "请核对应用的 Discovery 商用音乐权限和 TikTok 账号授权范围" }
        else { "请核对应用接口权限与当前授权账号的访问范围" }
    } else if msg.contains("business account") || msg.contains("account type") {
        "当前 TikTok 账号类型不满足此接口要求，请切换符合条件的运营账号"
    } else if msg.contains("access_token") || msg.contains("access token") {
        "平台未接受访问令牌，请更新该来源的账号授权"
    } else if msg.contains("region") || msg.contains("country_code") {
        "平台未接受当前地区，请更换榜单地区"
    } else if msg.contains("business_id") || msg.contains("open_id") {
        "平台未接受当前 TikTok 账号身份，请核对账号与授权应用"
    } else if msg.contains("date_range") { "平台未接受此统计周期，请更换周期" }
    else {
        // Plain short provider diagnostics can clarify account-specific prerequisites. Omit identifiers and URLs.
        let plain=response["message"].as_str()?.trim();
        if plain.is_empty() || plain.len()>220 || !plain.chars().all(|c|c.is_ascii_alphabetic() || " .,()_-".contains(c))
            || plain.split_whitespace().any(|word| word.len()>28) { return None; }
        return Some(format!(" · {plain}"));
    };
    Some(format!(" · {reason}"))
}

async fn business_request(
    client: &reqwest::Client,
    path: &str,
    token: Option<&str>,
    params: &[(&str, String)],
    body: Option<Value>,
) -> Result<Value, ProviderError> {
    let base = api_base();
    let url = if path == "symphony/trend/top_ad/get" {
        format!("{}/v2.0/{path}/", base.trim_end_matches("/v1.3/"))
    } else {
        format!("{base}{path}/")
    };
    let mut req = if let Some(body) = body {
        client.post(url).json(&body)
    } else {
        client.get(url).query(params)
    };
    if let Some(t) = token {
        req = req.header("Access-Token", t);
    }
    let res = req
        .timeout(Duration::from_secs(18))
        .send()
        .await
        .map_err(|_| ProviderError::Network)?;
    let status = res.status();
    let v: Value = res.json().await.map_err(|_| ProviderError::Response)?;
    let code = v.get("code").and_then(Value::as_i64);
    if !status.is_success()
        || code.is_some_and(|c| c != 0)
        || v.get("error").is_some_and(|e| !e.is_null() && e != "")
    {
        let id = v
            .get("request_id")
            .and_then(Value::as_str)
            .filter(|v| v.len() <= 96 && v.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
            .unwrap_or("—");
        return Err(ProviderError::Rejected {
            http: status,
            code,
            request_id: id.to_owned(),
            detail: reference_reason(path,&v).unwrap_or_else(||publish_reason(path,&v)),
        });
    }
    if let Some(data) = v.get("data") {
        return Ok(data.clone());
    }
    if path.starts_with("tt_user/oauth2/") && v.get("access_token").is_some() {
        return Ok(v);
    }
    Err(ProviderError::Response)
}

fn plain(s: &AppState, value: &str) -> ApiResult<String> {
    decrypt_key(&s.config.jwt_secret, value).ok_or_else(|| ApiError::internal("应用凭据无法解密"))
}
fn required<'a>(v: &'a Value, key: &str) -> ApiResult<&'a str> {
    v[key]
        .as_str()
        .filter(|v| !v.is_empty())
        .ok_or_else(|| ApiError::bad("TikTok 授权响应字段不完整"))
}
struct Tokens {
    open: String,
    access: String,
    refresh: String,
    scopes: Vec<String>,
    access_ttl: i64,
    refresh_ttl: i64,
}
async fn tokens(s: &AppState, client: &reqwest::Client, app: &str, v: Value) -> ApiResult<Tokens> {
    let access = required(&v, "access_token")?.to_string();
    let open = required(&v, "open_id")?.to_string();
    let scope = if let Some(scope) = v["scope"].as_str() {
        scope.to_owned()
    } else {
        let info = business_request(
            client,
            "tt_user/token_info/get",
            None,
            &[],
            Some(json!({"app_id":app,"access_token":access})),
        )
        .await?;
        if info["creator_id"] != open || info["app_id"] != app {
            return Err(ApiError::bad("账号权限校验失败"));
        }
        required(&info, "scope")?.into()
    };
    let ttl = |key: &str| {
        v[key]
            .as_i64()
            .filter(|n| (1..=315_576_000).contains(n))
            .ok_or_else(|| ApiError::bad("TikTok 未返回有效的令牌期限"))
    };
    Ok(Tokens {
        open,
        access: encrypt_key(&s.config.jwt_secret, &access),
        refresh: encrypt_key(&s.config.jwt_secret, required(&v, "refresh_token")?),
        scopes: scope
            .split([',', ' '])
            .filter(|v| !v.is_empty())
            .map(str::to_owned)
            .collect(),
        access_ttl: ttl("expires_in")?,
        refresh_ttl: ttl("refresh_token_expires_in").or_else(|_| ttl("refresh_expires_in"))?,
    })
}

#[derive(Deserialize)]
pub struct Callback {
    state: Option<String>,
    code: Option<String>,
    auth_code: Option<String>,
    error: Option<String>,
}
// Only these static categories (and filtered provider codes) go into redirects or logs.
#[derive(Debug)]
enum CallbackError {
    State,
    Browser,
    Session,
    MissingCode,
    Proxy,
    App,
    Storage,
    Token,
    Provider(ProviderError),
}
impl CallbackError {
    fn reason(&self) -> &'static str {
        match self {
            Self::State => "missing_state",
            Self::Browser => "missing_browser",
            Self::Session => "invalid_session",
            Self::MissingCode => "missing_code",
            Self::Proxy => "proxy_config",
            Self::App => "app_config",
            Self::Storage => "storage",
            Self::Token => "invalid_token",
            Self::Provider(ProviderError::Network) => "provider_network",
            Self::Provider(ProviderError::Response) => "provider_response",
            Self::Provider(ProviderError::Rejected { .. }) => "provider_rejected",
        }
    }
}
impl From<sqlx::Error> for CallbackError {
    fn from(_: sqlx::Error) -> Self {
        Self::Storage
    }
}
fn browser_binding(headers: &HeaderMap, nonce: Uuid) -> Option<Uuid> {
    let name = format!("{COOKIE}_{nonce}");
    let find = |name: &str| {
        headers
            .get_all(header::COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|s| s.split(';'))
            .filter_map(|p| p.trim().split_once('='))
            .find_map(|(k, v)| {
                if k == name {
                    Uuid::parse_str(v).ok()
                } else {
                    None
                }
            })
    };
    // An in-flight authorization may have started on the previous release.
    find(&name).or_else(|| find(COOKIE))
}
async fn exchange(
    s: &AppState,
    headers: HeaderMap,
    q: Callback,
) -> Result<&'static str, CallbackError> {
    let nonce = q
        .state
        .as_deref()
        .and_then(|s| Uuid::parse_str(s).ok())
        .ok_or(CallbackError::State)?;
    let browser = browser_binding(&headers, nonce).ok_or(CallbackError::Browser)?;
    let tenant_app:Option<(Uuid,String)>=sqlx::query_as("DELETE FROM business_oauth_states WHERE nonce=$1 AND browser_id=$2 AND expires_at>now() RETURNING tenant_id,app_id")
        .bind(nonce).bind(browser).fetch_optional(&s.pool).await?;
    let (tenant, app) = tenant_app.ok_or(CallbackError::Session)?;
    if q.error.as_deref().is_some_and(|error| !error.is_empty()) {
        return Ok("denied");
    }
    let code = q
        .auth_code
        .filter(|v| !v.is_empty())
        .or_else(|| q.code.filter(|v| !v.is_empty()))
        .ok_or(CallbackError::MissingCode)?;
    let (secret,proxy):(String,Option<String>) = sqlx::query_as("SELECT secret_enc,coalesce(proxy_enc,(SELECT url_enc FROM business_proxy WHERE singleton))
        FROM business_app WHERE app_id=$1 AND enabled AND (cardinality(allowed_tenants)=0 OR $2=ANY(allowed_tenants))")
        .bind(&app).bind(tenant).fetch_optional(&s.pool).await?.ok_or(CallbackError::App)?;
    let client =
        super::business_proxy::client_for(s, proxy.as_deref()).map_err(|_| CallbackError::Proxy)?;
    let v = business_request(
        &client,
        "tt_user/oauth2/token",
        None,
        &[],
        Some(
            json!({"client_id":app,"client_secret":plain(s,&secret).map_err(|_|CallbackError::App)?,
        "grant_type":"authorization_code","auth_code":code,"redirect_uri":callback_url(s)}),
        ),
    )
    .await
    .map_err(CallbackError::Provider)?;
    let t = tokens(s, &client, &app, v)
        .await
        .map_err(|error| match error.status {
            axum::http::StatusCode::SERVICE_UNAVAILABLE => {
                CallbackError::Provider(ProviderError::Network)
            }
            _ => CallbackError::Token,
        })?;
    let id:Uuid=sqlx::query_scalar("INSERT INTO business_accounts(tenant_id,app_id,open_id,access_enc,refresh_enc,expires_at,refresh_until,scopes)
        SELECT $1,$2,$3,$4,$5,now()+$6*interval '1 second',now()+$7*interval '1 second',$8 FROM business_app WHERE app_id=$2 AND enabled AND (cardinality(allowed_tenants)=0 OR $1=ANY(allowed_tenants))
        ON CONFLICT(tenant_id,app_id,open_id) DO UPDATE SET access_enc=excluded.access_enc,refresh_enc=excluded.refresh_enc,
        expires_at=excluded.expires_at,refresh_until=excluded.refresh_until,scopes=excluded.scopes,profile='{}',profile_at=null,removed_at=null RETURNING id")
        .bind(tenant).bind(app).bind(t.open).bind(t.access).bind(t.refresh).bind(t.access_ttl as f64).bind(t.refresh_ttl as f64).bind(t.scopes).fetch_optional(&s.pool).await?.ok_or(CallbackError::App)?;
    let _ = sync_profile(s, tenant, id).await;
    Ok("authorized")
}
pub async fn callback(
    State(s): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<Callback>,
) -> Response {
    let status = match exchange(&s, headers, q).await {
        Ok(v) => v.to_owned(),
        Err(e) => {
            tracing::warn!(reason=e.reason(),diagnostic=?e,"TikTok Business callback failed");
            let mut result = format!("failed&reason={}", e.reason());
            if let CallbackError::Provider(ProviderError::Rejected {
                code: Some(code), ..
            }) = e
            {
                result.push_str(&format!("&provider_code={code}"));
            }
            result
        }
    };
    (
        [
            (header::REFERRER_POLICY, "no-referrer"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        Redirect::to(&format!("/content-ops?business={status}#accounts")),
    )
        .into_response()
}

pub struct Account {
    pub client: reqwest::Client,
    pub open: String,
    pub token: String,
    pub scopes: Vec<String>,
}
impl Account {
    pub fn has(&self, scope: &str) -> bool {
        self.scopes.iter().any(|s| s == scope)
    }
    pub fn check(&self, scope: &str) -> ApiResult<()> {
        if self.has(scope) {
            Ok(())
        } else {
            Err(ApiError::forbidden(format!(
                "该账号尚未授予 {scope}，请重新授权"
            )))
        }
    }
}

pub async fn account(s: &AppState, tenant: Uuid, id: Uuid) -> ApiResult<Account> {
    let mut tx = s.pool.begin().await?;
    let r = sqlx::query(
        "SELECT a.*,b.secret_enc,coalesce(b.proxy_enc,(SELECT url_enc FROM business_proxy WHERE singleton)) AS proxy_enc
        FROM business_accounts a JOIN business_app b ON a.app_id=b.app_id
        WHERE a.tenant_id=$1 AND a.id=$2 AND a.removed_at IS NULL AND b.enabled AND (cardinality(b.allowed_tenants)=0 OR a.tenant_id=ANY(b.allowed_tenants)) FOR UPDATE OF a",
    )
    .bind(tenant)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| ApiError::not_found("未找到当前租户的授权账号，请重新连接"))?;
    let open: String = r.get("open_id");
    if r.get::<DateTime<Utc>, _>("refresh_until") <= Utc::now() {
        return Err(ApiError::bad("账号授权已到期，请重新授权"));
    }
    let client = super::business_proxy::client_for(s, r.get("proxy_enc"))?;
    let (enc, scopes) = if r.get::<DateTime<Utc>, _>("expires_at")
        > Utc::now() + chrono::Duration::minutes(3)
    {
        (
            r.get::<String, _>("access_enc"),
            r.get::<Vec<String>, _>("scopes"),
        )
    } else {
        let app: String = r.get("app_id");

        let v = business_request(
            &client,
            "tt_user/oauth2/refresh_token",
            None,
            &[],
            Some(
                json!({"client_id":app,"client_secret":plain(s,r.get("secret_enc"))?,
            "grant_type":"refresh_token","refresh_token":plain(s,r.get("refresh_enc"))?}),
            ),
        )
        .await?;
        let t = tokens(s, &client, &app, v).await?;
        if t.open != open {
            return Err(ApiError::bad("续期账号不匹配，请重新授权"));
        }
        sqlx::query("UPDATE business_accounts SET access_enc=$2,refresh_enc=$3,expires_at=now()+$4*interval '1 second',refresh_until=now()+$5*interval '1 second',scopes=$6 WHERE id=$1")
            .bind(id).bind(&t.access).bind(t.refresh).bind(t.access_ttl as f64).bind(t.refresh_ttl as f64).bind(&t.scopes).execute(&mut *tx).await?;
        (t.access, t.scopes)
    };
    tx.commit().await?;
    Ok(Account {
        client,
        open,
        token: plain(s, &enc)?,
        scopes,
    })
}

pub(super) async fn sync_profile(s: &AppState, tenant: Uuid, id: Uuid) -> ApiResult<Value> {
    let a = account(s, tenant, id).await?;
    let mut fields = Vec::new();
    for (scope, names) in [
        ("user.info.basic", &["display_name", "profile_image"][..]),
        ("user.info.username", &["username"]),
        (
            "user.info.stats",
            &["followers_count", "total_likes", "videos_count"],
        ),
        ("user.info.profile", &["bio_description"]),
        ("user.account.type", &["is_business_account"]),
    ] {
        if a.has(scope) {
            fields.extend_from_slice(names);
        }
    }
    if fields.is_empty() {
        return Err(ApiError::bad("请授权读取账号资料"));
    }
    let profile = call(
        &a.client,
        "business/get",
        Some(&a.token),
        &[
            ("business_id", a.open),
            ("fields", json!(fields).to_string()),
        ],
        None,
    )
    .await?;
    sqlx::query(
        "UPDATE business_accounts SET profile=$3,profile_at=now() WHERE tenant_id=$1 AND id=$2 AND refresh_until>now()",
    )
    .bind(tenant)
    .bind(id)
    .bind(&profile)
    .execute(&s.pool)
    .await?;
    Ok(profile)
}
pub async fn disconnect(State(s): State<AppState>, user: AuthUser, Path(id): Path<Uuid>) -> Output {
    // Retain only the account label and publishing ledger when credentials are removed.
    let count=sqlx::query("UPDATE business_accounts SET access_enc='',refresh_enc='',expires_at=now(),refresh_until=now(),
        scopes='{}',profile=jsonb_strip_nulls(jsonb_build_object('username',profile->'username','display_name',profile->'display_name')),
        profile_at=null WHERE tenant_id=$1 AND id=$2 AND removed_at IS NULL")
        .bind(user.tenant_id).bind(id).execute(&s.pool).await?.rows_affected();
    if count == 0 {
        return Err(ApiError::not_found("未找到当前租户的账号"));
    }
    Ok(ok(json!({"disconnected":true})))
}
pub async fn remove_record(State(s): State<AppState>, user: AuthUser, Path(id): Path<Uuid>) -> Output {
    let mut tx = s.pool.begin().await?;
    let disconnected: bool = sqlx::query_scalar(
        "SELECT access_enc='' AND refresh_enc='' FROM business_accounts WHERE tenant_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(user.tenant_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| ApiError::not_found("未找到当前租户的账号"))?;
    if !disconnected {
        return Err(ApiError::new(axum::http::StatusCode::CONFLICT, "请先断开账号连接，再删除账号记录"));
    }
    sqlx::query("UPDATE business_accounts SET removed_at=now(),profile='{}',profile_at=NULL
        WHERE tenant_id=$1 AND id=$2 AND removed_at IS NULL")
        .bind(user.tenant_id).bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(ok(json!({"removed":true})))
}

pub async fn profile(State(s): State<AppState>, user: AuthUser, Path(id): Path<Uuid>) -> Output {
    Ok(ok(sync_profile(&s, user.tenant_id, id).await?))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn configured_egress_tunnels_the_official_https_endpoint() {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy = format!("http://{}", listener.local_addr().unwrap());
        let client = http_client(&proxy).unwrap();
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut reader = BufReader::new(stream);
            let mut request = String::new();
            reader.read_line(&mut request).await.unwrap();
            assert_eq!(
                request.trim(),
                "CONNECT business-api.tiktok.com:443 HTTP/1.1"
            );
            reader
                .get_mut()
                .write_all(b"HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n")
                .await
                .unwrap();
        });
        let error = client
            .get(format!("{BASE}tt_user/oauth2/token/"))
            .send()
            .await
            .unwrap_err();
        assert!(egress_failure(&error).contains("407"));
        tokio::time::timeout(Duration::from_secs(5), server)
            .await
            .unwrap()
            .unwrap();
    }
    #[test]
    fn publish_errors_report_fields_without_echoing_credentials() {
        let value=json!({"code":40002,"message":"video_url: URL ownership unverified https://example.test/?secret=private"});
        let msg=publish_reason("business/video/publish",&value);
        assert!(msg.contains("video_url") && msg.contains("域名"));
        assert!(!msg.contains("private") && !msg.contains("https"));
        assert!(publish_reason("tt_user/oauth2/token",&value).is_empty());
    }

    #[test]
    fn authorize_url_whitelists_tiktok_and_registered_redirect() {
        let cb = "https://erp.example/auth/tiktok-business/callback/";
        let source=format!("https://www.tiktok.com/v2/auth/authorize?client_key=key&response_type=code&scope=video.list&redirect_uri={cb}&state=old");
        assert!(!authorization_url(&source, cb)
            .unwrap()
            .as_str()
            .contains("state"));
        assert!(authorization_url(&source.replace("www.tiktok.com", "other.example"), cb).is_err());
        assert!(authorization_url(&source, "https://other.example/").is_err());
    }
}
