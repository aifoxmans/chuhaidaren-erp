use crate::{
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    routes::{creators::creator_token, shops::{load_app, shop_token}},
    tiktok::{self, TikTokApp},
    AppState,
};
use axum::{extract::{Query, State}, Json};
use serde::Deserialize;
use serde_json::{json,Value};
use uuid::Uuid;

pub struct ShopCtx {
    pub app: TikTokApp,
    pub app_id: Uuid,
    pub token: String,
    pub cipher: String,
}

pub async fn load_shop_ctx(state: &AppState, tenant_id: Uuid, shop_id: Uuid) -> ApiResult<ShopCtx> {
    let app_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT platform_app_id FROM shops WHERE id = $1 AND tenant_id = $2",
    )
    .bind(shop_id)
    .bind(tenant_id)
    .fetch_optional(&state.pool)
    .await?;
    let app_id = app_id.ok_or_else(|| ApiError::not_found("shop not found"))?;
    let app = load_app(state, app_id).await?;
    let (token, cipher) = shop_token(state, shop_id, app_id).await?;
    Ok(ShopCtx { app, app_id, token, cipher })
}

pub fn shop_log(state: &AppState, tenant_id: Uuid, shop_id: Uuid, app_id: Uuid) -> tiktok::ApiLogCtx {
    tiktok::ApiLogCtx {
        pool: state.pool.clone(),
        tenant_id: Some(tenant_id),
        shop_id: Some(shop_id),
        platform_app_id: Some(app_id),
        trigger: "manual",
    }
}

fn cipher_q(ctx: &ShopCtx) -> Vec<(String, String)> {
    vec![("shop_cipher".to_string(), ctx.cipher.clone())]
}

#[derive(Deserialize)]
pub struct RangeQuery {
    pub shop_id: Uuid,
    pub start_date: String,
    pub end_date: String,
}

/// Latest date (UTC, YYYY-MM-DD) the analytics APIs can serve: `lag_days`
/// before today. ISO dates compare lexicographically = chronologically.
fn latest_available(lag_days: i64) -> String {
    (chrono::Utc::now().date_naive() - chrono::Duration::days(lag_days)).to_string()
}

fn performance_dates(range: &RangeQuery, latest: chrono::NaiveDate) -> ApiResult<[(String, String); 2]> {
    let parse = |value: &str| chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .map_err(|_| ApiError::bad("日期格式应为 YYYY-MM-DD"));
    let start = parse(&range.start_date)?;
    let end = parse(&range.end_date)?;
    if start > end {
        return Err(ApiError::bad("开始日期不能晚于结束日期"));
    }
    // ERP includes both selected days. TikTok uses an exclusive end date.
    let last_day = end.min(latest);
    let until = last_day.succ_opt().ok_or_else(|| ApiError::bad("结束日期超出范围"))?;
    Ok([
        ("start_date_ge".into(), start.min(last_day).to_string()),
        ("end_date_lt".into(), until.to_string()),
    ])
}

async fn shop_analytics(
    state: &AppState,
    tenant: Uuid,
    q: &RangeQuery,
    path: &str,
    extra: Vec<(String, String)>,
) -> ApiResult<Json<Value>> {
    let latest = chrono::Utc::now().date_naive() - chrono::Duration::days(1);
    let dates = performance_dates(q, latest)?;
    let ctx = load_shop_ctx(state, tenant, q.shop_id).await?;
    let log = shop_log(state, tenant, q.shop_id, ctx.app_id);
    let mut query = cipher_q(&ctx);
    query.extend(dates);
    query.extend(extra);
    let v = tiktok::api_call(&state.http, &ctx.app, &ctx.token, "GET", path, &query, None, Some(&log))
        .await
        .map_err(|e| ApiError::bad(e.to_string()))?;
    Ok(ok(v))
}

pub(super) async fn trend_video(state:&AppState,tenant:Uuid,shop:Uuid,id:&str,start:chrono::NaiveDate,end:chrono::NaiveDate)->ApiResult<Value>{
    let range=RangeQuery{shop_id:shop,start_date:start.to_string(),end_date:end.to_string()};
    let mut cursor=String::new();
    for _ in 0..10 {
        let mut extra=vec![("page_size".into(),"100".into())];
        if !cursor.is_empty(){extra.push(("page_token".into(),cursor.clone()));}
        let Json(resp)=shop_analytics(state,tenant,&range,"/analytics/202605/shop_videos/performance",extra).await?;
        let data=&resp["data"];
        if let Some(v)=data["videos"].as_array().and_then(|rows|rows.iter().find(|v|v["id"].as_str()==Some(id))){
            let mut out=v.clone();out["window_start"]=json!(start);out["window_end"]=json!(end);return Ok(out)
        }
        let next=data["next_page_token"].as_str().unwrap_or("");
        if next.is_empty() || next==cursor{break}cursor=next.to_string();
    }
    Err(ApiError::not_found("平台在归因窗口尚未返回该作品"))
}

