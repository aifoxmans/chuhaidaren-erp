use super::business::{account, call, Account, Output};
use crate::{
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    AppState,
};
use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

#[derive(Default, Deserialize)]
pub struct Page {
    ids: Option<String>,
    cursor: Option<i64>,
    video_id: Option<String>,
    comment_id: Option<String>,
    days: Option<i64>,
}
fn params(a: &Account, p: &Page) -> Vec<(&'static str, String)> {
    let mut v = vec![("business_id", a.open.clone()), ("max_count", "20".into())];
    if let Some(c) = p.cursor {
        v.push(("cursor", c.to_string()));
    }
    v
}
fn identifier(s: Option<&str>) -> ApiResult<&str> {
    s.filter(|s| {
        !s.is_empty()
            && s.len() <= 128
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    })
    .ok_or_else(|| ApiError::bad("缺少有效的作品或评论 ID"))
}
pub async fn videos(
    State(s): State<AppState>,
    u: AuthUser,
    Path(id): Path<Uuid>,
    Query(p): Query<Page>,
) -> Output {
    Ok(ok(video_data(&s,u.tenant_id,id,&p).await?))
}
pub(super) async fn outcome_video(s:&AppState,tenant:Uuid,account:Uuid,item:&str)->ApiResult<Value>{
    let data=video_data(s,tenant,account,&Page{ids:Some(item.into()),..Default::default()}).await?;
    data["videos"].as_array().and_then(|v|v.iter().find(|v|v["item_id"].as_str()==Some(item))).cloned()
        .ok_or_else(||ApiError::not_found("平台尚未返回作品指标"))
}
async fn video_data(s:&AppState,tenant:Uuid,id:Uuid,p:&Page)->ApiResult<Value>{
    let a = account(s, tenant, id).await?;
    a.check("video.list")?;
    let mut q = params(&a, &p);
    if let Some(ids) = p.ids.as_deref() {
        let ids: Vec<_> = ids.split(',').collect();
        if ids.len() > 20
            || ids
                .iter()
                .any(|id| id.is_empty() || id.len() > 25 || !id.bytes().all(|b| b.is_ascii_digit()))
        {
            return Err(ApiError::bad("每次最多查询 20 个有效作品 ID"));
        }
        q.push(("filters", json!({"video_ids":ids}).to_string()));
    }
    let mut fields = vec![
        "item_id",
        "media_type",
        "create_time",
        "caption",
        "thumbnail_url",
        "share_url",
        "likes",
        "comments",
        "shares",
        "video_views",
    ];
    if a.has("video.insights") {
        fields.extend(["average_time_watched", "full_video_watched_rate"]);
    }
    q.push(("fields", json!(fields).to_string()));
    let mut data = page_data(call(&a.client, "business/video/list", Some(&a.token), &q, None).await?);
    if let Some(videos) = data["videos"].as_array_mut() {
        for video in videos {
            let cover = super::shop_video_file::issue(&s.config.jwt_secret, tenant,
                super::shop_video_file::MediaOwner::BusinessAccount(id), video["thumbnail_url"].as_str(), true);
            if let Some(url) = cover { video["poster_url"] = Value::String(url); }
        }
    }
    Ok(data)
}

