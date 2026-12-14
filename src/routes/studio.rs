use super::content::{load_creator_ctx, log_ctx};
use super::video_models::{self, Asset};
use crate::{
    ai,
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    tiktok, AppState,
};
use axum::{
    extract::{Multipart, Path, State},
    http::header,
    response::{IntoResponse, Response},
    Json,
};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Sha256;
use sqlx::FromRow;
use uuid::Uuid;

const MAX_VIDEO: usize = 100 * 1024 * 1024;

pub(super) fn video_type(bytes: &[u8]) -> ApiResult<&'static str> {
    if bytes.get(4..8) == Some(b"ftyp") {
        return Ok(if bytes.get(8..12) == Some(b"qt  ") {
            "video/quicktime"
        } else {
            "video/mp4"
        });
    }
    if bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) {
        return Ok("video/webm");
    }
    Err(ApiError::bad("请选择 MP4、MOV 或 WebM 视频"))
}

fn web_url(text: &str) -> bool {
    reqwest::Url::parse(text)
        .is_ok_and(|u| matches!(u.scheme(), "http" | "https") && u.host_str().is_some())
}

#[derive(Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum StudioFlow {
    #[default]
    Shoppable,
    Traffic,
}
impl StudioFlow {
    fn is_shop(&self) -> bool { *self == Self::Shoppable }
    fn validate_product(self, product: Option<Uuid>) -> ApiResult<()> {
        if self.is_shop() != product.is_some() {
            return Err(ApiError::bad("带货创作需要关联商品，流量创作仅使用账号素材"));
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
pub struct Generation {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    person_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    remix: Option<super::remix::Remix>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    trend_refs: Vec<Uuid>,
    request_id: Uuid,
    product_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "StudioFlow::is_shop")]
    flow: StudioFlow,
    prompt: String,
    ratio: String,
    resolution: String,
    duration: u8,
    first_frame: Option<String>,
    last_frame: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    mode: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    assets: Vec<Asset>,
}

pub async fn generate(
    State(state): State<AppState>,
    user: AuthUser,
    Json(input): Json<Generation>,
) -> ApiResult<Json<Value>> {
    generate_task(&state, user, input, Vec::new()).await
}

struct Upload {
    slot: usize,
    mime: String,
    bytes: axum::body::Bytes,
}

pub(super) fn valid_media_header(mime: &str, data: &[u8]) -> bool {
    let iso = data.get(4..8) == Some(b"ftyp");
    let riff = data.starts_with(b"RIFF");
    match mime {
        "image/jpeg" => data.starts_with(&[0xff, 0xd8, 0xff]),
        "image/png" => data.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/webp" => riff && data.get(8..12) == Some(b"WEBP"),
        "image/gif" => data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a"),
        "image/avif" => {
            iso && data
                .get(8..32.min(data.len()))
                .is_some_and(|b| b.windows(4).any(|v| v == b"avif" || v == b"avis"))
        }
        "video/mp4" | "video/quicktime" | "audio/mp4" => iso,
        "video/webm" | "audio/webm" => data.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]),
        "audio/mpeg" | "audio/aac" => {
            data.starts_with(b"ID3")
                || data
                    .get(..2)
                    .is_some_and(|v| v[0] == 0xff && v[1] & 0xe0 == 0xe0)
        }
        "audio/wav" | "audio/x-wav" => riff && data.get(8..12) == Some(b"WAVE"),
        "audio/ogg" => data.starts_with(b"OggS"),
        "audio/flac" => data.starts_with(b"fLaC"),
        _ => false,
    }
}

pub async fn generate_with_files(
    State(state): State<AppState>,
    user: AuthUser,
    mut mp: Multipart,
) -> ApiResult<Json<Value>> {
    let mut input = None;
    let mut uploads = Vec::new();
    let mut total_bytes = 0;
    while let Some(field) = mp
        .next_field()
        .await
        .map_err(|_| ApiError::bad("无法读取素材，合计上限为 100 MB"))?
    {
        if field.name() == Some("metadata") && input.is_none() {
            input = Some(
                serde_json::from_str(
                    &field
                        .text()
                        .await
                        .map_err(|_| ApiError::bad("生成参数无效"))?,
                )
                .map_err(|_| ApiError::bad("生成参数无效"))?,
            );
            continue;
        }
        let slot = field
            .name()
            .and_then(|s| s.strip_prefix("file-"))
            .and_then(|s| s.parse::<usize>().ok())
            .ok_or_else(|| ApiError::bad("上传素材编号无效"))?;
        let mime = field.content_type().unwrap_or_default().to_string();
        let bytes = field
            .bytes()
            .await
            .map_err(|_| ApiError::bad("无法读取素材文件"))?;
        total_bytes += bytes.len();
        if !valid_media_header(&mime, &bytes) {
            return Err(ApiError::bad("素材文件格式与内容不匹配"));
        }
        if bytes.is_empty()
            || bytes.len() > 40 * 1024 * 1024
            || total_bytes > MAX_VIDEO
            || uploads.len() >= 50
        {
            return Err(ApiError::bad(
                "素材不能为空，单个上限 40 MB，合计上限 100 MB",
            ));
        }
        uploads.push(Upload { slot, mime, bytes });
    }
    generate_task(
        &state,
        user,
        input.ok_or_else(|| ApiError::bad("缺少生成参数"))?,
        uploads,
    )
    .await
}

