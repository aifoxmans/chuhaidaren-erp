use super::business::{check_egress, deployment_proxy_url, http_client, Output};
use crate::{
    ai::{decrypt_key, encrypt_key},
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    AppState,
};
use axum::{extract::State, http::StatusCode, Json};
use reqwest::{Client, Url};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::Instant,
};

#[derive(Clone, Default)]
pub struct ClientCache(Arc<Mutex<VecDeque<(String, Client)>>>);

async fn stored(s: &AppState) -> ApiResult<Option<String>> {
    Ok(
        sqlx::query_scalar("SELECT url_enc FROM business_proxy WHERE singleton")
            .fetch_optional(&s.pool)
            .await?,
    )
}

fn decode(s: &AppState, encrypted: &str) -> ApiResult<String> {
    decrypt_key(&s.config.jwt_secret, encrypted)
        .ok_or_else(|| ApiError::internal("无法读取已保存的代理，请平台管理员重新配置"))
}

pub fn client_for(s: &AppState, encrypted: Option<&str>) -> ApiResult<Client> {
    let Some(key) = encrypted else {
        return Ok(s.business_http.clone());
    };
    let mut cache = s
        .business_proxy_cache
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some((_, client)) = cache.iter().find(|(cached_key, _)| cached_key == key) {
        return Ok(client.clone());
    }
    let client = http_client(&decode(s, key)?)?;
    if cache.len() >= 32 {
        cache.pop_front();
    }
    cache.push_back((key.to_owned(), client.clone()));
    Ok(client)
}

pub async fn active_client(s: &AppState) -> ApiResult<Client> {
    client_for(s, stored(s).await?.as_deref())
}

// Reference downloads reuse an existing configured proxy without changing the
// Business API's route. The caller must not log this credential-bearing value.
pub(super) async fn reference_proxy_url(s: &AppState) -> ApiResult<String> {
    match stored(s).await?.filter(|key| !key.is_empty()) {
        Some(key) => decode(s, &key),
        None => Ok(deployment_proxy_url()),
    }
}

pub(super) fn proxy_url(input: &str) -> ApiResult<Url> {
    let invalid =
        || ApiError::bad("请输入完整的 HTTP 或 HTTPS 代理地址，仅支持主机、端口和可选的认证信息");
    if input.len() > 2048
        || input
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || c == '\\')
        || !input
            .split_once("://")
            .is_some_and(|(_, authority)| !authority.trim_end_matches('/').contains('/'))
    {
        return Err(invalid());
    }
    let url = Url::parse(input).map_err(|_| invalid())?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.has_host()
        || url.port() == Some(0)
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(invalid());
    }
    Ok(url)
}

// Only an origin is ever returned, including when the deployment URL has credentials.
fn view(s: &AppState, encrypted: Option<&str>) -> ApiResult<Value> {
    let default_endpoint = match deployment_proxy_url().trim() {
        "" => "直连".to_owned(),
        value => Url::parse(value)
            .ok()
            .map(|u| u.origin().ascii_serialization())
            .unwrap_or_else(|| "部署代理".to_owned()),
    };
    let (mode, endpoint) = match encrypted {
        Some("") => ("direct", "直连".to_owned()),
        Some(key) => (
            "custom",
            proxy_url(&decode(s, key)?)?.origin().ascii_serialization(),
        ),
        None => ("default", default_endpoint.clone()),
    };
    Ok(json!({ "mode": mode, "endpoint": endpoint, "default_endpoint": default_endpoint }))
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Default,
    Direct,
    Custom,
}

#[derive(Deserialize)]
pub struct Update {
    mode: Mode,
    #[serde(default)]
    url: String,
}

impl Update {
    async fn candidate(&self, s: &AppState) -> ApiResult<Option<String>> {
        match self.mode {
            Mode::Default => Ok(None),
            Mode::Direct => Ok(Some(String::new())),
            Mode::Custom if self.url.is_empty() => {
                let saved = stored(s)
                    .await?
                    .filter(|key| !key.is_empty())
                    .ok_or_else(|| ApiError::bad("请填写指定代理的地址"))?;
                Ok(Some(saved))
            }
            Mode::Custom => {
                let url = proxy_url(self.url.trim())?;
                Ok(Some(encrypt_key(&s.config.jwt_secret, url.as_str())))
            }
        }
    }
}

pub async fn get(State(s): State<AppState>, user: AuthUser) -> Output {
    user.require_platform_admin()?;
    Ok(ok(view(&s, stored(&s).await?.as_deref())?))
}

pub async fn save(State(s): State<AppState>, user: AuthUser, Json(update): Json<Update>) -> Output {
    user.require_platform_admin()?;
    let candidate = update.candidate(&s).await?;
    let result = view(&s, candidate.as_deref())?;
    if update.mode == Mode::Custom && update.url.is_empty() {
        return Ok(ok(result));
    }
    if let Some(key) = candidate {
        sqlx::query(
            "INSERT INTO business_proxy (url_enc) VALUES ($1)
            ON CONFLICT (singleton) DO UPDATE SET url_enc=EXCLUDED.url_enc",
        )
        .bind(key)
        .execute(&s.pool)
        .await?;
    } else {
        sqlx::query("DELETE FROM business_proxy WHERE singleton")
            .execute(&s.pool)
            .await?;
    }
    Ok(ok(result))
}

pub async fn test(State(s): State<AppState>, user: AuthUser, Json(update): Json<Update>) -> Output {
    user.require_platform_admin()?;
    let client = match update.candidate(&s).await? {
        Some(key) => http_client(&decode(&s, &key)?)?,
        None => s.business_http.clone(),
    };
    let start = Instant::now();
    check_egress(&client).await
        .map_err(|err| ApiError::new(StatusCode::BAD_GATEWAY, err.to_string()))?;
    Ok(ok(
        json!({ "elapsed_ms": start.elapsed().as_millis() as u64 }),
    ))
}