fn page_data(mut v: Value) -> Value {
    // JavaScript cannot represent every 64-bit pagination cursor exactly.
    if v["cursor"].is_number() {
        v["cursor"] = json!(v["cursor"].to_string());
    }
    v
}
pub async fn insights(
    State(s): State<AppState>,
    u: AuthUser,
    Path(id): Path<Uuid>,
    Query(p): Query<Page>,
) -> Output {
    let a = account(&s, u.tenant_id, id).await?;
    a.check("user.insights")?;
    let days = p.days.unwrap_or(7).clamp(1, 59);
    let today = chrono::Utc::now().date_naive();
    let q = [
        ("business_id", a.open),
        (
            "fields",
            json!([
                "video_views",
                "profile_views",
                "likes",
                "comments",
                "shares"
            ])
            .to_string(),
        ),
        (
            "start_date",
            (today - chrono::Duration::days(days)).to_string(),
        ),
        ("end_date", (today - chrono::Duration::days(1)).to_string()),
    ];
    Ok(ok(call(
        &a.client,
        "business/get",
        Some(&a.token),
        &q,
        None,
    )
    .await?))
}
pub async fn comments(
    State(s): State<AppState>,
    u: AuthUser,
    Path(id): Path<Uuid>,
    Query(p): Query<Page>,
) -> Output {
    let a = account(&s, u.tenant_id, id).await?;
    a.check("comment.list")?;
    let mut q = params(&a, &p);
    q.push(("video_id", identifier(p.video_id.as_deref())?.into()));
    q.push(("status", "ALL".into()));
    let path = if let Some(comment) = p.comment_id.as_deref() {
        q.push(("comment_id", identifier(Some(comment))?.into()));
        "business/comment/reply/list"
    } else {
        "business/comment/list"
    };
    Ok(ok(page_data(
        call(&a.client, path, Some(&a.token), &q, None).await?,
    )))
}
#[derive(Deserialize)]
pub struct CommentAction {
    video_id: String,
    comment_id: Option<String>,
    action: String,
    text: Option<String>,
}
pub async fn edit_comment(
    State(s): State<AppState>,
    u: AuthUser,
    Path(id): Path<Uuid>,
    Json(p): Json<CommentAction>,
) -> Output {
    let a = account(&s, u.tenant_id, id).await?;
    a.check("comment.list.manage")?;
    let mut body = json!({"business_id":a.open});
    if p.action != "create" {
        body["comment_id"] = json!(identifier(p.comment_id.as_deref())?);
    }
    let path = match p.action.as_str() {
        "create" | "reply" => {
            body["video_id"] = json!(identifier(Some(&p.video_id))?);
            body["text"] = json!(p
                .text
                .as_deref()
                .map(str::trim)
                .filter(|t| !t.is_empty() && t.len() <= 1200)
                .ok_or_else(|| ApiError::bad("评论须为 1 至 1200 字节的文本"))?);
            if p.action == "create" {
                "business/comment/create"
            } else {
                "business/comment/reply/create"
            }
        }
        "like" | "unlike" => {
            body["action"] = json!(p.action.to_uppercase());
            "business/comment/like"
        }
        "hide" | "unhide" => {
            body["action"] = json!(p.action.to_uppercase());
            body["video_id"] = json!(identifier(Some(&p.video_id))?);
            "business/comment/hide"
        }
        "delete" => "business/comment/delete",
        _ => return Err(ApiError::bad("无效的评论操作")),
    };
    Ok(ok(
        call(&a.client, path, Some(&a.token), &[], Some(body)).await?
    ))
}
async fn settings(a: &Account) -> ApiResult<Value> {
    call(
        &a.client,
        "business/video/settings",
        Some(&a.token),
        &[("business_id", a.open.clone())],
        None,
    )
    .await
}
pub async fn privacy(State(s): State<AppState>, u: AuthUser, Path(id): Path<Uuid>) -> Output {
    let a = account(&s, u.tenant_id, id).await?;
    a.check("video.publish")?;
    Ok(ok(settings(&a).await?))
}
#[derive(Deserialize)]
pub struct Publish {
    id: Uuid,
    kind: String,
    urls: Vec<String>,
    caption: String,
    #[serde(default)]
    title: String,
    draft: bool,
    privacy_level: Option<String>,
    brand: bool,
    branded: bool,
    ai: bool,
    #[serde(default="allow_comments_by_default")]
    allow_comment: bool,
}
fn allow_comments_by_default() -> bool { true }

