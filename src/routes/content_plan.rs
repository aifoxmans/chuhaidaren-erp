use super::{business_content, materials, studio};
use crate::{
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    AppState,
};
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Intent {
    Queue,
    Publish,
}

#[derive(Serialize, Deserialize)]
pub struct Plan {
    request_id: Uuid,
    source: String,
    material_id: Uuid,
    intent: Intent,
    flow: studio::StudioFlow,
    caption: String,
    creator_id: Option<Uuid>,
    business_account_id: Option<Uuid>,
    #[serde(default)]
    product_id: String,
    #[serde(default)]
    anchor: String,
    #[serde(default)]
    precheck: bool,
    #[serde(default)]
    options: Value,
}

pub(super) async fn check_business_account(
    s: &AppState,
    tenant: Uuid,
    account: Option<Uuid>,
) -> ApiResult<()> {
    if let Some(id) = account {
        let found:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM business_accounts a JOIN business_app b USING(app_id)
            WHERE a.id=$1 AND a.tenant_id=$2 AND a.removed_at IS NULL AND a.refresh_until>now() AND b.enabled
            AND (cardinality(b.allowed_tenants)=0 OR $2=ANY(b.allowed_tenants)))")
            .bind(id).bind(tenant).fetch_one(&s.pool).await?;
        if !found {
            return Err(ApiError::bad("所选 TikTok 运营账号不可用"));
        }
    }
    Ok(())
}

