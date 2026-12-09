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
use sqlx::FromRow;
use uuid::Uuid;

// ---------- 作品资产：已发布作品 + AI 产出 ----------

#[derive(FromRow)]
struct WorkRow {
    publishable: bool,
    used: bool,
    source: String,
    id: Uuid,
    kind: String,
    title: String,
    url: Option<String>,
    cover_url: Option<String>,
    status: String,
    created_at: chrono::DateTime<chrono::Utc>,
}

/// GET /api/assets/works — 创作作品资产库：内容发布记录 + AI 生成结果。
#[derive(Deserialize)]
pub struct WorkPage { #[serde(default)] offset: u32, usage: Option<String>, q: Option<String>, kind: Option<String> }

pub async fn works(State(state): State<AppState>, user: AuthUser, Query(page): Query<WorkPage>) -> ApiResult<Json<Value>> {
    let rows: Vec<WorkRow> = sqlx::query_as(
        "WITH works AS (SELECT 'post' AS source,p.id,p.kind,p.caption AS title,COALESCE(NULLIF(p.tiktok_video_id,''),NULLIF(p.payload->>'source_url','')) AS url,p.cover_url,p.status,p.created_at,
                (m.post_id IS NOT NULL OR (p.kind='photo' AND COALESCE(jsonb_typeof(p.payload->'image_urls')='array',false)
                 AND p.payload->'image_urls'->>0 IS NOT NULL)) AS publishable,m.object_id, (p.status <> 'draft') AS issued
           FROM content_posts p LEFT JOIN content_video_media m ON m.post_id=p.id WHERE p.tenant_id=$1 AND p.work_deleted_at IS NULL AND COALESCE(p.payload->>'mode','')<>'library'
         UNION ALL
         SELECT 'ai_task',t.id,t.kind,COALESCE(NULLIF(t.studio_input->>'prompt',''),p.title,t.input_ref,t.kind),
                CASE WHEN t.studio_input IS NULL THEN t.result_url END,p.main_image_url,t.status,t.created_at,
                (t.studio_input IS NOT NULL AND t.kind='video' AND t.status IN ('completed','succeeded')
                 AND (t.gateway_task_id IS NOT NULL OR t.media_object_id IS NOT NULL)),t.media_object_id,false
           FROM ai_tasks t LEFT JOIN products p ON p.id::text=t.input_ref AND p.tenant_id=t.tenant_id
           WHERE t.tenant_id=$1 AND t.work_deleted_at IS NULL AND (t.result_url IS NOT NULL OR (t.studio_input IS NOT NULL AND t.kind='video'
             AND t.status IN ('completed','succeeded') AND (t.gateway_task_id IS NOT NULL OR t.media_object_id IS NOT NULL)))
             AND NOT EXISTS(SELECT 1 FROM content_posts cp JOIN content_video_media cm ON cm.post_id=cp.id
                 WHERE cp.tenant_id=t.tenant_id AND cp.payload->>'ai_task_id'=t.id::text)
         UNION ALL
         SELECT 'upload',u.object_id,CASE WHEN o.mime LIKE 'image/%' THEN 'photo' ELSE 'video' END,
                u.title,NULL,NULL,'completed',u.created_at,true,u.object_id,false FROM library_uploads u JOIN media_objects o ON o.id=u.object_id
           WHERE o.tenant_id=$1 AND o.committed AND u.work_deleted_at IS NULL
         ), availability AS (SELECT w.*, (w.issued OR EXISTS(SELECT 1 FROM content_posts cp WHERE cp.tenant_id=$1 AND
            ((cp.payload->>'material_source'=w.source AND cp.payload->>'material_id'=w.id::text)
              OR (w.source='ai_task' AND cp.payload->>'ai_task_id'=w.id::text)
              OR (w.object_id IS NOT NULL AND cp.payload->>'source_url' LIKE '%/api/assets/files/'||w.object_id::text||'.%')))
            OR (w.object_id IS NOT NULL AND (EXISTS(SELECT 1 FROM content_video_media cm JOIN content_posts cp ON cp.id=cm.post_id WHERE cp.tenant_id=$1 AND cp.status<>'draft' AND cm.object_id=w.object_id)
               OR EXISTS(SELECT 1 FROM business_posts bp JOIN business_accounts ba ON ba.id=bp.account_id WHERE ba.tenant_id=$1 AND bp.video_url LIKE '%/api/assets/files/'||w.object_id::text||'.%')))) AS used FROM works w)
         SELECT * FROM availability WHERE ($3::text IS NULL OR (publishable AND ($3='all' OR ($3='unused' AND NOT used AND status IN ('completed','succeeded','success')) OR ($3='used' AND used))))
           AND ($4::text IS NULL OR title ILIKE '%'||$4||'%') AND ($5::text IS NULL OR kind=$5)
         ORDER BY created_at DESC,source,id LIMIT 201 OFFSET $2",
    )
    .bind(user.tenant_id)
    .bind(i64::from(page.offset)).bind(page.usage.as_deref()).bind(page.q.as_deref()).bind(page.kind.as_deref())
    .fetch_all(&state.pool)
    .await?;
    let more = rows.len() > 200;
    let items: Vec<Value> = rows
        .into_iter().take(200)
        .map(|r| {
            json!({
                "publishable": r.publishable, "used":r.used, "source": r.source, "id": r.id, "kind": r.kind,
                "title": r.title, "url": r.url, "cover_url": r.cover_url, "status": r.status,
                "created_at": r.created_at,
            })
        })
        .collect();
    Ok(ok(json!({ "items": items, "more": more })))
}