fn post_body(a: &Account, p: &Publish, policy: &Value) -> ApiResult<Value> {
    let photo = p.kind == "photo";
    if (!photo && p.kind != "video")
        || p.urls.is_empty()
        || p.urls.len() > if photo { 35 } else { 1 }
    {
        return Err(ApiError::bad(
            "视频需要一个原片网址，图文需要 1 至 35 张图片",
        ));
    }
    for link in &p.urls {
        let url = reqwest::Url::parse(link).map_err(|_| ApiError::bad("素材网址格式错误"))?;
        if !matches!(url.scheme(), "https" | "http")
            || !url.has_host()
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return Err(ApiError::bad("请填写 TikTok 可访问的素材网址"));
        }
        let host = url.host_str().unwrap_or_default();
        if (host == "tiktok.com" || host.ends_with(".tiktok.com"))
            && (matches!(host, "vm.tiktok.com" | "vt.tiktok.com")
                || ["/@", "/player/", "/embed/", "/t/", "/share/"]
                    .iter()
                    .any(|p| url.path().starts_with(p)))
        {
            return Err(ApiError::bad(
                "这是 TikTok 分享或播放页面，请改用已验证域名上的素材文件网址",
            ));
        }
    }
    if p.caption.encode_utf16().count() > if photo { 4000 } else { 2200 }
        || p.title.encode_utf16().count() > 90
    {
        return Err(ApiError::bad("标题或文案超过平台长度限制"));
    }
    let mut info = json!({"caption":p.caption,"is_brand_organic":p.brand,"is_branded_content":p.branded,"is_ai_generated":p.ai,
        "disable_comment":policy["comment_disabled"].as_bool().unwrap_or(true)||!p.allow_comment});
    let mut body = json!({"business_id":a.open});
    if photo {
        body["photo_images"] = json!(p.urls);
        info["title"] = json!(p.title);
        info["is_draft"] = json!(p.draft);
    } else {
        body["video_url"] = json!(p.urls[0]);
        info["upload_to_draft"] = json!(p.draft);
        info["disable_duet"] = json!(true);
        info["disable_stitch"] = json!(true);
    }
    if !p.draft {
        let level = if photo {
            p.privacy_level.as_deref().unwrap_or("")
        } else {
            "PUBLIC_TO_EVERYONE"
        };
        if !policy["privacy_level_options"]
            .as_array()
            .is_some_and(|v| v.iter().any(|x| x == level))
            || (level == "SELF_ONLY" && p.branded)
        {
            return Err(ApiError::bad(
                "账号当前不允许该可见范围，请调整或上传到 TikTok 草稿",
            ));
        }
        if photo {
            info["privacy_level"] = json!(level);
        }
    }
    body["post_info"] = info;
    Ok(body)
}

pub async fn publish(
    State(s): State<AppState>,
    u: AuthUser,
    Path(id): Path<Uuid>,
    Json(p): Json<Publish>,
) -> Output {
    Ok(ok(send(&s,u.tenant_id,id,&p,None).await?))
}

