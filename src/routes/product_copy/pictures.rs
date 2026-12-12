use super::super::{playback, studio};
use super::{Job, Picture};
use crate::{
    ai,
    error::{ApiError, ApiResult},
    media_store, AppState,
};
use axum::{
    body::{to_bytes, Bytes},
    extract::{Path, State},
    http::header,
    response::Response,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use uuid::Uuid;

const LIMIT: usize = 20 * 1024 * 1024;

pub(crate) fn mime(bytes: &[u8]) -> ApiResult<&'static str> {
    ["image/png", "image/jpeg", "image/webp", "image/gif"]
        .into_iter()
        .find(|m| studio::valid_media_header(m, bytes))
        .ok_or_else(|| ApiError::bad("只支持有效的 PNG、JPEG、WebP 或 GIF 图片"))
}

async fn download(url: &str) -> ApiResult<Bytes> {
    let url = reqwest::Url::parse(url).map_err(|_| ApiError::bad("图片网址无效"))?;
    let request = studio::public_media_request(url).await?;
    let (res, _) = playback::upstream_file(request, None, true).await?;
    let bytes = to_bytes(res.into_body(), LIMIT)
        .await
        .map_err(|_| ApiError::bad("图片超过 20 MB 或传输中断"))?;
    mime(&bytes)?;
    Ok(bytes)
}

async fn source_image(s: &AppState, tenant: Uuid, url: &str) -> ApiResult<Bytes> {
    let prefix = format!(
        "{}/api/products/copy-images/",
        s.config.public_base_url.trim_end_matches('/')
    );
    if let Some(key) = url
        .strip_prefix(&prefix)
        .and_then(|tail| Uuid::parse_str(tail).ok())
    {
        let (object,kind):(Uuid,String)=sqlx::query_as("SELECT i.object_id,m.mime FROM product_copy_images i JOIN media_objects m ON m.id=i.object_id WHERE i.tenant_id=$1 AND i.public_id=$2").bind(tenant).bind(key).fetch_optional(&s.pool).await?.ok_or_else(||ApiError::not_found("原商品图不存在"))?;
        let req = media_store::preview_request(s, tenant, object, None).await?;
        let (res, _) = playback::upstream_file(req, Some(&kind), false).await?;
        return to_bytes(res.into_body(), LIMIT)
            .await
            .map_err(|_| ApiError::bad("原商品图读取失败"));
    }
    download(url).await
}

pub(super) async fn advance(s: &AppState, j: &Job, p: &mut Picture, index: usize) -> ApiResult<()> {
    let settings = ai::load_settings(s, j.tenant_id).await?;
    let data = if let Some(remote) = p.remote.as_deref() {
        let (status, result) = ai::poll_task(s, &settings, "image", remote).await?;
        if status == "failed"
            || matches!(result["status"].as_str(), Some("incomplete" | "cancelled"))
        {
            p.remote = None;
            p.attempt = p.attempt.saturating_add(1);
            return Err(ApiError::bad("图片模型未完成生成，请检查配置后重试"));
        }
        if status != "completed" && image_result(&result).is_none() {
            return Ok(());
        }
        result
    } else {
        let base = ai::gateway_base(&settings)?;
        let source = source_image(s, j.tenant_id, &p.url).await?;
        let reference = format!("data:{};base64,{}", mime(&source)?, STANDARD.encode(source));
        let prompt=format!("Retouch the source photograph as a clean ecommerce {}. Preserve this exact product, variant color, size, materials, quantity, markings and proportions. Improve lighting and composition. Add no text, claims or extra products. Product title: {}",p.role,j.snapshot["title"].as_str().unwrap_or(""));
        let body = json!({"model":settings.image_model,"background":true,"input":[{"role":"user","content":[{"type":"input_text","text":prompt},{"type":"input_image","image_url":reference,"detail":"auto"}]}],
            "tools":[{"type":"image_generation","action":"auto","size":"1024x1024"}],"tool_choice":{"type":"image_generation"}});
        let res = s
            .http
            .post(format!("{base}/v1/responses"))
            .bearer_auth(&settings.api_key)
            .header(
                "Idempotency-Key",
                format!("product-copy-{}-{index}-{}", j.id, p.attempt),
            )
            .json(&body)
            .send()
            .await
            .map_err(|_| ApiError::bad("未能连接图片网关"))?;
        let data = ai::gateway_json(res, &settings.api_key).await?;
        if matches!(
            data["status"].as_str(),
            Some("failed" | "cancelled" | "incomplete")
        ) {
            p.attempt = p.attempt.saturating_add(1);
            return Err(ApiError::bad("图片模型拒绝了生成请求"));
        }
        p.remote = ai::extract_task_id(&data);
        if image_result(&data).is_none() && p.remote.is_some() {
            return Ok(());
        }
        data
    };
    let bytes = generated_bytes(&data).await?;
    let kind = mime(&bytes)?;
    let obj = media_store::store(s, j.tenant_id, kind, bytes).await?;
    let key:Uuid=sqlx::query_scalar("INSERT INTO product_copy_images(tenant_id,object_id) VALUES($1,$2) ON CONFLICT(tenant_id,object_id) DO UPDATE SET object_id=excluded.object_id RETURNING public_id")
        .bind(j.tenant_id).bind(obj).fetch_one(&s.pool).await?;
    p.stored = Some(format!(
        "{}/api/products/copy-images/{key}",
        s.config.public_base_url.trim_end_matches('/')
    ));
    Ok(())
}

pub(crate) async fn generated_bytes(data: &Value) -> ApiResult<Bytes> {
    let value = image_result(data).ok_or_else(|| ApiError::bad("网关未返回图片结果"))?;
    let bytes = if value.starts_with("https://") {
        download(value).await?
    } else {
        let encoded = value.split_once(";base64,").map_or(value, |(_, b)| b);
        if encoded.len() > LIMIT.div_ceil(3) * 4 {
            return Err(ApiError::bad("生成图超过 20 MB"));
        }
        Bytes::from(
            STANDARD
                .decode(encoded)
                .map_err(|_| ApiError::bad("网关图片编码无效"))?,
        )
    };
    mime(&bytes)?;
    Ok(bytes)
}

pub(crate) fn image_result(v: &Value) -> Option<&str> {
    for body in [v, &v["data"]] {
        if let Some(items) = body["output"].as_array() {
            for item in items
                .iter()
                .filter(|i| i["type"] == "image_generation_call")
            {
                if let Some(s) = item["result"].as_str().filter(|s| !s.is_empty()) {
                    return Some(s);
                }
            }
        }
        for path in [
            "/data/0/url",
            "/data/0/b64_json",
            "/0/url",
            "/0/b64_json",
            "/output_url",
            "/url",
        ] {
            if let Some(s) = body
                .pointer(path)
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                return Some(s);
            }
        }
    }
    None
}

pub async fn image(State(s): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<Response> {
    let (tenant,object,mime):(Uuid,Uuid,String)=sqlx::query_as("SELECT i.tenant_id,i.object_id,m.mime FROM product_copy_images i JOIN media_objects m ON m.id=i.object_id WHERE i.public_id=$1").bind(id).fetch_optional(&s.pool).await?.ok_or_else(||ApiError::not_found("商品图不存在"))?;
    let req = media_store::preview_request(&s, tenant, object, None).await?;
    let (mut response, _) = playback::upstream_file(req, Some(&mime), false).await?;
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        mime.parse().map_err(|_| ApiError::bad("图片格式无效"))?,
    );
    response
        .headers_mut()
        .insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        "public, max-age=86400".parse().unwrap(),
    );
    Ok(response)
}