// ---------- 品牌资料 ----------

#[derive(FromRow)]
struct BrandRow {
    id: Uuid,
    shop_id: Option<Uuid>,
    name: String,
    logo_url: String,
    primary_color: String,
    visual_keywords: String,
    positioning: String,
    tone: String,
    audience: String,
    banned_words: String,
    notes: String,
    updated_at: chrono::DateTime<chrono::Utc>,
}

fn brand_json(r: BrandRow) -> Value {
    json!({
        "id": r.id, "shop_id": r.shop_id, "name": r.name,
        "logo_url": r.logo_url, "primary_color": r.primary_color,
        "visual_keywords": r.visual_keywords, "positioning": r.positioning,
        "tone": r.tone, "audience": r.audience,
        "banned_words": r.banned_words, "notes": r.notes,
        "updated_at": r.updated_at,
    })
}

pub async fn brand_list(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    let rows: Vec<BrandRow> = sqlx::query_as(
        "SELECT id, shop_id, name, logo_url, primary_color, visual_keywords,
                positioning, tone, audience, banned_words, notes, updated_at
         FROM brand_profiles WHERE tenant_id = $1 ORDER BY created_at DESC",
    )
    .bind(user.tenant_id)
    .fetch_all(&state.pool)
    .await?;
    Ok(ok(json!({ "items": rows.into_iter().map(brand_json).collect::<Vec<_>>() })))
}

#[derive(Deserialize)]
pub struct BrandBody {
    pub shop_id: Option<Uuid>,
    pub name: String,
    pub logo_url: Option<String>,
    pub primary_color: Option<String>,
    pub visual_keywords: Option<String>,
    pub positioning: Option<String>,
    pub tone: Option<String>,
    pub audience: Option<String>,
    pub banned_words: Option<String>,
    pub notes: Option<String>,
}

async fn validate_brand_shop(state: &AppState, tenant_id: Uuid, shop_id: Option<Uuid>) -> ApiResult<()> {
    if let Some(id) = shop_id {
        let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM shops WHERE id = $1 AND tenant_id = $2)")
            .bind(id).bind(tenant_id).fetch_one(&state.pool).await?;
        if !exists { return Err(ApiError::not_found("shop not found")); }
    }
    Ok(())
}

pub async fn brand_create(
    State(state): State<AppState>,
    user: AuthUser,
    Json(b): Json<BrandBody>,
) -> ApiResult<Json<Value>> {
    if b.name.trim().is_empty() {
        return Err(ApiError::bad("name is required"));
    }
    validate_brand_shop(&state, user.tenant_id, b.shop_id).await?;
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO brand_profiles (tenant_id, shop_id, name, logo_url, primary_color,
                                     visual_keywords, positioning, tone, audience, banned_words, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id",
    )
    .bind(user.tenant_id)
    .bind(b.shop_id)
    .bind(b.name.trim())
    .bind(b.logo_url.as_deref().unwrap_or(""))
    .bind(b.primary_color.as_deref().unwrap_or(""))
    .bind(b.visual_keywords.as_deref().unwrap_or(""))
    .bind(b.positioning.as_deref().unwrap_or(""))
    .bind(b.tone.as_deref().unwrap_or(""))
    .bind(b.audience.as_deref().unwrap_or(""))
    .bind(b.banned_words.as_deref().unwrap_or(""))
    .bind(b.notes.as_deref().unwrap_or(""))
    .fetch_one(&state.pool)
    .await?;
    Ok(ok(json!({ "id": id })))
}