pub async fn asset_media(
    State(state): State<AppState>,
    Path(token): Path<String>,
) -> ApiResult<Response> {
    let (mime, object, legacy): (String, Option<Uuid>, Option<Vec<u8>>) =
        sqlx::query_as("SELECT mime,object_id,media FROM studio_video_assets WHERE token=$1")
            .bind(token)
            .fetch_optional(&state.pool)
            .await?
            .ok_or_else(|| ApiError::not_found("素材不存在"))?;
    let mut response = media_response(
        &mime,
        crate::media_store::resolve(&state, object, legacy).await?,
    );
    response.headers_mut().insert(
        header::CONTENT_SECURITY_POLICY,
        "sandbox; default-src 'none'".parse().unwrap(),
    );
    Ok(response)
}

async fn generate_task(
    state: &AppState,
    user: AuthUser,
    mut input: Generation,
    uploads: Vec<Upload>,
) -> ApiResult<Json<Value>> {
    super::potential::validate_refs(state, user.tenant_id, &input.trend_refs).await?;
    let settings = ai::load_settings(state, user.tenant_id).await?;
    let mut model = input
        .model
        .as_deref()
        .unwrap_or(&settings.video_model)
        .trim()
        .to_owned();
    if model.is_empty() || model.len() > 512 || model.chars().any(char::is_control) {
        return Err(ApiError::bad("请选择视频模型"));
    }
    let id = input.request_id;
    let mut files = Vec::new();
    for upload in uploads {
        let asset = input
            .assets
            .get_mut(upload.slot)
            .ok_or_else(|| ApiError::bad("素材编号不存在"))?;
        if asset.url != format!("upload:{}", upload.slot)
            || Some(asset.kind.as_str()) != upload.mime.split('/').next()
        {
            return Err(ApiError::bad("素材与上传文件不匹配"));
        }
        // A retry produces the same private capability URL for this exact file and task.
        let mut mac =
            Hmac::<Sha256>::new_from_slice(state.config.jwt_secret.as_bytes()).expect("HMAC key");
        mac.update(user.tenant_id.as_bytes());
        mac.update(id.as_bytes());
        mac.update(&(upload.slot as u64).to_be_bytes());
        mac.update(upload.mime.as_bytes());
        mac.update(&upload.bytes);
        let token = hex::encode(mac.finalize().into_bytes());
        asset.url = format!(
            "{}/api/ai/video-assets/{}",
            state.config.public_base_url.trim_end_matches('/'),
            token
        );
        files.push((token, upload));
    }
    let prior: Option<Value> = sqlx::query_scalar("SELECT studio_input FROM ai_tasks WHERE id=$1 AND tenant_id=$2 AND studio_input IS NOT NULL")
        .bind(id).bind(user.tenant_id).fetch_optional(&state.pool).await?;
    if let Some(prior) = prior {
        if prior != json!(&input) {
            return Err(ApiError::bad("生成请求已变更，请重新生成"));
        }
        return Ok(ok(json!({"id":id})));
    }
    // Validate the user's script before the worker adds the generated storyboard.
    if input.prompt.chars().count() > 4000 {
        return Err(ApiError::bad("视频脚本不能超过 4000 字"));
    }
    let stage = if let Some(r) = &input.remix {
        if r.market
            .iter()
            .chain(&r.language)
            .any(|s| s.chars().count() > 32)
        {
            return Err(ApiError::bad("市场或语言过长"));
        }
        if r.brief.chars().count() > 4000
            || r.video_id.as_ref().is_some_and(|v| v.len() > 128)
            || input.mode.is_none()
        {
            return Err(ApiError::bad(
                "请将复刻补充要求缩短至 4000 字以内，并选择生成方式",
            ));
        }
        let ready: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM studio_boards WHERE tenant_id=$1 AND source_id=$2)",
        )
        .bind(user.tenant_id)
        .bind(r.source_id)
        .fetch_one(&state.pool)
        .await?;
        if !ready {
            return Err(ApiError::bad("请先完成参考视频采样"));
        }
        if !r.smart
            && !input
                .assets
                .iter()
                .any(|a| a.kind == "video" && a.url == format!("studio-object:{}", r.source_id))
        {
            return Err(ApiError::bad("原片与复刻来源不匹配"));
        }
        Some(if r.smart { "smart" } else { "original" })
    } else {
        None
    };
    let payload = if stage == Some("smart") {
        input.flow.validate_product(input.product_id)?;
        if let Some(product) = input.product_id {
            product_context(state, user.tenant_id, product).await?;
        }
        Value::Null
    } else {
        prepare_payload(state, user.tenant_id, &settings, &input, model.clone()).await?
    };
    if let Some(resolved) = payload["model"].as_str() {
        model = resolved.to_owned();
    }
    let mut stored_files = Vec::with_capacity(files.len());
    for (token, upload) in files {
        let object =
            crate::media_store::store(state, user.tenant_id, &upload.mime, upload.bytes).await?;
        stored_files.push((token, upload.mime, object));
    }
    let mut tx = state.pool.begin().await?;
    let inserted = sqlx::query(
        "INSERT INTO ai_tasks (id,tenant_id,kind,model,input_ref,status,studio_input,remix_stage,remix_due)
        VALUES ($1,$2,'video',$3,$4,'queued',$5,$6,CASE WHEN $6='smart' THEN now() END) ON CONFLICT(id) DO NOTHING",
    )
    .bind(id)
    .bind(user.tenant_id)
    .bind(&model)
    .bind(input.product_id.map(|id| id.to_string()))
    .bind(json!(&input))
    .bind(stage)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if inserted == 0 {
        tx.rollback().await?;
        let existing: Option<Value> = sqlx::query_scalar("SELECT studio_input FROM ai_tasks WHERE id=$1 AND tenant_id=$2 AND studio_input IS NOT NULL")
            .bind(id).bind(user.tenant_id).fetch_optional(&state.pool).await?;
        if existing.as_ref() != Some(&json!(&input)) {
            return Err(ApiError::bad("生成请求已变更，请重新生成"));
        }
        return Ok(ok(json!({"id":id})));
    }
    for (token, mime, object) in stored_files {
        sqlx::query(
            "INSERT INTO studio_video_assets(token,task_id,mime,object_id) VALUES ($1,$2,$3,$4)",
        )
        .bind(token)
        .bind(id)
        .bind(mime)
        .bind(object)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    if stage == Some("smart") {
        return Ok(ok(json!({"id":id})));
    }
    match ai::submit_task(state, &settings, "video", payload).await {
        Ok(remote) => {
            sqlx::query("UPDATE ai_tasks SET gateway_task_id=$2, updated_at=now() WHERE id=$1")
                .bind(id)
                .bind(remote)
                .execute(&state.pool)
                .await?;
        }
        Err(e) => {
            if stage == Some("original") && super::remix::recover(state, id, None, &e.msg).await? {
                return Ok(ok(json!({"id":id})));
            }
            sqlx::query(
                "UPDATE ai_tasks SET status='failed',error=$2,updated_at=now() WHERE id=$1",
            )
            .bind(id)
            .bind(&e.msg)
            .execute(&state.pool)
            .await?;
            return Err(e);
        }
    }
    Ok(ok(json!({"id":id})))
}

