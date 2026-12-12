pub(super) mod pictures;
use crate::{
    ai,
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    AppState,
};
use axum::{
    extract::{Path, State},
    Json,
};
pub use pictures::image;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashMap, time::Duration};
use uuid::Uuid;
type Output = ApiResult<Json<Value>>;

#[derive(Deserialize)]
pub struct Submit {
    request_id: Option<Uuid>,
}

#[derive(Serialize, Deserialize, Clone)]
struct Picture {
    url: String,
    role: String,
    #[serde(default)]
    attempt: u32,
    remote: Option<String>,
    stored: Option<String>,
}

fn image_url(v: &Value) -> Option<&str> {
    if let Some(s) = v.as_str() {
        return (!s.trim().is_empty()).then_some(s);
    }
    if let Some(a) = v.as_array() {
        return a.iter().find_map(image_url);
    }
    [
        "urls",
        "url_list",
        "url",
        "image_url",
        "imgUrl",
        "src",
        "thumb_urls",
    ]
    .iter()
    .find_map(|k| v.get(*k).and_then(image_url))
}

fn pictures(p: &Value) -> Vec<Picture> {
    let mut list = Vec::new();
    let mut add = |v: &Value, role: &str| {
        if let Some(url) = image_url(v) {
            if !list.iter().any(|i: &Picture| i.url == url) {
                list.push(Picture {
                    url: url.into(),
                    role: role.into(),
                    attempt: 0,
                    remote: None,
                    stored: None,
                });
            }
        }
    };
    add(&p["main_image_url"], "商品主图");
    if let Some(items) = p["images"].as_array() {
        for v in items {
            add(v, "轮播图");
        }
    }
    if let Some(items) = p["skus"].as_array() {
        for v in items {
            add(&v["image_url"], "SKU 规格图");
        }
    }
    list
}

pub async fn enqueue(
    State(s): State<AppState>,
    u: AuthUser,
    Path(id): Path<Uuid>,
    Json(b): Json<Submit>,
) -> Output {
    let mut snapshot:Value=sqlx::query_scalar("SELECT to_jsonb(p)||jsonb_build_object('skus',COALESCE((SELECT jsonb_agg(to_jsonb(k) ORDER BY k.created_at,k.id) FROM product_skus k WHERE k.product_id=p.id),'[]'::jsonb)) FROM products p WHERE p.tenant_id=$1 AND p.id=$2")
        .bind(u.tenant_id).bind(id).fetch_optional(&s.pool).await?.ok_or_else(||ApiError::not_found("商品不存在"))?;
    if !snapshot["images"]
        .as_array()
        .is_some_and(|gallery| gallery.iter().any(|v| image_url(v).is_some()))
    {
        if let Some(gallery) = ["main_images", "images"]
            .iter()
            .filter_map(|k| snapshot["raw_payload"][*k].as_array())
            .find(|a| !a.is_empty())
        {
            snapshot["images"] = json!(gallery.iter().filter_map(image_url).collect::<Vec<_>>());
        }
    }
    let images = pictures(&snapshot);
    let request = b.request_id.unwrap_or_else(Uuid::new_v4);
    let job:Option<Uuid>=sqlx::query_scalar("INSERT INTO product_copy_jobs(tenant_id,source_id,request_id,snapshot,images) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id")
        .bind(u.tenant_id).bind(id).bind(request).bind(snapshot).bind(json!(images)).fetch_optional(&s.pool).await?;
    let job=match job{Some(j)=>j,None=>sqlx::query_scalar("SELECT id FROM product_copy_jobs WHERE tenant_id=$1 AND source_id=$2 AND (request_id=$3 OR status IN ('running','queued')) ORDER BY created_at DESC LIMIT 1")
        .bind(u.tenant_id).bind(id).bind(request).fetch_optional(&s.pool).await?.ok_or_else(||ApiError::bad("请求已使用，请刷新重试"))?};
    Ok(ok(json!({"id":job})))
}

pub async fn jobs(State(s): State<AppState>, u: AuthUser) -> Output {
    let items:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',id,'title',snapshot->>'title','status',status,'reason',reason,'draft_id',draft_id,'created_at',created_at,'text_done',copy IS NOT NULL,'total',jsonb_array_length(images),'done',(SELECT count(*) FROM jsonb_array_elements(images) x WHERE x->>'stored' IS NOT NULL)) FROM product_copy_jobs WHERE tenant_id=$1 ORDER BY (status IN ('queued','running')) DESC,created_at DESC LIMIT 50").bind(u.tenant_id).fetch_all(&s.pool).await?;
    Ok(ok(json!(items)))
}