pub async fn shop_performance(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<RangeQuery>,
) -> ApiResult<Json<Value>> {
    shop_analytics(&state, user.tenant_id, &q, "/analytics/202609/shop/performance", vec![]).await
}

pub async fn shop_products_performance(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<RangeQuery>,
) -> ApiResult<Json<Value>> {
    shop_analytics(&state, user.tenant_id, &q, "/analytics/202605/shop_products/performance", vec![]).await
}

#[derive(Deserialize)]
pub struct VideoListQuery {
    #[serde(flatten)]
    range: RangeQuery,
    page_token: Option<String>,
    page_size: Option<u32>,
    product_id: Option<String>,
    #[serde(default)]
    posted_in_range: bool,
}

pub async fn shop_video_overview(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<RangeQuery>,
) -> ApiResult<Json<Value>> {
    shop_analytics(&state, user.tenant_id, &q, "/analytics/202609/shop_videos/overview_performance",
        vec![("granularity".into(), "1D".into())]).await
}

pub async fn shop_videos_performance(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<VideoListQuery>,
) -> ApiResult<Json<Value>> {
    let mut token = q.page_token.filter(|s| !s.is_empty());
    let mut seen = std::collections::HashSet::new();
    let mut size = q.page_size;
    if q.posted_in_range { size = Some(size.unwrap_or(100)); }
    if size.is_some_and(|n| !(1..=100).contains(&n)) { return Err(ApiError::bad("每页可查询 1 到 100 条视频")); }
    let mut page = 1;
    loop {
        let mut extra = Vec::new();
        if let Some(t) = token.take() {
            seen.insert(t.clone());
            extra.push(("page_token".into(),t));
        }
        if let Some(n) = size { extra.push(("page_size".into(),n.to_string())); }
        let Json(mut response) = shop_analytics(&state,user.tenant_id,&q.range,"/analytics/202605/shop_videos/performance",extra).await?;
        let Some(data) = response["data"].as_object_mut() else { return Ok(Json(response)); };
        if q.product_id.is_some() || q.posted_in_range {
            if let Some(rows) = data.get_mut("videos").and_then(Value::as_array_mut) {
                rows.retain(|v| q.product_id.as_ref().is_none_or(|p| video_has_product(v,p)) &&
                    (!q.posted_in_range || posted_in_range(&v["video_post_time"],&q.range.start_date,&q.range.end_date)));
            }
            data.remove("total_count");
        }
        let next = data.get("next_page_token").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_owned);
        if next.as_ref().is_some_and(|t| seen.contains(t)) { data.remove("next_page_token"); return Ok(Json(response)); }
        if !q.posted_in_range || page>=3 || next.is_none() || data.get("videos").and_then(Value::as_array).is_some_and(|rows| !rows.is_empty()) {
            return Ok(Json(response));
        }
        token=next;
        page+=1;
    }
}

fn posted_in_range(time:&Value, start:&str, end:&str) -> bool {
    let day = if let Some(date)=time.as_str().and_then(|v|v.get(..10)).and_then(|v|chrono::NaiveDate::parse_from_str(v,"%Y-%m-%d").ok()) {
        date
    } else {
        let stamp=time.as_i64().or_else(||time.as_str()?.parse().ok());
        let Some(time)=stamp.and_then(|n| if n>=1_000_000_000_000 {chrono::DateTime::from_timestamp_millis(n)} else {chrono::DateTime::from_timestamp(n,0)}) else {return false;};
        time.date_naive()
    };
    let formatted=day.to_string();
    start<=formatted.as_str() && formatted.as_str()<=end

}

fn video_has_product(video: &Value, product_id: &str) -> bool {
    !product_id.is_empty() && video["products"].as_array().is_some_and(|products|
        products.iter().any(|p| p["id"].as_str() == Some(product_id)))
}

#[derive(Deserialize)]
pub struct VideoMediaQuery {
    shop_id: Uuid,
    video_ids: String,
}