pub(super) async fn send(s:&AppState, tenant:Uuid, id:Uuid, p:&Publish, studio:Option<Uuid>) -> ApiResult<Value> {
    let a = account(s, tenant, id).await?;
    a.check(if p.draft {
        "video.upload"
    } else {
        "video.publish"
    })?;
    let policy = if p.draft {
        Value::Null
    } else {
        settings(&a).await?
    };
    let body = post_body(&a, &p, &policy)?;
    let mut tx=s.pool.begin().await?;
    if let Some(task)=studio {
        sqlx::query("SELECT id FROM content_posts WHERE id=$1 AND tenant_id=$2 AND task_deleted_at IS NULL FOR UPDATE")
            .bind(task).bind(tenant).fetch_optional(&mut *tx).await?.ok_or_else(||ApiError::not_found("运营任务已删除"))?;
    }
    let inserted=sqlx::query("INSERT INTO business_posts(id,account_id,kind,caption,video_url,draft,studio_post_id) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO NOTHING")
        .bind(p.id).bind(id).bind(&p.kind).bind(&p.caption).bind(if p.kind=="video"{p.urls.first()}else{None}).bind(p.draft).bind(studio).execute(&mut *tx).await?.rows_affected();
    tx.commit().await?;
    if inserted == 0 {
        let status: Option<String> =
            sqlx::query_scalar("SELECT status FROM business_posts WHERE id=$1 AND account_id=$2 AND studio_post_id IS NOT DISTINCT FROM $3")
                .bind(p.id)
                .bind(id).bind(studio)
                .fetch_optional(&s.pool)
                .await?;
        return Ok(json!({"status":status.ok_or_else(||ApiError::bad("任务编号冲突，请刷新页面"))?}));
    }
    let path = if p.kind == "video" {
        "business/video/publish"
    } else {
        "business/photo/publish"
    };
    let res = call(&a.client, path, Some(&a.token), &[], Some(body)).await;
    let share = res
        .as_ref()
        .ok()
        .and_then(|v| v["share_id"].as_str())
        .filter(|s| !s.is_empty());
    let reason = res.as_ref().err().map(|e| e.msg.as_str()).unwrap_or("");
    let status = if share.is_some() {
        "PROCESSING"
    } else if res.as_ref().is_err_and(|e| e.status.is_client_error()) {
        "FAILED"
    } else {
        "UNKNOWN"
    };
    sqlx::query("UPDATE business_posts SET share_id=$2,status=$3,reason=$4 WHERE id=$1")
        .bind(p.id)
        .bind(share)
        .bind(status)
        .bind(reason)
        .execute(&s.pool)
        .await?;
    Ok(json!({"status":status,"reason":reason}))
}
pub async fn history(State(s): State<AppState>, u: AuthUser, Path(id): Path<Uuid>) -> Output {
    let rows:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',p.id,'kind',kind,'caption',caption,'draft',draft,'status',status,'reason',reason,'created_at',created_at,
        'trackable',share_id IS NOT NULL) FROM business_posts p JOIN business_accounts a ON a.id=p.account_id
        WHERE a.tenant_id=$1 AND a.id=$2 AND a.removed_at IS NULL ORDER BY created_at DESC LIMIT 100").bind(u.tenant_id).bind(id).fetch_all(&s.pool).await?;
    Ok(ok(rows))
}
pub async fn status(
    State(s): State<AppState>,
    u: AuthUser,
    Path((id, post)): Path<(Uuid, Uuid)>,
) -> Output {
    Ok(ok(refresh_status(&s, u.tenant_id, id, post).await?))
}

async fn refresh_status(s: &AppState, tenant: Uuid, id: Uuid, post: Uuid) -> ApiResult<Value> {
    let a = account(s, tenant, id).await?;
    let share:String=sqlx::query_scalar("SELECT share_id FROM business_posts WHERE account_id=$1 AND id=$2 AND share_id IS NOT NULL").bind(id).bind(post)
        .fetch_optional(&s.pool).await?.ok_or_else(||ApiError::not_found("没有可查询的发布编号"))?;
    let data = call(
        &a.client,
        "business/publish/status",
        Some(&a.token),
        &[("business_id", a.open), ("publish_id", share)],
        None,
    )
    .await?;
    let status = data["status"]
        .as_str()
        .ok_or_else(|| ApiError::bad("平台未返回发布状态"))?;
    sqlx::query("UPDATE business_posts SET status=$3,reason=$4,post_ids=$5 WHERE account_id=$1 AND id=$2 AND status NOT IN ('PUBLISH_COMPLETE','FAILED','SEND_TO_USER_INBOX')")
        .bind(id).bind(post).bind(status).bind(data["reason"].as_str().unwrap_or("")).bind(data["post_ids"].as_array().cloned().map(Value::Array).unwrap_or_else(||json!([])))
        .execute(&s.pool).await?;
    Ok(data)
}

