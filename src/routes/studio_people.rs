use super::{materials, product_copy::pictures, studio};
use crate::{
    ai,
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    media_store, AppState,
};
use axum::{
    body::Bytes,
    extract::{Multipart, Path, State},
    Json,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;
use uuid::Uuid;

type Output = ApiResult<Json<Value>>;

pub async fn accounts(State(s): State<AppState>, u: AuthUser) -> Output {
    let counts:Value=sqlx::query_scalar("WITH daily AS (
        SELECT coalesce(creator_id::text,payload->>'business_account_id') AS account,count(*) AS total
        FROM content_posts WHERE tenant_id=$1 AND task_deleted_at IS NULL
        AND payload->>'studio'='true' AND coalesce(payload->>'direct','false')<>'true'
        AND status NOT IN ('cancelled','canceled','draft')
        AND created_at >= date_trunc('day',now(),'Asia/Taipei')
        AND created_at < date_trunc('day',now(),'Asia/Taipei') + interval '24 hours'
        GROUP BY 1)
        SELECT jsonb_build_object('counts',coalesce((SELECT jsonb_object_agg(account,total) FROM daily WHERE account IS NOT NULL),'{}'),
        'creators',coalesce((SELECT jsonb_agg(c.id) FROM eligible_app_creators c JOIN creator_tokens t ON t.creator_id=c.id
          WHERE c.tenant_id=$1 AND c.status='authorized' AND (t.access_token_expires_at>now() OR t.refresh_token_expires_at IS NULL OR t.refresh_token_expires_at>now())),'[]'))")
        .bind(u.tenant_id).fetch_one(&s.pool).await?;
    Ok(ok(counts))
}

pub async fn list(State(s): State<AppState>, u: AuthUser) -> Output {
    let rows:Vec<(Value,Uuid,Option<Uuid>)>=sqlx::query_as("SELECT jsonb_build_object('id',p.id,'name',p.name,'description',p.description,
        'bindings',coalesce((SELECT jsonb_agg(jsonb_build_object('account',coalesce(c.creator_id,c.business_id),'primary',c.is_default))
        FROM studio_cast c WHERE c.person_id=p.id),'[]')),p.portrait,p.voice
        FROM studio_people p WHERE p.tenant_id=$1 ORDER BY p.updated_at DESC,p.id")
        .bind(u.tenant_id).fetch_all(&s.pool).await?;
    let mut people = Vec::new();
    for (mut item, image, audio) in rows {
        item["portrait"] = json!(materials::object_link(&s, u.tenant_id, image).await?.0);
        if let Some(id) = audio {
            item["voice"] = json!(materials::object_link(&s, u.tenant_id, id).await?.0);
        }
        people.push(item);
    }
    Ok(ok(people))
}

#[derive(Deserialize)]
struct Binding {
    account: Uuid,
    primary: bool,
}
#[derive(Deserialize)]
struct Person {
    id: Option<Uuid>,
    name: String,
    description: String,
    bindings: Vec<Binding>,
    #[serde(default)]
    remove_voice: bool,
}
fn image_type(bytes: &Bytes) -> ApiResult<&'static str> {
    match pictures::mime(bytes)? {
        "image/gif" => Err(ApiError::bad("三视图请使用 PNG、JPEG 或 WebP")),
        mime => Ok(mime),
    }
}
pub async fn save(State(s): State<AppState>, u: AuthUser, mut form: Multipart) -> Output {
    let tenant = u.tenant_id;
    let mut person = None;
    let mut portrait = None;
    let mut voice = None;
    while let Some(field) = form
        .next_field()
        .await
        .map_err(|_| ApiError::bad("无法读取人物素材"))?
    {
        let name = field.name().unwrap_or_default().to_owned();
        let bytes = field
            .bytes()
            .await
            .map_err(|_| ApiError::bad("素材读取失败"))?;
        match name.as_str() {
            "metadata" => {
                person = Some(
                    serde_json::from_slice::<Person>(&bytes)
                        .map_err(|_| ApiError::bad("人物资料无效"))?,
                )
            }
            "portrait" if bytes.len() <= 20 * 1024 * 1024 => {
                portrait = Some((image_type(&bytes)?, bytes))
            }
            "voice" if bytes.len() <= 10 * 1024 * 1024 => {
                let mime = ["audio/mpeg", "audio/wav"]
                    .into_iter()
                    .find(|m| studio::valid_media_header(m, &bytes))
                    .ok_or_else(|| ApiError::bad("音色请使用 MP3 或 WAV"))?;
                voice = Some((mime, bytes));
            }
            _ => return Err(ApiError::bad("三视图上限 20 MB，音色上限 10 MB")),
        }
    }
    let p = person.ok_or_else(|| ApiError::bad("缺少人物资料"))?;
    if p.name.trim().is_empty()
        || p.name.chars().count() > 60
        || p.description.trim().is_empty()
        || p.description.chars().count() > 1000
    {
        return Err(ApiError::bad("请填写人物名称与描述（最多 60、1000 字）"));
    }
    let portrait = match portrait {
        Some((mime, bytes)) => Some(media_store::store(&s, tenant, mime, bytes).await?),
        None => None,
    };
    let voice = match voice {
        Some((mime, bytes)) => Some(media_store::store(&s, tenant, mime, bytes).await?),
        None => None,
    };
    let mut tx = s.pool.begin().await?;
    // Serialize changes to defaults across different people bound to the same account.
    sqlx::query("SELECT id FROM tenants WHERE id=$1 FOR UPDATE")
        .bind(tenant)
        .execute(&mut *tx)
        .await?;
    let id = if let Some(id) = p.id {
        let updated=sqlx::query("UPDATE studio_people SET name=$3,description=$4,portrait=coalesce($5,portrait),
            voice=CASE WHEN $7 THEN NULL ELSE coalesce($6,voice) END, updated_at=now() WHERE tenant_id=$1 AND id=$2")
            .bind(tenant).bind(id).bind(p.name.trim()).bind(p.description.trim()).bind(portrait).bind(voice).bind(p.remove_voice).execute(&mut *tx).await?;
        if updated.rows_affected() == 0 {
            return Err(ApiError::not_found("人物不存在"));
        }
        sqlx::query("DELETE FROM studio_cast WHERE person_id=$1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        id
    } else {
        sqlx::query_scalar("INSERT INTO studio_people(tenant_id,name,description,portrait,voice) VALUES($1,$2,$3,$4,$5) RETURNING id")
            .bind(tenant).bind(p.name.trim()).bind(p.description.trim()).bind(portrait.ok_or_else(||ApiError::bad("请上传或生成人物三视图"))?).bind(voice).fetch_one(&mut *tx).await?
    };
    for binding in p.bindings {
        if binding.primary {
            sqlx::query("UPDATE studio_cast SET is_default=false WHERE tenant_id=$1 AND (creator_id=$2 OR business_id=$2) AND is_default")
                .bind(tenant).bind(binding.account).execute(&mut *tx).await?;
        }
        let result=sqlx::query("INSERT INTO studio_cast(tenant_id,person_id,creator_id,business_id,is_default)
            SELECT $1::uuid,$2::uuid,id,NULL::uuid,$4::boolean FROM creators WHERE tenant_id=$1 AND id=$3
            UNION ALL SELECT $1::uuid,$2::uuid,NULL::uuid,id,$4::boolean FROM business_accounts WHERE tenant_id=$1 AND id=$3 ON CONFLICT DO NOTHING")
            .bind(tenant).bind(id).bind(binding.account).bind(binding.primary).execute(&mut *tx).await?;
        if result.rows_affected() != 1 {
            return Err(ApiError::bad("账号不存在或重复绑定"));
        }
    }
    tx.commit().await?;
    Ok(ok(json!({"id":id})))
}

pub async fn remove(State(s): State<AppState>, u: AuthUser, Path(id): Path<Uuid>) -> Output {
    sqlx::query("DELETE FROM studio_people WHERE tenant_id=$1 AND id=$2")
        .bind(u.tenant_id)
        .bind(id)
        .execute(&s.pool)
        .await?;
    Ok(ok(json!({})))
}

#[derive(Deserialize)]
pub struct Portrait {
    description: String,
    photo: Option<String>,
}
pub async fn portrait(
    State(s): State<AppState>,
    u: AuthUser,
    Json(input): Json<Portrait>,
) -> Output {
    let settings = ai::load_settings(&s, u.tenant_id).await?;
    if input.description.trim().is_empty() || input.description.chars().count() > 1000 {
        return Err(ApiError::bad("请填写人物描述"));
    }
    let mut content = vec![
        json!({"type":"input_text","text":format!("制作一张横版人物三视图，按从左到右排列同一位成年模特全身正面、侧面、背面，统一比例、服装、发型和五官，纯色摄影棚背景，自然站姿，不添加文字或水印。人物描述：{}",input.description)}),
    ];
    if let Some(photo) = input.photo {
        let (_, b64) = photo
            .split_once(";base64,")
            .ok_or_else(|| ApiError::bad("照片格式错误"))?;
        let bytes = Bytes::from(
            STANDARD
                .decode(b64)
                .map_err(|_| ApiError::bad("照片编码错误"))?,
        );
        let mime = image_type(&bytes)?;
        content.push(json!({"type":"input_image","image_url":format!("data:{mime};base64,{b64}")}));
    }
    let base = ai::gateway_base(&settings)?;
    let body = json!({"model":settings.image_model,"background":true,"input":[{"role":"user","content":content}],
        "tools":[{"type":"image_generation","size":"1536x1024"}],"tool_choice":{"type":"image_generation"}});
    let response = s
        .http
        .post(format!("{base}/v1/responses"))
        .bearer_auth(&settings.api_key)
        .json(&body)
        .timeout(Duration::from_secs(120))
        .send()
        .await
        .map_err(|_| ApiError::bad("图片网关未响应"))?;
    let mut data = ai::gateway_json(response, &settings.api_key).await?;
    let task = ai::extract_task_id(&data);
    for _ in 0..60 {
        if pictures::image_result(&data).is_some() {
            break;
        }
        if matches!(
            data["status"].as_str(),
            Some("failed" | "incomplete" | "cancelled")
        ) {
            return Err(ApiError::bad(
                ai::gateway_message(&data, &settings.api_key)
                    .unwrap_or_else(|| "三视图生成失败".into()),
            ));
        }
        let Some(ref id) = task else { break };
        tokio::time::sleep(Duration::from_secs(3)).await;
        let (status, body) = ai::poll_task(&s, &settings, "image", id).await?;
        data = body;
        if status == "failed" {
            return Err(ApiError::bad("三视图生成失败，请检查照片和描述"));
        }
    }
    let bytes = pictures::generated_bytes(&data).await?;
    Ok(ok(
        json!({"url":format!("data:{};base64,{}",image_type(&bytes)?,STANDARD.encode(bytes))}),
    ))
}

#[derive(Deserialize)]
pub struct Voice {
    voice: String,
    description: String,
}
pub async fn voice(State(s): State<AppState>, u: AuthUser, Json(input): Json<Voice>) -> Output {
    if !matches!(
        input.voice.as_str(),
        "alloy" | "nova" | "onyx" | "shimmer" | "echo"
    ) || input.description.chars().count() > 1000
    {
        return Err(ApiError::bad("音色参数无效"));
    }
    let settings = ai::load_settings(&s, u.tenant_id).await?;
    let base = ai::gateway_base(&settings)?;
    let mut response=s.http.post(format!("{base}/v1/audio/speech")).bearer_auth(&settings.api_key)
        .json(&json!({"model":"gpt-4o-mini-tts","voice":input.voice,"instructions":format!("根据以下人物设定匹配自然的语速与语气：{}",input.description),
        "input":"Hey, let me show you something I really love. Take a closer look at these details!","response_format":"mp3"}))
        .timeout(Duration::from_secs(60)).send().await.map_err(|_|ApiError::bad("音色网关未响应"))?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| ApiError::bad("音色读取失败"))?
    {
        if bytes.len() + chunk.len() > 10 * 1024 * 1024 {
            return Err(ApiError::bad("音色超过 10 MB"));
        }
        bytes.extend_from_slice(&chunk);
    }
    if !studio::valid_media_header("audio/mpeg", &bytes) {
        return Err(ApiError::bad("网关未返回 MP3，请检查语音模型或上传音色"));
    }
    Ok(ok(
        json!({"url":format!("data:audio/mpeg;base64,{}",STANDARD.encode(bytes))}),
    ))
}