async fn prepare_payload(
    state: &AppState,
    tenant: Uuid,
    settings: &ai::AiSettings,
    input: &Generation,
    mut model: String,
) -> ApiResult<Value> {
    let mut direction = String::new();
    let mut delivery_assets = input.assets.clone();
    if let Some(mode) = &input.mode {
        let models = super::video_catalog_store::saved(state, tenant, settings).await?;
        let (base, _) = super::video_catalog::split_id(&model);
        let profile = models
            .iter()
            .find(|p| p.id == base)
            .ok_or_else(|| ApiError::bad("此模型已不在当前网关目录中，请刷新模型列表"))?;
        let variant = profile
            .variants
            .iter()
            .find(|v| v.resolution == input.resolution && (model == base || v.model == model))
            .ok_or_else(|| ApiError::bad("该模型没有对应分辨率的上游版本，请刷新模型列表"))?;
        if !variant.durations.contains(&input.duration) {
            return Err(ApiError::bad("该分辨率的上游模型不支持所选时长"));
        }
        for asset in &mut delivery_assets {
            if let Some(id) = asset.url.strip_prefix("studio-object:") {
                let object = Uuid::parse_str(id).map_err(|_| ApiError::bad("参考素材编号无效"))?;
                let duration:Option<f64> = sqlx::query_scalar("SELECT duration_seconds FROM studio_reference_videos r JOIN media_objects m ON m.id=r.object_id WHERE m.tenant_id=$1 AND m.committed AND r.object_id=$2")
                    .bind(tenant).bind(object).fetch_optional(&state.pool).await?;
                let max = variant
                    .capabilities
                    .max_reference_video_seconds
                    .or_else(|| variant.durations.iter().max().map(|n| u16::from(*n)))
                    .unwrap_or(0);
                if asset.kind != "video" || !duration.is_some_and(|d| d <= f64::from(max)) {
                    return Err(ApiError::bad(
                        "参考视频不可用或超出当前模型时长上限，请重新处理",
                    ));
                }
                asset.url = match crate::media_store::delivery_url(state, tenant, object).await? {
                    Some(url) => url,
                    None => {
                        super::materials::object_link(state, tenant, object)
                            .await?
                            .0
                    }
                };
            }
        }
        model = variant.model.clone();
        if let Some(person) = input.person_id {
            let caps = &variant.capabilities;
            let (description, image, voice): (String, Uuid, Option<Uuid>) = sqlx::query_as(
                "SELECT description,portrait,voice FROM studio_people WHERE tenant_id=$1 AND id=$2",
            )
            .bind(tenant)
            .bind(person)
            .fetch_optional(&state.pool)
            .await?
            .ok_or_else(|| ApiError::bad("所选人物已删除，请重新选择"))?;
            direction = format!("出镜人物设定：{description}。");
            if mode == "reference" {
                let images = delivery_assets.iter().filter(|a| a.kind == "image").count();
                let audio = delivery_assets.iter().filter(|a| a.kind == "audio").count();
                let image_cap = if delivery_assets.iter().any(|a| a.kind == "video") {
                    caps.video_edit
                        .as_ref()
                        .map_or(caps.images, |edit| edit.max_images.min(caps.images))
                } else {
                    caps.images
                };
                if images < image_cap && delivery_assets.len() < caps.total {
                    delivery_assets.push(Asset {
                        kind: "image".into(),
                        url: super::materials::object_link(state, tenant, image).await?.0,
                    });
                    direction.push_str(&format!("图{}是同一人物的正侧背三视图，仅参考人物外观，保持单人出镜，商品以商品图为准。",images+1));
                }
                if let Some(id) =
                    voice.filter(|_| audio < caps.audio && delivery_assets.len() < caps.total)
                {
                    delivery_assets.push(Asset {
                        kind: "audio".into(),
                        url: super::materials::object_link(state, tenant, id).await?.0,
                    });
                    direction.push_str(&format!(
                        "音频{}仅参考说话音色，按脚本重新配音。",
                        audio + 1
                    ));
                }
            }
        }
        profile.check(
            mode,
            &input.ratio,
            &input.resolution,
            input.duration,
            &delivery_assets,
        )?;
        if input.first_frame.is_some()
            || input.last_frame.is_some()
            || delivery_assets.iter().any(|a| !web_url(&a.url))
        {
            return Err(ApiError::bad("素材地址无效"));
        }
    } else if input.assets.is_empty() && model.to_lowercase().contains("muse-video") {
        // Legacy callers supply up to two frame URLs separately. Validate their
        // output settings against the same Muse contract as the current editor.
        let (base, _) = super::video_catalog::split_id(&model);
        let mut legacy = video_models::profile(base);
        legacy.resolutions = vec!["720p".into(), "1080p".into(), "4k".into()];
        legacy.check("text", &input.ratio, &input.resolution, input.duration, &[])?;
    } else if !input.assets.is_empty()
        || !matches!(input.ratio.as_str(), "9:16" | "16:9" | "1:1")
        || !matches!(input.resolution.as_str(), "720p" | "1080p")
        || !(4..=15).contains(&input.duration)
    {
        return Err(ApiError::bad("请检查视频参数"));
    }
    if input.prompt.trim().is_empty()
        || input
            .first_frame
            .iter()
            .chain(input.last_frame.iter())
            .any(|s| !web_url(s))
        || input.last_frame.is_some() && input.first_frame.is_none()
    {
        return Err(ApiError::bad("请检查提示词、视频参数和首尾帧地址"));
    }
    input.flow.validate_product(input.product_id)?;
    let mut prompt = if let Some(id) = input.product_id {
        let product = product_context(state, tenant, id).await?;
        format!("{}\n{}", product.title, input.prompt.trim())
    } else {
        input.prompt.trim().to_string()
    };
    if let Some(r) = &input.remix {
        if let Some(market) = r.market.as_deref().filter(|v| !v.trim().is_empty()) {
            direction.push_str(&format!("目标市场为{market}，按当地习惯创作。"));
        }
        if let Some(language) = r.language.as_deref().filter(|v| !v.trim().is_empty()) {
            direction.push_str(&format!("用{language}生成口播和字幕。"));
        }
    }
    if !direction.is_empty() {
        prompt = format!("{direction}\n{prompt}");
    }
    let mut payload = json!({"model":model,"prompt":prompt,
        "mode":if input.first_frame.is_some() {"i2v"} else {"t2v"}, "seconds":input.duration.to_string(),
        "duration":input.duration,"size":input.resolution,"resolution":input.resolution,"aspect_ratio":input.ratio,
        "parameters":{"duration":input.duration,"resolution":input.resolution,"ratio":input.ratio,"aspect_ratio":input.ratio}});
    if let Some(first) = &input.first_frame {
        for key in ["image", "image_url", "first_frame_url"] {
            payload[key] = json!(first);
        }
    }
    if let Some(last) = &input.last_frame {
        for key in ["end_frame_url", "last_frame_url"] {
            payload[key] = json!(last);
        }
    }
    if let Some(mode) = &input.mode {
        video_models::apply_assets(
            &mut payload,
            super::video_catalog::split_id(&model).0,
            mode,
            &delivery_assets,
        );
    }
    Ok(payload)
}

