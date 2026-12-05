use crate::{auth::AuthUser, error::{ok, ApiError, ApiResult}, routes::analytics::{load_shop_ctx, shop_log}, tiktok, AppState};
use axum::{extract::{Query, State}, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::HashMap, sync::{Arc, LazyLock, Mutex}, time::{Duration, Instant}};
use tokio::sync::{OnceCell, Semaphore};
use uuid::Uuid;

#[derive(Deserialize)]
pub struct CreatorMediaQuery {
    pub shop_id: Uuid,
    pub open_id: Option<String>,
    pub name: Option<String>,
}

type Cached = (Instant, Arc<OnceCell<Value>>);
static CACHE: LazyLock<Mutex<HashMap<String, Cached>>> = LazyLock::new(|| Mutex::new(HashMap::new()));
static LOOKUPS: Semaphore = Semaphore::const_new(6);

fn avatar(creator: &Value) -> Option<&str> {
    creator.pointer("/avatar/url").or_else(|| creator.get("avatar_url"))
        .and_then(Value::as_str).filter(|s| s.starts_with("https://") || s.starts_with("http://"))
}

/// Exact identity matching only. Display names alone may identify several people.
fn match_creator<'a>(creators: &'a [Value], open_id: &str, name: &str) -> Option<&'a Value> {
    if !open_id.is_empty() {
        if let Some(c) = creators.iter().find(|c| ["creator_open_id", "creator_user_id", "open_id"]
            .iter().any(|key| c.get(key).and_then(Value::as_str) == Some(open_id))) { return Some(c); }
    }
    // The marketplace may omit open IDs. An exact unique username is still
    // authoritative; never fall back to a nickname when an ID was supplied.
    let names: Vec<&Value> = creators.iter().filter(|c| c.get("username").and_then(Value::as_str)
        .map(|n| n.eq_ignore_ascii_case(name.trim_start_matches('@'))).unwrap_or(false)
        && (open_id.is_empty() || !["creator_open_id", "creator_user_id", "open_id"].iter()
            .any(|key| c.get(key).and_then(Value::as_str).map(|s| !s.is_empty()).unwrap_or(false)))).collect();
    if names.len() == 1 { return names.first().copied(); }
    if !open_id.is_empty() { return None; }
    let nicknames: Vec<&Value> = creators.iter().filter(|c| c.get("nickname").and_then(Value::as_str)
        .map(|n| n.eq_ignore_ascii_case(name)).unwrap_or(false)).collect();
    if nicknames.len() == 1 { nicknames.first().copied() } else { None }
}

fn result(creator: &Value) -> Value {
    match avatar(creator) {
        Some(url) => json!({"image_url": url, "source": "creator_avatar", "username": creator.get("username"), "status": "ready"}),
        None => json!({"status": "unavailable", "message": "平台未提供该达人的头像"}),
    }
}

fn lookup_error(error: &anyhow::Error) -> Value {
    let message = error.to_string();
    if message.contains("code=105005 ") {
        return json!({"status":"permission_required", "required_scope":"seller.creator_marketplace.read",
            "message":"当前应用无法访问达人市场接口，暂时无法获取达人头像。可用权限取决于应用类别、目标市场和应用类型；后台未显示该权限时，需先核对应用能力，重复店铺授权不会新增应用权限。"});
    }
    json!({"status":"error","message":message.split(" raw=").next().unwrap_or("头像查询失败")})
}