pub async fn brand_update(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(b): Json<BrandBody>,
) -> ApiResult<Json<Value>> {
    if b.name.trim().is_empty() {
        return Err(ApiError::bad("name is required"));
    }
    validate_brand_shop(&state, user.tenant_id, b.shop_id).await?;
    let n = sqlx::query(
        "UPDATE brand_profiles SET shop_id = $3, name = $4, logo_url = $5,
                primary_color = $6, visual_keywords = $7, positioning = $8,
                tone = $9, audience = $10, banned_words = $11, notes = $12,
                updated_at = now()
         WHERE id = $1 AND tenant_id = $2",
    )
    .bind(id)
    .bind(user.tenant_id)
    .bind(b.shop_id)
    .bind(b.name.trim())
    .bind(b.logo_url.as_deref().unwrap_or(""))
    .bind(b.primary_color.as_deref().unwrap_or(""))
    .bind(b.visual_keywords.as_deref().unwrap_or(""))
    .bind(b.positioning.as_deref().unwrap_or(""))
    .bind(b.tone.as_deref().unwrap_or(""))
    .bind(b.audience.as_deref().unwrap_or(""))
    .bind(b.banned_words.as_deref().unwrap_or(""))
    .bind(b.notes.as_deref().unwrap_or(""))
    .execute(&state.pool)
    .await?
    .rows_affected();
    if n == 0 {
        return Err(ApiError::not_found("brand profile not found"));
    }
    Ok(ok(json!({ "updated": n })))
}

pub async fn brand_delete(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let n = sqlx::query("DELETE FROM brand_profiles WHERE id = $1 AND tenant_id = $2")
        .bind(id)
        .bind(user.tenant_id)
        .execute(&state.pool)
        .await?
        .rows_affected();
    Ok(ok(json!({ "removed": n })))
}

// ---------- 商品知识档案 ----------

#[derive(FromRow)]
struct KnowledgeRow {
    product_id: Uuid,
    selling_points: String,
    scenarios: String,
    audience: String,
    faq: String,
    materials: String,
    updated_at: chrono::DateTime<chrono::Utc>,
}

pub async fn knowledge_get(
    State(state): State<AppState>,
    user: AuthUser,
    Path(product_id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM products WHERE id = $1 AND tenant_id = $2)")
        .bind(product_id).bind(user.tenant_id).fetch_one(&state.pool).await?;
    if !exists { return Err(ApiError::not_found("product not found")); }
    let row: Option<KnowledgeRow> = sqlx::query_as(
        "SELECT product_id, selling_points, scenarios, audience, faq, materials, updated_at
         FROM product_knowledge WHERE tenant_id = $1 AND product_id = $2",
    )
    .bind(user.tenant_id)
    .bind(product_id)
    .fetch_optional(&state.pool)
    .await?;
    match row {
        Some(r) => Ok(ok(json!({
            "product_id": r.product_id, "selling_points": r.selling_points,
            "scenarios": r.scenarios, "audience": r.audience, "faq": r.faq,
            "materials": r.materials, "updated_at": r.updated_at,
        }))),
        None => Ok(ok(json!({
            "product_id": product_id, "selling_points": "", "scenarios": "",
            "audience": "", "faq": "", "materials": "", "updated_at": null,
        }))),
    }
}

#[derive(Deserialize)]
pub struct KnowledgeBody {
    pub selling_points: Option<String>,
    pub scenarios: Option<String>,
    pub audience: Option<String>,
    pub faq: Option<String>,
    pub materials: Option<String>,
}

pub async fn knowledge_put(
    State(state): State<AppState>,
    user: AuthUser,
    Path(product_id): Path<Uuid>,
    Json(b): Json<KnowledgeBody>,
) -> ApiResult<Json<Value>> {
    // The product must belong to this tenant.
    let exists: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM products WHERE id = $1 AND tenant_id = $2",
    )
    .bind(product_id)
    .bind(user.tenant_id)
    .fetch_optional(&state.pool)
    .await?;
    if exists.is_none() {
        return Err(ApiError::not_found("product not found"));
    }
    sqlx::query(
        "INSERT INTO product_knowledge (tenant_id, product_id, selling_points, scenarios, audience, faq, materials)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (tenant_id, product_id)
         DO UPDATE SET selling_points = EXCLUDED.selling_points,
                       scenarios = EXCLUDED.scenarios,
                       audience = EXCLUDED.audience,
                       faq = EXCLUDED.faq,
                       materials = EXCLUDED.materials,
                       updated_at = now()",
    )
    .bind(user.tenant_id)
    .bind(product_id)
    .bind(b.selling_points.as_deref().unwrap_or(""))
    .bind(b.scenarios.as_deref().unwrap_or(""))
    .bind(b.audience.as_deref().unwrap_or(""))
    .bind(b.faq.as_deref().unwrap_or(""))
    .bind(b.materials.as_deref().unwrap_or(""))
    .execute(&state.pool)
    .await?;
    Ok(ok(json!({ "saved": true })))
}