pub async fn create(
    State(s): State<AppState>,
    user: AuthUser,
    Json(p): Json<Plan>,
) -> ApiResult<Json<Value>> {
    let tenant = user.tenant_id;
    let direct = matches!(p.intent, Intent::Publish);
    let shop = p.flow == studio::StudioFlow::Shoppable;
    let signature = hex::encode(Sha256::digest(json!(&p).to_string().as_bytes()));
    let (material, object) =
        materials::library_material(&s, tenant, &p.source, p.material_id).await?;
    let kind = material["kind"]
        .as_str()
        .ok_or_else(|| ApiError::bad("素材类型无效"))?;
    if p.caption.trim().is_empty()
        || p.caption.encode_utf16().count() > if kind == "photo" { 4000 } else { 2200 }
    {
        return Err(ApiError::bad("请填写符合长度限制的作品文案"));
    }
    if shop {
        if kind != "video"
            || p.product_id.trim().is_empty()
            || p.anchor.trim().is_empty()
            || p.anchor.chars().count() > 30
            || p.business_account_id.is_some()
        {
            return Err(ApiError::bad("带货视频需关联商品并填写 1–30 字的商品锚点"));
        }
        if let Some(id) = p.creator_id {
            let owns: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM creators WHERE id=$1 AND tenant_id=$2)",
            )
            .bind(id)
            .bind(tenant)
            .fetch_one(&s.pool)
            .await?;
            if !owns {
                return Err(ApiError::bad("达人账号无效"));
            }
        }
        if direct && (p.precheck || p.creator_id.is_none()) {
            return Err(ApiError::bad(
                "直接发布需选择达人。勾选预检后请先预发到运营任务",
            ));
        }
    } else {
        if p.creator_id.is_some() || p.precheck || !p.product_id.is_empty() || !p.anchor.is_empty()
        {
            return Err(ApiError::bad("流量作品不能关联商品、达人或带货预检"));
        }
        check_business_account(&s, tenant, p.business_account_id).await?;
        if direct && p.business_account_id.is_none() {
            return Err(ApiError::bad("直接发布需选择 TikTok 运营账号"));
        }
    }
    let refs=super::potential::source_refs(&s,tenant,&p.source,p.material_id).await?;
    let payload = json!({"studio":true,"trend_refs":refs,"mode":"library","flow":p.flow,"signature":signature,"material_source":p.source,"material_id":p.material_id,"source_url":material["source_url"],
        "direct":direct,"precheck":p.precheck,"business_account_id":p.business_account_id,"options":p.options,
        "ai_generated":material["ai_generated"],"photo_object":if kind=="photo" {object} else {None},
        "image_urls":if kind=="photo" {material["urls"].clone()} else {Value::Null}});
    let mut tx = s.pool.begin().await?;
    super::assets::lock_work(&mut tx,tenant,&p.source,p.material_id).await?;
    let inserted=sqlx::query("INSERT INTO content_posts (id,tenant_id,creator_id,kind,caption,product_id_external,anchor_title,status,payload,precheck_status)
        VALUES($1,$2,$3,$4,$5,$6,$7,'pending_publish',$8,$9) ON CONFLICT(id) DO NOTHING")
        .bind(p.request_id).bind(tenant).bind(p.creator_id).bind(kind).bind(p.caption.trim()).bind(p.product_id.trim()).bind(p.anchor.trim())
        .bind(&payload).bind(p.precheck.then_some("pending")).execute(&mut *tx).await?.rows_affected();
    if inserted == 0 {
        let prior:Option<(String,Option<String>)>=sqlx::query_as("SELECT status,error FROM content_posts WHERE id=$1 AND tenant_id=$2 AND payload->>'signature'=$3")
            .bind(p.request_id).bind(tenant).bind(&signature).fetch_optional(&mut *tx).await?;
        let (status, warning) =
            prior.ok_or_else(|| ApiError::bad("提交编号对应的作品资料已变更"))?;
        return Ok(ok(
            json!({"id":p.request_id,"status":status,"warning":warning}),
        ));
    }
    if kind == "video" {
        let object = object.ok_or_else(|| ApiError::bad("素材缺少可用的视频原片"))?;
        sqlx::query("INSERT INTO content_video_media(post_id,mime,object_id) SELECT $1,mime,id FROM media_objects WHERE id=$2 AND tenant_id=$3").bind(p.request_id).bind(object).bind(tenant).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    let action = if direct {
        Some("publish")
    } else if p.precheck && p.creator_id.is_some() {
        Some("precheck")
    } else {
        None
    };
    let mut warning = None;
    if let Some(action) = action {
        if let Err(e) = operate(
            &s,
            tenant,
            p.request_id,
            action,
            p.creator_id,
            p.business_account_id,
        )
        .await
        {
            warning = Some(e.msg);
        }
    }
    let status: String =
        sqlx::query_scalar("SELECT status FROM content_posts WHERE id=$1 AND tenant_id=$2")
            .bind(p.request_id)
            .bind(tenant)
            .fetch_one(&s.pool)
            .await?;
    Ok(ok(
        json!({"id":p.request_id,"status":status,"warning":warning}),
    ))
}

pub(super) async fn operate(
    s: &AppState,
    tenant: Uuid,
    id: Uuid,
    action: &str,
    creator: Option<Uuid>,
    business: Option<Uuid>,
) -> ApiResult<()> {
    let row:Option<(String,String,String,Value)>=sqlx::query_as("SELECT kind,caption,status,payload FROM content_posts WHERE id=$1 AND tenant_id=$2 AND task_deleted_at IS NULL AND payload->>'studio'='true'")
        .bind(id).bind(tenant).fetch_optional(&s.pool).await?;
    let (kind, caption, status, data) = row.ok_or_else(|| ApiError::not_found("找不到运营任务"))?;
    if data["flow"] != "traffic" {
        return studio::process(s, tenant, id, action, creator).await;
    }
    if action != "publish" || status != "pending_publish" {
        return Err(ApiError::bad("该流量任务当前不能执行此操作"));
    }
    let account = business
        .or_else(|| data["business_account_id"].as_str()?.parse().ok())
        .ok_or_else(|| ApiError::bad("请选择 TikTok 运营账号"))?;
    let (material, _) = materials::library_material(s, tenant, "post", id).await?;
    let opts = &data["options"];
    let publish=serde_json::from_value::<business_content::Publish>(json!({"id":id,"kind":kind,"caption":caption,
        "urls":material["urls"],"draft":false,"title":opts["title"].as_str().unwrap_or(""),"privacy_level":opts["privacy_level"].as_str().unwrap_or("PUBLIC_TO_EVERYONE"),
        "brand":opts["brand"]==true,"branded":opts["branded"]==true,"ai":opts["ai"]==true || data["mode"]=="ai" || data["ai_generated"]==true,
        "allow_comment":opts["allow_comment"].as_bool().or(data["allow_comment"].as_bool()).unwrap_or(true)}))
        .map_err(|_|ApiError::bad("流量发布资料无效"))?;
    let result = business_content::send(s, tenant, account, &publish, Some(id)).await?;
    if result["status"] == "FAILED" || result["status"] == "UNKNOWN" {
        return Err(ApiError::bad(
            result["reason"]
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or("平台提交结果待核实，请查看发布记录"),
        ));
    }
    Ok(())
}
