use super::{business_proxy, creators::refresh_creator_profile, playback::upstream_file, shop_video_file::cdn_url};
use crate::{auth::AuthUser, error::{ApiError, ApiResult}, AppState};
use axum::{extract::{Path, State}, http::header, response::Response};
use uuid::Uuid;

async fn image(client: &reqwest::Client, url: &str) -> ApiResult<Response> {
    if !cdn_url(url) { return Err(ApiError::bad("暂无可读取的账号头像")); }
    let (mut response, mime) = upstream_file(client.get(url), None, true).await?;
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, mime.parse().map_err(|_| ApiError::bad("头像格式无效"))?);
    headers.insert(header::CACHE_CONTROL, "private, max-age=300".parse().unwrap());
    headers.insert(header::VARY, "Authorization, x-view-tenant".parse().unwrap());
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    Ok(response)
}

pub async fn business(State(s): State<AppState>, user: AuthUser, Path(id): Path<Uuid>) -> ApiResult<Response> {
    let a = super::business::account(&s, user.tenant_id, id).await?;
    a.check("user.info.basic")?;
    let url: Option<String> = sqlx::query_scalar("SELECT profile->>'profile_image' FROM business_accounts WHERE tenant_id=$1 AND id=$2")
        .bind(user.tenant_id).bind(id).fetch_one(&s.pool).await?;
    if let Ok(response) = image(&a.client, url.as_deref().unwrap_or("")).await { return Ok(response); }
    let fresh = super::business::sync_profile(&s, user.tenant_id, id).await?;
    image(&a.client, fresh["profile_image"].as_str().unwrap_or("")).await
}

pub async fn creator(State(s): State<AppState>, user: AuthUser, Path(id): Path<Uuid>) -> ApiResult<Response> {
    let (url, proxy): (String, Option<String>) = sqlx::query_as(
        "SELECT c.avatar_url, a.proxy_enc FROM eligible_app_creators c JOIN platform_apps a ON a.id=c.platform_app_id
         WHERE c.id=$1 AND c.tenant_id=$2")
        .bind(id).bind(user.tenant_id).fetch_optional(&s.pool).await?.ok_or_else(|| ApiError::not_found("未找到达人账号"))?;
    let client = business_proxy::client_for(&s, proxy.as_deref())?;
    if let Ok(response) = image(&client, &url).await { return Ok(response); }
    let fresh = refresh_creator_profile(State(s), user, Path(id)).await?;
    image(&client, fresh["data"]["avatar_url"].as_str().unwrap_or("")).await
}