pub(super) async fn run_remix(
    state: &AppState,
    tenant: Uuid,
    stored: Value,
    smart: bool,
) -> ApiResult<String> {
    let mut input: Generation =
        serde_json::from_value(stored).map_err(|_| ApiError::bad("复刻参数错误"))?;
    let settings = ai::load_settings(state, tenant).await?;
    let model = input
        .model
        .clone()
        .unwrap_or_else(|| settings.video_model.clone());
    if smart {
        let r = input
            .remix
            .as_ref()
            .ok_or_else(|| ApiError::bad("缺少复刻来源"))?;
        let script = super::remix::analyze(state, tenant, r.source_id, &settings).await?;
        input.assets.retain(|a| a.kind != "video");
        input.prompt=format!("按以下分镜创作全新短片。将全片时间轴等比映射到 {} 秒，保留切镜节奏、运镜、动作和卖点顺序，按当前商品用途改编交互。使用指定人物，重写场景与口播，不复用原片人物、品牌或原声。\n{}\n创作要求：{}",input.duration,script,r.brief);
        if input.mode.as_deref() == Some("reference")
            && input.assets.is_empty()
            && input.person_id.is_none()
        {
            input.mode = Some("text".into());
        }
    }
    let payload = prepare_payload(state, tenant, &settings, &input, model).await?;
    ai::submit_task(state, &settings, "video", payload).await
}