pub async fn retry(State(s): State<AppState>, u: AuthUser, Path(id): Path<Uuid>) -> Output {
    let updated=sqlx::query("UPDATE product_copy_jobs j SET status='queued',lease=NULL,reason='',next_at=now(),updated_at=now() WHERE tenant_id=$1 AND id=$2 AND status='failed' AND NOT EXISTS(SELECT 1 FROM product_copy_jobs active WHERE active.tenant_id=j.tenant_id AND active.source_id=j.source_id AND active.status IN ('queued','running'))").bind(u.tenant_id).bind(id).execute(&s.pool).await?;
    if updated.rows_affected() == 0 {
        return Err(ApiError::bad("任务状态已改变，请刷新列表"));
    }
    Ok(ok(json!({"queued":true})))
}

pub fn spawn(s: AppState) {
    tokio::spawn(async move {
        loop {
            match next(&s).await {
                Ok(true) => continue,
                Ok(false) => tokio::time::sleep(Duration::from_secs(3)).await,
                Err(_) => {
                    tracing::warn!("product AI copy queue unavailable");
                    tokio::time::sleep(Duration::from_secs(15)).await
                }
            }
        }
    });
}

#[derive(sqlx::FromRow)]
struct Job {
    id: Uuid,
    tenant_id: Uuid,
    snapshot: Value,
    copy: Option<Value>,
    images: Value,
    lease: Uuid,
}

async fn next(s: &AppState) -> ApiResult<bool> {
    let job:Option<Job>=sqlx::query_as("WITH due AS (SELECT id FROM product_copy_jobs WHERE status IN ('queued','running') AND next_at<=now() ORDER BY next_at,created_at LIMIT 1 FOR UPDATE SKIP LOCKED) UPDATE product_copy_jobs j SET lease=gen_random_uuid(),next_at=now()+interval '4 minutes',status='running',updated_at=now() FROM due WHERE due.id=j.id RETURNING j.id,j.tenant_id,j.snapshot,j.copy,j.images,j.lease").fetch_optional(&s.pool).await?;
    let Some(mut j) = job else { return Ok(false) };
    let outcome = tokio::time::timeout(Duration::from_secs(180), step(s, &mut j))
        .await
        .unwrap_or_else(|_| Err(ApiError::bad("AI 请求超时，可继续重试")));
    let (status, reason, delay) = match outcome {
        Ok(None) => return Ok(true),
        Ok(Some(delay)) => ("running", String::new(), delay),
        Err(e) => ("failed", e.msg, 0),
    };
    sqlx::query("UPDATE product_copy_jobs SET copy=$3,images=$4,status=$5,reason=$6,next_at=now()+make_interval(secs=>$7),lease=NULL,updated_at=now() WHERE id=$1 AND lease=$2")
        .bind(j.id).bind(j.lease).bind(j.copy).bind(j.images).bind(status).bind(reason.chars().take(500).collect::<String>()).bind(delay as f64).execute(&s.pool).await?;
    Ok(true)
}

async fn step(s: &AppState, j: &mut Job) -> ApiResult<Option<u32>> {
    let p = &j.snapshot;
    let mut images: Vec<Picture> =
        serde_json::from_value(j.images.clone()).map_err(|_| ApiError::bad("图片任务记录无效"))?;
    if j.copy.is_none() {
        if !images.is_empty() {
            crate::media_store::require_configured(s).await?;
        }
        let settings = ai::load_settings(s, j.tenant_id).await?;
        let html = [
            &p["desc_html"],
            &p["description"],
            &p["raw_payload"]["description"],
        ]
        .into_iter()
        .filter_map(Value::as_str)
        .find(|v| !v.is_empty())
        .unwrap_or("");
        let input = json!({"title":p["title"],"brand":p["brand"],"category":p["category_name"],"description":super::listing_copy::model_input(html)});
        let raw = ai::chat(
            s,
            &settings,
            super::listing_copy::PROMPT,
            &input.to_string(),
        )
        .await?;
        let parsed = super::optimize::parse_ai_json(&raw)
            .ok_or_else(|| ApiError::bad("AI 未返回商品文案，请重试"))?;
        let (title, desc) = super::listing_copy::revised(html, &parsed)?;
        j.copy = Some(json!({"title":title,"description":desc,"desc_html":desc}));
        return Ok(Some(0));
    }
    if let Some(index) = images.iter().position(|i| i.stored.is_none()) {
        let outcome = pictures::advance(s, j, &mut images[index], index).await;
        let completed = images[index].stored.is_some();
        let role = images[index].role.clone();
        j.images = json!(images);
        outcome.map_err(|e| {
            ApiError::new(e.status, format!("第 {} 张{}：{}", index + 1, role, e.msg))
        })?;
        return Ok(Some(if completed { 0 } else { 8 }));
    }
    finish(s, j, &images).await?;
    Ok(None)
}