pub async fn shop_video_media(
    State(state): State<AppState>, user: AuthUser, Query(q): Query<VideoMediaQuery>,
) -> ApiResult<Json<Value>> {
    Ok(ok(reference_media_for(&state, user.tenant_id, q.shop_id, &q.video_ids).await?))
}

pub(super) async fn reference_media_for(state: &AppState, tenant: Uuid, shop: Uuid, video_ids: &str) -> ApiResult<Value> {
    let q = VideoMediaQuery { shop_id: shop, video_ids: video_ids.to_owned() };
    let ids: Vec<&str> = q.video_ids.split(',').collect();
    if ids.len() > 16 || ids.iter().any(|id| !(15..=25).contains(&id.len()) || !id.bytes().all(|b| b.is_ascii_digit())) {
        return Err(ApiError::bad("视频编号无效"));
    }
    let ctx = load_shop_ctx(&state, tenant, q.shop_id).await?;
    let mut query = cipher_q(&ctx);
    let until = chrono::Utc::now().date_naive();
    query.extend([
        ("video_ids".into(), q.video_ids.clone()),
        ("start_date_ge".into(), (until - chrono::Duration::days(7)).to_string()),
        ("end_date_lt".into(), until.to_string()),
    ]);
    // Playback URLs can be signed. Keep them out of the persisted analytics logs.
    let data = tiktok::api_call(&state.http, &ctx.app, &ctx.token, "GET",
        "/analytics/202609/shop_videos/batch_performance", &query, None, None).await
        .map_err(|err| {
            let message = err.to_string();
            let code = message.split_once(" code=").and_then(|(_, tail)| tail.split_whitespace().next())
                .and_then(|s| s.parse::<i64>().ok());
            ApiError::bad(code.map(|n| format!("TikTok Shop 暂未返回视频详情（代码 {n}）"))
                .unwrap_or_else(|| "暂时无法从 TikTok Shop 读取视频详情".into()))
        })?;
    let mut media = serde_json::Map::new();
    for row in data["videos"].as_array().into_iter().flatten() {
        let video = &row["video"];
        let id = [&video["id"], &row["video_id"]].into_iter().find_map(|v|
            v.as_str().map(str::to_owned).or_else(|| v.as_u64().map(|n| n.to_string())));
        if let Some(id) = id.filter(|id| ids.contains(&id.as_str())) {
            media.insert(id, serde_json::json!({
                "play_url":video["play_url"], "thumbnail_url":video["thumbnail_url"],
                "preview_url":super::shop_video_file::issue(&state.config.jwt_secret,tenant,super::shop_video_file::MediaOwner::Shop(q.shop_id),video["play_url"].as_str(),false),
                "poster_url":super::shop_video_file::issue(&state.config.jwt_secret,tenant,super::shop_video_file::MediaOwner::Shop(q.shop_id),video["thumbnail_url"].as_str(),true)
            }));
        }
    }
    Ok(Value::Object(media))
}

#[derive(Deserialize)]
pub struct BestsellingQuery {
    pub shop_id: Uuid,
    pub kind: String,
    pub date: String,
    pub time_slot: Option<String>,
    pub currency: Option<String>,
    pub author_type: Option<String>,
}

pub async fn bestselling(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<BestsellingQuery>,
) -> ApiResult<Json<Value>> {
    let kind = match q.kind.as_str() {
        "products" | "creators" | "videos" | "lives" => q.kind.as_str(),
        _ => return Err(ApiError::bad("kind must be products|creators|videos|lives")),
    };
    let ctx = load_shop_ctx(&state, user.tenant_id, q.shop_id).await?;
    let log = shop_log(&state, user.tenant_id, q.shop_id, ctx.app_id);
    // The platform requires shop_cipher on ALL bestselling kinds (verified
    // live 2026-11-25: products/videos return 106013 without it).
    let mut query = cipher_q(&ctx);
    // Bestselling data lags ~2 days: the platform rejects later dates with
    // 28001022 ("date must be on or before <today-2>"). Clamp to the latest
    // available date so default "today" queries return data, not an error.
    let latest = latest_available(2);
    let date = if q.date > latest { latest } else { q.date.clone() };
    query.push(("date".to_string(), date));
    query.push((
        "time_slot".to_string(),
        q.time_slot.clone().unwrap_or_else(|| "7D".to_string()),
    ));
    if let Some(c) = &q.currency {
        query.push(("currency".into(), c.clone()));
    }
    if kind == "creators" {
        query.push(("author_type".into(), q.author_type.clone().unwrap_or_else(|| "ALL".to_string())));
    }
    let path = format!("/analytics/202511/{kind}/bestselling");
    let v = tiktok::api_call(&state.http, &ctx.app, &ctx.token, "GET", &path, &query, None, Some(&log))
        .await
        .map_err(|e| ApiError::bad(e.to_string()))?;

    Ok(ok(v))
}