pub async fn poll_pending(s: &AppState) -> ApiResult<()> {
    sqlx::query("UPDATE business_posts SET status='UNKNOWN' WHERE status='SUBMITTING' AND created_at<now()-interval '10 minutes'").execute(&s.pool).await?;
    let due:Vec<(Uuid,Uuid,Uuid)>=sqlx::query_as("WITH due AS (
        SELECT p.id,a.tenant_id FROM business_posts p JOIN business_accounts a ON a.id=p.account_id JOIN business_app b USING(app_id)
        WHERE a.removed_at IS NULL AND b.enabled AND (cardinality(b.allowed_tenants)=0 OR a.tenant_id=ANY(b.allowed_tenants)) AND a.refresh_until>now() AND p.share_id IS NOT NULL AND p.status NOT IN ('PUBLISH_COMPLETE','FAILED','SEND_TO_USER_INBOX')
        AND p.created_at>now()-interval '7 days' AND p.next_status_at<=now() ORDER BY p.next_status_at LIMIT 8 FOR UPDATE OF p SKIP LOCKED)
        UPDATE business_posts p SET next_status_at=now()+interval '3 minutes' FROM due WHERE p.id=due.id RETURNING due.tenant_id,p.account_id,p.id")
        .fetch_all(&s.pool).await?;
    for (tenant, id, post) in due {
        if refresh_status(s, tenant, id, post).await.is_err() {
            tracing::warn!(%post,"TikTok publishing status will be retried");
        }
    }
    Ok(())
}
pub async fn original(State(s): State<AppState>, u: AuthUser, Path(item): Path<String>) -> Output {
    let url:Option<String>=sqlx::query_scalar("SELECT video_url FROM business_posts p JOIN business_accounts a ON a.id=p.account_id
        WHERE a.tenant_id=$1 AND p.status='PUBLISH_COMPLETE' AND p.kind='video' AND p.video_url IS NOT NULL AND p.post_ids ? $2 LIMIT 1")
        .bind(u.tenant_id).bind(identifier(Some(&item))?).fetch_optional(&s.pool).await?;
    let url = match url {
        Some(url) => match super::materials::linked_video(&s, u.tenant_id, &url, 0).await? {
            Some(object) => Some(super::materials::object_link(&s,u.tenant_id,object).await?.0),
            None => Some(url)
        },
        None => None
    };
    Ok(ok(json!({"url":url})))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn omitted_comment_preference_defaults_to_allow() {
        let p:Publish=serde_json::from_value(json!({"id":Uuid::new_v4(),"kind":"photo","urls":["https://example.org/p.jpg"],
            "caption":"","draft":false,"brand":false,"branded":false,"ai":false})).unwrap();
        assert!(p.allow_comment);
    }

    #[test]
    fn public_video_requires_public_visibility_and_respects_comments() {
        let a = Account {
            client: reqwest::Client::new(),
            open: "one".into(),
            token: String::new(),
            scopes: vec![],
        };
        let mut p = Publish {
            id: Uuid::new_v4(),
            kind: "video".into(),
            urls: vec!["https://example.org/original.mp4".into()],
            caption: "test".into(),
            title: String::new(),
            draft: false,
            privacy_level: None,
            brand: false,
            branded: false,
            ai: true,
            allow_comment: true,
        };
        assert!(post_body(&a, &p, &json!({"privacy_level_options":["SELF_ONLY"]})).is_err());
        let body = post_body(
            &a,
            &p,
            &json!({"privacy_level_options":["PUBLIC_TO_EVERYONE"],"comment_disabled":true}),
        )
        .unwrap();
        assert_eq!(body["post_info"]["disable_comment"], true);
        let open = json!({"privacy_level_options":["PUBLIC_TO_EVERYONE"],"comment_disabled":false});
        assert_eq!(post_body(&a,&p,&open).unwrap()["post_info"]["disable_comment"],false);
        p.allow_comment=false;
        assert_eq!(post_body(&a,&p,&open).unwrap()["post_info"]["disable_comment"],true);
        p.draft = true;
        p.urls[0] = "https://www.tiktok.com/@sample/video/123".into();
        assert!(post_body(&a, &p, &Value::Null).is_err());
        p.urls[0] = "https://example.org/original.mp4".into();
        assert_eq!(
            post_body(&a, &p, &Value::Null).unwrap()["post_info"]["upload_to_draft"],
            true
        );
    }
}