async fn finish(s: &AppState, j: &Job, images: &[Picture]) -> ApiResult<()> {
    let mut p = j.snapshot.clone();
    let links: HashMap<_, _> = images
        .iter()
        .filter_map(|i| Some((i.url.as_str(), i.stored.as_deref()?)))
        .collect();
    let mapped = |v: &Value| {
        image_url(v)
            .and_then(|u| links.get(u).copied())
            .map(str::to_owned)
    };
    let mut gallery: Vec<_> = p["images"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(mapped)
        .collect();
    p["main_image_url"] = json!(mapped(&p["main_image_url"])
        .or_else(|| gallery.first().cloned())
        .unwrap_or_default());
    if let Some(main) = p["main_image_url"].as_str().filter(|u| !u.is_empty()) {
        gallery.retain(|url| url != main);
        gallery.insert(0, main.to_owned());
    }
    p["images"] = json!(gallery);
    if let Some(skus) = p["skus"].as_array_mut() {
        for sku in skus {
            sku["image_url"] = json!(mapped(&sku["image_url"]).unwrap_or_default());
        }
    }
    let copy = j.copy.as_ref().ok_or_else(|| ApiError::bad("文案未完成"))?;
    let mut raw = p["raw_payload"].as_object().cloned().unwrap_or_default();
    for k in [
        "id",
        "status",
        "tiktok_create",
        "main_images",
        "images",
        "skus",
        "main_image",
        "product_image",
        "image",
        "main_image_url",
    ] {
        raw.remove(k);
    }
    raw.insert("title".into(), copy["title"].clone());
    raw.insert("description".into(), copy["description"].clone());
    raw.insert("main_images".into(), p["images"].clone());
    p["raw_payload"] = json!(raw);
    let mut tx = s.pool.begin().await?;
    let valid: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM product_copy_jobs WHERE id=$1 AND lease=$2 AND status='running' FOR UPDATE",
    )
    .bind(j.id)
    .bind(j.lease)
    .fetch_optional(&mut *tx)
    .await?;
    if valid.is_none() {
        return Ok(());
    }
    let id:Uuid=sqlx::query_scalar("INSERT INTO products(tenant_id,shop_id,source,status,title,description,desc_html,currency,price_min,price_max,promo_price,stock_total,main_image_url,images,video_url,category_id,category_code,category_name,brand,variants,package_length,package_width,package_height,package_weight,raw_payload) SELECT $1,p.shop_id,'erp_ai_clone','draft',p.title,p.description,p.desc_html,p.currency,p.price_min,p.price_max,p.promo_price,p.stock_total,p.main_image_url,p.images,p.video_url,p.category_id,p.category_code,p.category_name,p.brand,p.variants,p.package_length,p.package_width,p.package_height,p.package_weight,p.raw_payload FROM jsonb_populate_record(NULL::products,$2::jsonb || $3::jsonb) p RETURNING id")
        .bind(j.tenant_id).bind(&p).bind(copy).fetch_one(&mut *tx).await?;
    sqlx::query("INSERT INTO product_skus(product_id,sku_code,attr_vals,image_url,currency,price_cost,price_buy,price_sale,stock) SELECT $1,k.sku_code,k.attr_vals,k.image_url,k.currency,k.price_cost,k.price_buy,k.price_sale,k.stock FROM jsonb_populate_recordset(NULL::product_skus,$2) k").bind(id).bind(&p["skus"]).execute(&mut *tx).await?;
    sqlx::query("UPDATE product_copy_jobs SET status='completed',draft_id=$2,lease=NULL,updated_at=now() WHERE id=$1").bind(j.id).bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}