/// Independent, cached media lookup: slow avatar requests never block the ranking.
pub async fn creator_media(State(state): State<AppState>, user: AuthUser, Query(q): Query<CreatorMediaQuery>) -> ApiResult<Json<Value>> {
    let open_id = q.open_id.unwrap_or_default();
    let name = q.name.unwrap_or_default().trim().to_string();
    if (open_id.is_empty() && name.is_empty()) || open_id.len() > 256 || name.chars().count() > 100
        || !open_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err(ApiError::bad("invalid creator identity"));
    }
    // Authorize before accessing cache; never reuse another tenant/shop's token.
    let ctx = load_shop_ctx(&state, user.tenant_id, q.shop_id).await?;
    // TikTok Shop and Accounts API issue different open IDs. Only match a handle supplied as such.
    if let Some(handle) = name.strip_prefix('@') {
        let photo: Option<String> = sqlx::query_scalar("SELECT profile->>'profile_image' FROM business_accounts a JOIN business_app b USING(app_id)
            WHERE tenant_id=$1 AND lower(profile->>'username')=lower($2) AND refresh_until>now()
            AND profile_at>now()-interval '4 hours' AND profile->>'profile_image' LIKE 'https://%' LIMIT 1")
            .bind(user.tenant_id).bind(handle).fetch_optional(&state.pool).await?;
        if let Some(url)=photo { return Ok(ok(json!({"status":"ready","image_url":url,"source":"authorized_profile"}))); }
    }
    let key = format!("{}:{}:{}:{}", user.tenant_id, q.shop_id, open_id, name.to_lowercase());
    let cell = {
        let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        cache.retain(|_, (at, cell)| at.elapsed() < Duration::from_secs(
            if cell.get().and_then(|v| v.get("image_url")).is_some() { 600 } else { 60 }));
        if cache.len() >= 1024 { cache.clear(); }
        cache.entry(key).or_insert_with(|| (Instant::now(), Arc::new(OnceCell::new()))).1.clone()
    };
    let value = cell.get_or_init(|| async {
        let lookup = async {
            let _permit = LOOKUPS.acquire().await.expect("media semaphore stays open");
            let log = shop_log(&state, user.tenant_id, q.shop_id, ctx.app_id);
            let query = vec![("shop_cipher".into(), ctx.cipher.clone())];
            if !open_id.is_empty() {
                let mut direct_query = query.clone();
                direct_query.push(("data_groups".into(), "BASIC_CREATOR_INFORMATION".into()));
                let path = format!("/affiliate_seller/202608/marketplace_creators/{open_id}");
                match tiktok::api_call(&state.http, &ctx.app, &ctx.token, "GET", &path, &direct_query, None, Some(&log)).await {
                    Ok(v) => {
                        let creator = v.get("creator").unwrap_or(&v);
                        if avatar(creator).is_some() { return result(creator); }
                    },
                    Err(e) if name.is_empty() || e.to_string().contains("code=105005 ") => return lookup_error(&e),
                    Err(_) => {},
                }
            }
            if name.is_empty() { return json!({"status":"unavailable","message":"平台未提供该达人的头像"}); }
            let mut search_query = query;
            search_query.push(("page_size".into(), "12".into()));
            match tiktok::api_call(&state.http, &ctx.app, &ctx.token, "POST",
                "/affiliate_seller/202608/marketplace_creators/search", &search_query,
                Some(json!({"keyword":name,"data_groups":["BASIC_CREATOR_INFORMATION"]})), Some(&log)).await {
                Ok(v) => {
                    let creators = v.get("creators").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
                    match match_creator(creators, &open_id, &name) {
                        Some(c) => result(c),
                        None => json!({"status":"unavailable","message":"未找到可确认身份的达人头像"}),
                    }
                },
                Err(e) => lookup_error(&e),
            }
        };
        tokio::time::timeout(Duration::from_secs(25), lookup).await
            .unwrap_or_else(|_| json!({"status":"error","message":"头像查询超时，请稍后重试"}))
    }).await;
    Ok(ok(value.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn missing_scope_has_actionable_error_without_raw_response() {
        let error = anyhow::anyhow!("tiktok api /search code=105005 message=Access denied raw={{}}");
        let value = lookup_error(&error);
        assert_eq!(value["status"], "permission_required");
        assert_eq!(value["required_scope"], "seller.creator_marketplace.read");
        assert!(!value["message"].as_str().unwrap().contains("raw="));
    }
    #[test]
    fn media_identity_is_unambiguous() {
        let creators = vec![json!({"username":"alpha","nickname":"Same","creator_open_id":"a"}),
            json!({"username":"beta","nickname":"Same","creator_open_id":"b"})];
        assert_eq!(match_creator(&creators,"a","Same").unwrap()["username"], "alpha");
        assert!(match_creator(&creators,"","Same").is_none());
        assert!(match_creator(&creators,"missing","Same").is_none());
        assert!(match_creator(&creators,"missing","@ALPHA").is_none());
        assert_eq!(match_creator(&[json!({"username":"alpha"})],"missing","@ALPHA").unwrap()["username"], "alpha");
    }
}