#[derive(FromRow)]
struct Product {
    title: String,
    shop_id: Option<Uuid>,
    shop_name: Option<String>,
    external: Option<String>,
    cover: Option<String>,
}
async fn product_context(state: &AppState, tenant: Uuid, id: Uuid) -> ApiResult<Product> {
    sqlx::query_as("SELECT p.title,p.shop_id,s.shop_name,p.tiktok_product_id AS external,p.main_image_url AS cover
        FROM products p LEFT JOIN shops s ON s.id=p.shop_id AND s.tenant_id=p.tenant_id WHERE p.id=$1 AND p.tenant_id=$2")
        .bind(id).bind(tenant).fetch_optional(&state.pool).await?.ok_or_else(|| ApiError::not_found("找不到该商品"))
}

fn media_response(mime: &str, bytes: Vec<u8>) -> Response {
    (
        [
            (header::CONTENT_TYPE, mime),
            (header::CACHE_CONTROL, "private, no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        bytes,
    )
        .into_response()
}

pub async fn generation_media(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Response> {
    if let Some(object) = super::materials::generation_object(&state, user.tenant_id, id).await? {
        let bytes = crate::media_store::read(&state, object).await?;
        return Ok(media_response(video_type(&bytes)?, bytes));
    }
    let bytes = download_generation(&state, user.tenant_id, id).await?;
    Ok(media_response(video_type(&bytes)?, bytes))
}

pub(super) async fn download_generation(
    state: &AppState,
    tenant: Uuid,
    id: Uuid,
) -> ApiResult<Vec<u8>> {
    let request = gateway_video_request(state, tenant, id).await?;
    if let Ok(bytes) = read_video_file(request).await {
        return Ok(bytes);
    }

    let (remote,saved): (String,Option<String>) = sqlx::query_as(
        "SELECT gateway_task_id,result_url FROM ai_tasks WHERE id=$1 AND tenant_id=$2 AND gateway_task_id IS NOT NULL")
        .bind(id).bind(tenant).fetch_one(&state.pool).await?;
    let settings = ai::load_settings(state, tenant).await?;
    // Some gateways only provide a signed object URL in the job result. Polling the
    // existing job can renew the URL. It does not submit a new generation.
    if let Some(url) = &saved {
        if let Ok(bytes) = result_video(state, &settings.base_url, url).await {
            return Ok(bytes);
        }
    }
    if let Ok(Ok((_, result))) = tokio::time::timeout(
        std::time::Duration::from_secs(20),
        ai::poll_task(state, &settings, "video", &remote),
    )
    .await
    {
        if let Some(url) = ai::extract_result_url(&result).filter(|u| Some(u) != saved.as_ref()) {
            if let Ok(bytes) = result_video(state, &settings.base_url, &url).await {
                return Ok(bytes);
            }
        }
    }
    Err(ApiError::bad(
        "AI 网关未提供可读取的原片，历史下载链接可能已过期。可在发布表单上传保留的原片。",
    ))
}

async fn read_video_file(request: reqwest::RequestBuilder) -> ApiResult<Vec<u8>> {
    let mut r = request
        .timeout(std::time::Duration::from_secs(120))
        .send()
        .await
        .map_err(|_| ApiError::bad("无法读取视频原片"))?;
    if !r.status().is_success() || r.content_length().is_some_and(|n| n > MAX_VIDEO as u64) {
        return Err(ApiError::bad("视频原片不可用或超过 100 MB"));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = r.chunk().await.map_err(|_| ApiError::bad("原片下载中断"))? {
        if bytes.len() + chunk.len() > MAX_VIDEO {
            return Err(ApiError::bad("视频超过 100 MB"));
        }
        bytes.extend_from_slice(&chunk);
        if bytes.len() >= 12 && video_type(&bytes[..12]).is_err() {
            return Err(ApiError::bad("下载结果不是视频原片"));
        }
    }
    video_type(&bytes)?;
    Ok(bytes)
}

fn public_address(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v) => {
            let [a, b, ..] = v.octets();
            !(v.is_private()
                || v.is_loopback()
                || v.is_link_local()
                || v.is_documentation()
                || a == 0
                || a >= 224
                || (a == 100 && (64..128).contains(&b))
                || (a == 198 && matches!(b, 18 | 19))
                || (a == 192 && b == 0))
        }
        std::net::IpAddr::V6(v) => {
            let s = v.segments();
            s[0] >> 13 == 1
                && s[0] != 0x2002
                && !(s[0] == 0x2001 && (s[1] < 0x0200 || s[1] == 0xdb8))
        }
    }
}

async fn result_video(state: &AppState, gateway: &str, raw: &str) -> ApiResult<Vec<u8>> {
    let invalid = || ApiError::bad("视频来源无效");
    let url = reqwest::Url::parse(raw).map_err(|_| invalid())?;
    let base = reqwest::Url::parse(gateway).map_err(|_| invalid())?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(invalid());
    }
    if base.origin() == url.origin() && matches!(url.scheme(), "http" | "https") {
        return read_video_file(state.media_http.get(url)).await;
    }
    read_video_file(public_media_request(url).await?).await
}

pub(super) async fn public_media_request(url: reqwest::Url) -> ApiResult<reqwest::RequestBuilder> {
    let addrs = public_media_addresses(&url).await?;
    let host = url.host_str().unwrap();
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .resolve_to_addrs(host, &addrs)
        .connect_timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|_| ApiError::bad("无法初始化原片连接"))?;
    Ok(client.get(url))
}

pub(super) async fn public_media_addresses(url: &reqwest::Url) -> ApiResult<Vec<std::net::SocketAddr>> {
    let invalid = || ApiError::bad("请使用可公开读取的 HTTPS 素材链接");
    if !url.username().is_empty() || url.password().is_some() {return Err(invalid());}
    let host = url
        .host_str()
        .filter(|_| url.scheme() == "https" && url.port_or_known_default() == Some(443))
        .ok_or_else(invalid)?;
    let addrs: Vec<_> = tokio::time::timeout(
        std::time::Duration::from_secs(8),
        tokio::net::lookup_host((host, 443)),
    )
    .await
    .map_err(|_| invalid())?
    .map_err(|_| invalid())?
    .collect();
    if addrs.is_empty() || addrs.iter().any(|s| !public_address(s.ip())) {
        return Err(invalid());
    }
    Ok(addrs)
}

pub(super) async fn gateway_video_request(state: &AppState, tenant: Uuid, id: Uuid) -> ApiResult<reqwest::RequestBuilder> {
    let remote: String = sqlx::query_scalar("SELECT gateway_task_id FROM ai_tasks WHERE id=$1 AND tenant_id=$2 AND kind='video' AND status IN ('succeeded','completed') AND gateway_task_id IS NOT NULL")
        .bind(id).bind(tenant).fetch_optional(&state.pool).await?.ok_or_else(|| ApiError::not_found("视频尚未生成"))?;
    let settings = ai::load_settings(state, tenant).await?;
    let mut url =
        reqwest::Url::parse(&settings.base_url).map_err(|_| ApiError::bad("AI 网关地址无效"))?;
    url.path_segments_mut()
        .map_err(|_| ApiError::bad("AI 网关地址无效"))?
        .pop_if_empty()
        .extend(["v1", "videos", &remote, "content"]);
    Ok(state.http.get(url).bearer_auth(settings.api_key))
}

#[derive(Deserialize)]
struct Submission {
    #[serde(default)]
    trend_refs: Vec<Uuid>,
    request_id: Uuid,
    product_id: Option<Uuid>,
    #[serde(default)]
    flow: StudioFlow,
    business_account_id: Option<Uuid>,
    #[serde(default="allow_comments")]
    allow_comment: bool,
    creator_id: Option<Uuid>,
    mode: String,
    title: String,
    anchor: String,
    precheck: bool,
    ai_task_id: Option<Uuid>,
}

fn allow_comments() -> bool {true}

pub async fn enqueue(
    State(state): State<AppState>,
    user: AuthUser,
    mut mp: Multipart,
) -> ApiResult<Json<Value>> {
    let mut metadata = None;
    let mut bytes = Vec::new();
    while let Some(field) = mp
        .next_field()
        .await
        .map_err(|_| ApiError::bad("无法读取素材，视频上限为 100 MB"))?
    {
        match field.name() {
            Some("metadata") => {
                metadata = Some(
                    serde_json::from_str::<Submission>(
                        &field
                            .text()
                            .await
                            .map_err(|_| ApiError::bad("发布资料无效"))?,
                    )
                    .map_err(|_| ApiError::bad("发布资料无效"))?,
                )
            }
            Some("file") => {
                bytes = field
                    .bytes()
                    .await
                    .map_err(|_| ApiError::bad("视频读取失败"))?
                    .to_vec();
                if bytes.len() > MAX_VIDEO {
                    return Err(ApiError::bad("视频超过 100 MB"));
                }
            }
            _ => {}
        }
    }
    let m = metadata.ok_or_else(|| ApiError::bad("缺少发布资料"))?;
    if m.mode == "photo" {
        return super::content::retired_photo_task(user).await;
    }
    if !matches!(m.mode.as_str(), "upload" | "ai") || bytes.is_empty() {
        return Err(ApiError::bad("请提供 AI 生成或上传的视频文件"));
    }
    if m.title.trim().is_empty()
        || m.title.chars().count() > 2200
        || (m.flow.is_shop() && m.anchor.trim().is_empty())
        || m.anchor.chars().count() > 30
    {
        return Err(ApiError::bad("请填写发布文案及 1–30 字的锚点标题"));
    }
    let tenant = user.tenant_id;
    m.flow.validate_product(m.product_id)?;
    let mut refs=m.trend_refs.clone();
    if m.mode=="ai" {
        if let Some(task)=m.ai_task_id {
            for id in super::potential::source_refs(&state,tenant,"ai_task",task).await? {
                if !refs.contains(&id){refs.push(id);}
            }
        }
    }
    super::potential::validate_refs(&state,tenant,&refs).await?;
    if (m.flow.is_shop() && m.business_account_id.is_some()) ||
       (!m.flow.is_shop() && (m.precheck || m.creator_id.is_some() || !m.anchor.is_empty())) {
        return Err(ApiError::bad("预发资料与创作模式不符"));
    }
    let product = match m.product_id {
        Some(id) => Some(product_context(&state, tenant, id).await?),
        None => None,
    };
    super::content_plan::check_business_account(&state, tenant, m.business_account_id).await?;
    if m.mode == "ai" {
        let owned: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM ai_tasks WHERE tenant_id=$1 AND id=$2 AND work_deleted_at IS NULL AND input_ref IS NOT DISTINCT FROM $3 AND studio_input IS NOT NULL AND kind='video' AND status IN ('completed','succeeded'))")
            .bind(tenant).bind(m.ai_task_id).bind(m.product_id.map(|id| id.to_string())).fetch_one(&state.pool).await?;
        if !owned {
            return Err(ApiError::bad("该创作模式的 AI 视频尚未完成"));
        }
    }
    if let Some(cid) = m.creator_id {
        let owned: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM creators WHERE id=$1 AND tenant_id=$2)",
        )
        .bind(cid)
        .bind(tenant)
        .fetch_one(&state.pool)
        .await?;
        if !owned {
            return Err(ApiError::bad("达人账号无效"));
        }
    }
    let external = product.as_ref().and_then(|p|p.external.as_deref()).unwrap_or_default();
    let payload = json!({"studio":true,"trend_refs":refs,"mode":m.mode,"catalog_id":m.product_id,"flow":m.flow,"business_account_id":m.business_account_id,"allow_comment":m.allow_comment,
        "shop_id":product.as_ref().and_then(|p|p.shop_id),"shop_name":product.as_ref().and_then(|p|p.shop_name.as_deref()),
        "product_title":product.as_ref().map(|p|&p.title),"ai_task_id":m.ai_task_id,"precheck":m.precheck});
    let mime = video_type(&bytes)?;
    let object = crate::media_store::store(&state, tenant, mime, bytes.into()).await?;
    let mut tx = state.pool.begin().await?;
    if let Some(task)=m.ai_task_id { super::assets::lock_work(&mut tx, tenant, "ai_task", task).await?; }
    let inserted = sqlx::query("INSERT INTO content_posts (id,tenant_id,creator_id,kind,caption,product_id_external,anchor_title,status,payload,cover_url,precheck_status)
        VALUES ($1,$2,$3,$4,$5,$6,$7,'pending_publish',$8,$9,$10) ON CONFLICT(id) DO NOTHING")
        .bind(m.request_id).bind(tenant).bind(m.creator_id).bind("video").bind(m.title.trim()).bind(external).bind(m.anchor.trim()).bind(payload)
        .bind(product.as_ref().and_then(|p|p.cover.as_deref())).bind(m.precheck.then_some("pending")).execute(&mut *tx).await?.rows_affected();
    if inserted == 1 {
        sqlx::query("INSERT INTO content_video_media (post_id,mime,object_id) VALUES ($1,$2,$3)")
            .bind(m.request_id)
            .bind(mime)
            .bind(object)
            .execute(&mut *tx)
            .await?;
    }
    let status: String =
        sqlx::query_scalar("SELECT status FROM content_posts WHERE id=$1 AND tenant_id=$2")
            .bind(m.request_id)
            .bind(tenant)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| ApiError::bad("无效的提交编号"))?;
    tx.commit().await?;
    if inserted == 1 && m.precheck && m.creator_id.is_some() {
        if let Err(e) = process(&state, tenant, m.request_id, "precheck", None).await {
            return Ok(ok(
                json!({"id":m.request_id,"status":status,"warning":e.msg}),
            ));
        }
    }
    Ok(ok(json!({"id":m.request_id,"status":status})))
}

