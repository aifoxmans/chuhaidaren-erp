use crate::{
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    AppState,
};
use axum::{
    extract::{Path, State},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::FromRow;
use uuid::Uuid;

// ---------- 作品资产：已发布作品 + AI 产出 ----------

#[derive(FromRow)]
struct WorkRow {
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
pub async fn works(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    let rows: Vec<WorkRow> = sqlx::query_as(
        "SELECT 'post' AS source, id, kind, caption AS title,
                tiktok_video_id AS url, cover_url, status, created_at
         FROM content_posts WHERE tenant_id = $1
         UNION ALL
         SELECT 'ai_task' AS source, id, kind,
                COALESCE(input_ref, kind) AS title,
                result_url AS url, NULL::text AS cover_url, status, created_at
         FROM ai_tasks WHERE tenant_id = $1 AND result_url IS NOT NULL
         ORDER BY created_at DESC LIMIT 200",
    )
    .bind(user.tenant_id)
    .fetch_all(&state.pool)
    .await?;
    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "source": r.source, "id": r.id, "kind": r.kind,
                "title": r.title, "url": r.url, "cover_url": r.cover_url, "status": r.status,
                "created_at": r.created_at,
            })
        })
        .collect();
    Ok(ok(json!({ "items": items })))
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
