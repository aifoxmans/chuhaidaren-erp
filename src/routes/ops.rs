use crate::{
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    routes::analytics::{load_shop_ctx, shop_log, ShopCtx},
    tiktok,
    AppState,
};
use axum::{extract::{Path, State}, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

async fn call(
    state: &AppState,
    tenant_id: Uuid,
    ctx: &ShopCtx,
    shop_id: Uuid,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> ApiResult<Json<Value>> {
    let log = shop_log(state, tenant_id, shop_id, ctx.app_id);
    let query = vec![("shop_cipher".to_string(), ctx.cipher.clone())];
    let v = tiktok::api_call(&state.http, &ctx.app, &ctx.token, method, path, &query, body, Some(&log))
        .await
        .map_err(|e| ApiError::bad(e.to_string()))?;
    Ok(ok(v))
}

async fn product_ctx(
    state: &AppState,
    tenant_id: Uuid,
    product_id: Uuid,
) -> ApiResult<(ShopCtx, Uuid, String)> {
    let row: Option<(Uuid, String)> = sqlx::query_as(
        "SELECT shop_id, tiktok_product_id FROM products WHERE id = $1 AND tenant_id = $2",
    )
    .bind(product_id)
    .bind(tenant_id)
    .fetch_optional(&state.pool)
    .await?;
    let (shop_id, ext) = row.ok_or_else(|| ApiError::not_found("product not found"))?;
    if ext.is_empty() {
        return Err(ApiError::bad("product has no tiktok id (not a site product)"));
    }
    let ctx = load_shop_ctx(state, tenant_id, shop_id).await?;
    Ok((ctx, shop_id, ext))
}

async fn set_local_product_status(state: &AppState, product_id: Uuid, status: &str) {
    let _ = sqlx::query(
        "UPDATE products SET raw_payload = jsonb_set(COALESCE(raw_payload, '{}'::jsonb), '{status}', to_jsonb($1::text)), updated_at = now() WHERE id = $2",
    )
    .bind(status)
    .bind(product_id)
    .execute(&state.pool)
    .await;
}

/// Delete a site product on TikTok (batch-action endpoint, single id here).
pub async fn delete_product(
    State(state): State<AppState>,
    user: AuthUser,
    Path(product_id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let (ctx, shop_id, ext) = product_ctx(&state, user.tenant_id, product_id).await?;
    let r = call(&state, user.tenant_id, &ctx, shop_id, "DELETE", "/product/202309/products", Some(json!({"product_ids": [ext]}))).await?;
    set_local_product_status(&state, product_id, "DELETED").await;
    Ok(r)
}

/// Recover a deleted site product.
pub async fn recover_product(
    State(state): State<AppState>,
    user: AuthUser,
    Path(product_id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let (ctx, shop_id, ext) = product_ctx(&state, user.tenant_id, product_id).await?;
    let r = call(&state, user.tenant_id, &ctx, shop_id, "POST", "/product/202309/products/recover", Some(json!({"product_ids": [ext]}))).await?;
    set_local_product_status(&state, product_id, "ACTIVATE").await;
    Ok(r)
}

// ---------- promotion write ----------

#[derive(Deserialize)]
pub struct PromoPath {
    pub shop_id: Uuid,
    pub activity_id: String,
}

pub async fn deactivate_activity(
    State(state): State<AppState>,
    user: AuthUser,
    Path(p): Path<PromoPath>,
) -> ApiResult<Json<Value>> {
    let ctx = load_shop_ctx(&state, user.tenant_id, p.shop_id).await?;
    let path = format!("/promotion/202309/activities/{}/deactivate", p.activity_id);
    call(&state, user.tenant_id, &ctx, p.shop_id, "POST", &path, Some(json!({}))).await
}

#[derive(Deserialize)]
pub struct RemoveProductsReq {
    pub product_ids: Vec<String>,
}

pub async fn remove_activity_products(
    State(state): State<AppState>,
    user: AuthUser,
    Path(p): Path<PromoPath>,
    Json(req): Json<RemoveProductsReq>,
) -> ApiResult<Json<Value>> {
    if req.product_ids.is_empty() {
        return Err(ApiError::bad("product_ids is required"));
    }
    let ctx = load_shop_ctx(&state, user.tenant_id, p.shop_id).await?;
    let path = format!("/promotion/202309/activities/{}/products", p.activity_id);
    call(&state, user.tenant_id, &ctx, p.shop_id, "DELETE", &path, Some(json!({"product_ids": req.product_ids}))).await
}

// ---------- fulfillment write ----------

async fn order_shop(state: &AppState, tenant_id: Uuid, order_id: Uuid) -> ApiResult<Uuid> {
    let shop_id: Option<Uuid> = sqlx::query_scalar("SELECT shop_id FROM orders WHERE id = $1 AND tenant_id = $2")
        .bind(order_id)
        .bind(tenant_id)
        .fetch_optional(&state.pool)
        .await?;
    shop_id.ok_or_else(|| ApiError::not_found("order not found"))
}

#[derive(Deserialize)]
pub struct CombineReq {
    pub package_ids: Vec<String>,
}

pub async fn combine_packages(
    State(state): State<AppState>,
    user: AuthUser,
    Path(order_id): Path<Uuid>,
    Json(req): Json<CombineReq>,
) -> ApiResult<Json<Value>> {
    if req.package_ids.len() < 2 {
        return Err(ApiError::bad("at least two package_ids are required to combine"));
    }
    let shop_id = order_shop(&state, user.tenant_id, order_id).await?;
    let ctx = load_shop_ctx(&state, user.tenant_id, shop_id).await?;
    call(&state, user.tenant_id, &ctx, shop_id, "POST", "/fulfillment/202309/packages/combine", Some(json!({"package_ids": req.package_ids}))).await
}

#[derive(Deserialize)]
pub struct UncombineReq {
    pub package_id: String,
}

pub async fn uncombine_package(
    State(state): State<AppState>,
    user: AuthUser,
    Path(order_id): Path<Uuid>,
    Json(req): Json<UncombineReq>,
) -> ApiResult<Json<Value>> {
    let shop_id = order_shop(&state, user.tenant_id, order_id).await?;
    let ctx = load_shop_ctx(&state, user.tenant_id, shop_id).await?;
    let path = format!("/fulfillment/202309/packages/{}/uncombine", req.package_id);
    call(&state, user.tenant_id, &ctx, shop_id, "POST", &path, Some(json!({}))).await
}

/// Update package delivery status. The body is forwarded verbatim (the
/// platform model carries package_id + delivery_status per package), so the
/// caller sends exactly the platform shape.
pub async fn update_delivery_status(
    State(state): State<AppState>,
    user: AuthUser,
    Path(order_id): Path<Uuid>,
    Json(body): Json<Value>,
) -> ApiResult<Json<Value>> {
    let shop_id = order_shop(&state, user.tenant_id, order_id).await?;
    let ctx = load_shop_ctx(&state, user.tenant_id, shop_id).await?;
    call(&state, user.tenant_id, &ctx, shop_id, "POST", "/fulfillment/202309/packages/deliver", Some(body)).await
}