/// Lock the source until the publishing task owns its own reference to the media.
pub(super) async fn lock_work(db: &mut sqlx::PgConnection, tenant: Uuid, source: &str, id: Uuid) -> ApiResult<()> {
    let sql = match source {
        "post" => "SELECT 1 FROM content_posts WHERE id=$1 AND tenant_id=$2 AND work_deleted_at IS NULL AND (COALESCE(payload->>'mode','')<>'library' OR task_deleted_at IS NULL) FOR SHARE",
        "ai_task" => "SELECT 1 FROM ai_tasks WHERE id=$1 AND tenant_id=$2 AND work_deleted_at IS NULL FOR SHARE",
        "upload" => "SELECT 1 FROM library_uploads u JOIN media_objects o ON o.id=u.object_id WHERE o.id=$1 AND o.tenant_id=$2 AND u.work_deleted_at IS NULL FOR SHARE OF u",
        _ => return Err(ApiError::bad("未知素材来源")),
    };
    sqlx::query(sql).bind(id).bind(tenant).fetch_optional(db).await?
        .ok_or_else(||ApiError::not_found("该素材已删除或不存在"))?;
    Ok(())
}

pub async fn delete_work(State(s): State<AppState>, user: AuthUser, Path((source,id)): Path<(String,Uuid)>) -> ApiResult<Json<Value>> {
    let tenant=user.tenant_id;
    let mut tx=s.pool.begin().await?;
    let task=match source.as_str() {
        "ai_task" => Some(id),
        "post" => {
            let task:Option<String>=sqlx::query_scalar("SELECT CASE WHEN payload->>'mode'='ai' THEN payload->>'ai_task_id' END
                FROM content_posts WHERE id=$1 AND tenant_id=$2 AND COALESCE(payload->>'mode','')<>'library'")
                .bind(id).bind(tenant).fetch_optional(&mut *tx).await?.ok_or_else(||ApiError::not_found("找不到该素材"))?;
            task.and_then(|v|v.parse().ok())
        }
        "upload" => {
            let updated=sqlx::query("UPDATE library_uploads u SET work_deleted_at=COALESCE(u.work_deleted_at,now()) FROM media_objects o
                WHERE u.object_id=o.id AND o.id=$1 AND o.tenant_id=$2").bind(id).bind(tenant).execute(&mut *tx).await?;
            if updated.rows_affected()==0 { return Err(ApiError::not_found("找不到该素材")); }
            None
        }
        _ => return Err(ApiError::bad("未知素材来源")),
    };
    if let Some(task)=task {
        let updated=sqlx::query("UPDATE ai_tasks SET work_deleted_at=COALESCE(work_deleted_at,now()) WHERE id=$1 AND tenant_id=$2")
            .bind(task).bind(tenant).execute(&mut *tx).await?;
        if source=="ai_task" && updated.rows_affected()==0 { return Err(ApiError::not_found("找不到该素材")); }
        sqlx::query("UPDATE content_posts SET work_deleted_at=COALESCE(work_deleted_at,now())
            WHERE tenant_id=$2 AND payload->>'mode'='ai' AND payload->>'ai_task_id'=$1")
            .bind(task.to_string()).bind(tenant).execute(&mut *tx).await?;
    } else if source=="post" {
        sqlx::query("UPDATE content_posts SET work_deleted_at=COALESCE(work_deleted_at,now()) WHERE id=$1 AND tenant_id=$2")
            .bind(id).bind(tenant).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(ok(true))
}

pub async fn delete_knowledge(State(s): State<AppState>, user: AuthUser, Path(product): Path<Uuid>) -> ApiResult<Json<Value>> {
    sqlx::query("DELETE FROM product_knowledge WHERE tenant_id=$1 AND product_id=$2")
        .bind(user.tenant_id).bind(product).execute(&s.pool).await?;
    Ok(ok(true))
}