pub async fn media(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Response> {
    let (mime,object,legacy): (String,Option<Uuid>,Option<Vec<u8>>) = sqlx::query_as("SELECT m.mime,m.object_id,m.media FROM content_video_media m JOIN content_posts p ON p.id=m.post_id WHERE p.id=$1 AND p.tenant_id=$2")
        .bind(id).bind(user.tenant_id).fetch_optional(&state.pool).await?.ok_or_else(|| ApiError::not_found("该记录没有视频素材"))?;
    Ok(media_response(
        &mime,
        crate::media_store::resolve(&state, object, legacy).await?,
    ))
}

#[derive(Deserialize)]
pub struct Operation {
    action: String,
    creator_id: Option<Uuid>,
    business_account_id: Option<Uuid>,
}

pub async fn action(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(op): Json<Operation>,
) -> ApiResult<Json<Value>> {
    super::content_plan::operate(&state, user.tenant_id, id, &op.action, op.creator_id, op.business_account_id).await?;
    Ok(ok(json!({"id":id})))
}

#[derive(FromRow)]
struct QueuedVideo {
    creator_id: Option<Uuid>,
    caption: String,
    product_id_external: String,
    anchor_title: String,
    file_id: String,
    precheck_status: Option<String>,
    precheck_task_id: Option<String>,
    payload: Value,
}

pub(crate) async fn process(
    state: &AppState,
    tenant: Uuid,
    id: Uuid,
    op: &str,
    assign: Option<Uuid>,
) -> ApiResult<()> {
    if !matches!(op, "publish" | "precheck") {
        return Err(ApiError::bad("未知操作"));
    }
    let mut tx = state.pool.begin().await?;
    let mut row: QueuedVideo = sqlx::query_as("SELECT creator_id,caption,product_id_external,anchor_title,file_id,precheck_status,precheck_task_id,payload
        FROM content_posts WHERE id=$1 AND tenant_id=$2 AND task_deleted_at IS NULL AND kind='video' AND status='pending_publish' AND payload->>'studio'='true' AND COALESCE(payload->>'flow','shoppable')='shoppable' FOR UPDATE NOWAIT")
        .bind(id).bind(tenant).fetch_optional(&mut *tx).await.map_err(|e| {
            if e.as_database_error().and_then(|d| d.code()).as_deref()==Some("55P03") { ApiError::bad("另一项操作正在处理该任务，请稍后刷新") } else { e.into() }
        })?.ok_or_else(|| ApiError::bad("任务已处理或不可发布"))?;
    let creator = row
        .creator_id
        .or(assign)
        .ok_or_else(|| ApiError::bad("请选择发布账号"))?;
    if row.product_id_external.is_empty() {
        let catalog = row.payload["catalog_id"]
            .as_str()
            .and_then(|v| v.parse().ok())
            .ok_or_else(|| ApiError::bad("未关联商品"))?;
        row.product_id_external = product_context(state, tenant, catalog)
            .await?
            .external
            .filter(|v| !v.is_empty())
            .ok_or_else(|| ApiError::bad("请先将该商品发布到 TikTok 店铺，再进行预检或发布"))?;
        sqlx::query("UPDATE content_posts SET product_id_external=$2 WHERE id=$1")
            .bind(id)
            .bind(&row.product_id_external)
            .execute(&mut *tx)
            .await?;
    }
    let checked = row.payload["precheck"] == true;
    if op == "publish" && checked && row.precheck_status.as_deref() != Some("passed") {
        return Err(ApiError::bad("请先完成视频预检"));
    }
    if op == "precheck" && !checked {
        return Err(ApiError::bad("该任务未勾选预检"));
    }
    let ctx = load_creator_ctx(state, tenant, creator).await?;
    let log = log_ctx(state, tenant, ctx.app_id);
    let mut file = row.file_id;
    if file.is_empty() {
        let (mime, object, legacy): (String, Option<Uuid>, Option<Vec<u8>>) =
            sqlx::query_as("SELECT mime,object_id,media FROM content_video_media WHERE post_id=$1")
                .bind(id)
                .fetch_one(&mut *tx)
                .await?;
        let bytes = crate::media_store::resolve(state, object, legacy).await?;
        let filename = match mime.as_str() {
            "video/webm" => "video.webm",
            "video/quicktime" => "video.mov",
            _ => "video.mp4",
        };
        file = tiktok::upload_shoppable_video_file(
            &state.http,
            &ctx.app,
            &ctx.token,
            filename,
            bytes,
            Some(&log),
        )
        .await
        .map_err(|e| ApiError::bad(e.to_string()))?;
        sqlx::query("UPDATE content_posts SET creator_id=$2,file_id=$3 WHERE id=$1")
            .bind(id)
            .bind(creator)
            .bind(&file)
            .execute(&mut *tx)
            .await?;
    }
    if op == "precheck" {
        let mut remote = row.precheck_task_id;
        let result = if let Some(task) = &remote {
            let path = format!("/affiliate_creator/202511/videos/precheck_tasks/{task}");
            tiktok::api_call(
                &state.http,
                &ctx.app,
                &ctx.token,
                "GET",
                &path,
                &[],
                None,
                Some(&log),
            )
            .await
            .map(|v| {
                match v.pointer("/precheck_task/result").and_then(Value::as_str) {
                    Some("SUCCESS") => ("passed", None),
                    Some("FAIL") => ("rejected", Some(v["precheck_task"]["issues"].to_string())),
                    _ => ("checking", None),
                }
            })
        } else {
            tiktok::create_video_precheck(
                &state.http,
                &ctx.app,
                &ctx.token,
                &file,
                &row.product_id_external,
                &row.anchor_title,
                Some(&log),
            )
            .await
            .and_then(|v| {
                remote = v
                    .pointer("/precheck/task_id")
                    .or_else(|| v.get("task_id"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                anyhow::ensure!(remote.is_some(), "平台未返回预检编号");
                Ok(("checking", None))
            })
        };
        let (status, error) = result.unwrap_or_else(|e| ("precheck_error", Some(e.to_string())));
        sqlx::query("UPDATE content_posts SET precheck_task_id=$2,precheck_status=$3,error=$4,updated_at=now() WHERE id=$1")
            .bind(id).bind(remote).bind(status).bind(&error).execute(&mut *tx).await?;
        tx.commit().await?;
        if let Some(msg) = error {
            return Err(ApiError::bad(msg));
        }
        return Ok(());
    }
    // Commit the claim before the external write so retries cannot publish a video twice.
    sqlx::query(
        "UPDATE content_posts SET status='posting',error=NULL,updated_at=now() WHERE id=$1",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    let result = tiktok::post_shoppable_video(
        &state.http,
        &ctx.app,
        &ctx.token,
        &file,
        &row.caption,
        &row.product_id_external,
        &row.anchor_title,
        row.payload["mode"] == "ai" || row.payload["ai_generated"] == true,
        Some(&log),
    )
    .await;
    let result = result.and_then(|v| {
        let video = v
            .pointer("/video/id")
            .or_else(|| v.get("video_id"))
            .or_else(|| v.get("id"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| anyhow::anyhow!("平台未返回视频编号，请核对达人账号发布记录"))?
            .to_string();
        Ok((video, v))
    });
    match result {
        Ok((video, v)) => {
            sqlx::query("UPDATE content_posts SET status='processing',tiktok_video_id=$2,raw_post=$3,updated_at=now() WHERE id=$1")
            .bind(id).bind(video).bind(v).execute(&state.pool).await?;
        }
        Err(e) => {
            sqlx::query(
                "UPDATE content_posts SET status='failed',error=$2,updated_at=now() WHERE id=$1",
            )
            .bind(id)
            .bind(e.to_string())
            .execute(&state.pool)
            .await?;
            return Err(ApiError::bad(e.to_string()));
        }
    }
    Ok(())
}