#[derive(Deserialize)]
pub struct LiveRoomQuery {
    pub creator_id: Uuid,
    pub live_id: String,
}

/// Live room core stats for a creator-authorized account
/// (GET /analytics/202502/live_rooms/{id}/core_stats).
pub async fn live_room_stats(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<LiveRoomQuery>,
) -> ApiResult<Json<Value>> {
    let app_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT platform_app_id FROM creators WHERE id = $1 AND tenant_id = $2",
    )
    .bind(q.creator_id)
    .bind(user.tenant_id)
    .fetch_optional(&state.pool)
    .await?;
    let app_id = app_id.ok_or_else(|| ApiError::not_found("creator not found"))?;
    let app = load_app(&state, app_id).await?;
    let token = creator_token(&state, q.creator_id).await?;
    let log = tiktok::ApiLogCtx {
        pool: state.pool.clone(),
        tenant_id: Some(user.tenant_id),
        shop_id: None,
        platform_app_id: Some(app_id),
        trigger: "manual",
    };
    let path = format!("/analytics/202502/live_rooms/{}/core_stats", q.live_id);
    let v = tiktok::api_call(&state.http, &app, &token, "GET", &path, &[], None, Some(&log))
        .await
        .map_err(|e| ApiError::bad(e.to_string()))?;
    Ok(ok(v))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn video_references_match_an_exact_platform_product_even_in_a_multi_product_video() {
        let v = serde_json::json!({"title":"similar product", "products":[{"id":"123"},{"id":"345"}]});
        assert!(video_has_product(&v,"345"));
        assert!(!video_has_product(&v,"12"));
        assert!(!video_has_product(&v,"similar product"));
        assert!(!video_has_product(&serde_json::json!({}),""));
    }

    #[test]
    fn video_list_reads_the_same_dates_with_or_without_a_cursor() {
        let path = format!("/analytics/shop-videos?shop_id={}&start_date=2026-01-02&end_date=2026-01-09", Uuid::nil());
        for (suffix, expected) in [("", None), ("&page_token=a%2Bb%3D", Some("a+b="))] {
            let uri = format!("{path}{suffix}").parse().unwrap();
            let Query(q) = Query::<VideoListQuery>::try_from_uri(&uri).unwrap();
            assert_eq!(q.range.shop_id, Uuid::nil());
            assert_eq!(q.range.start_date, "2026-01-02");
            assert_eq!(q.range.end_date, "2026-01-09");
            assert_eq!(q.page_token.as_deref(), expected);
        }
    }

    #[test]
    fn shop_performance_sends_an_inclusive_start_and_exclusive_end() {
        let latest = chrono::NaiveDate::from_ymd_opt(2024, 3, 2).unwrap();
        let dates = |start: &str, end: &str| performance_dates(&RangeQuery {
            shop_id: Uuid::nil(), start_date: start.into(), end_date: end.into(),
        }, latest);

        for (start, end, until) in [
            ("2024-02-29", "2024-02-29", "2024-03-01"),
            ("2024-02-28", "2024-03-01", "2024-03-02"),
            ("2024-03-01", "2024-03-05", "2024-03-03"),
        ] {
            assert_eq!(dates(start, end).unwrap(), [
                ("start_date_ge".to_owned(), start.to_owned()),
                ("end_date_lt".to_owned(), until.to_owned()),
            ]);
        }
        assert!(dates("2024-02-30", "2024-03-01").is_err());
        assert!(dates("2024-03-02", "2024-03-01").is_err());
    }
    #[test]
    fn video_rows_use_the_selected_publication_dates_inclusively() {
        let accepts=|t|super::posted_in_range(&t,"2026-12-02","2026-12-08");
        assert!(accepts(serde_json::json!("2026-12-02 00:00:00")));
        assert!(accepts(serde_json::json!("2026-12-08T23:59:59")));
        assert!(accepts(serde_json::json!("1796674365")));
        assert!(!accepts(serde_json::json!("2025-12-29 19:10:22")));
        assert!(!accepts(serde_json::json!("2026-12-09")));
        assert!(!accepts(serde_json::Value::Null));
    }

}
