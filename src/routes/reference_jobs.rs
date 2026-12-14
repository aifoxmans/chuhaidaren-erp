use super::{materials, reference_resolver, studio};
use crate::{
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    media_store, AppState,
};
use axum::{
    body::Bytes,
    extract::{Path, Query, State},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{path::PathBuf, process::Stdio, time::Duration};
use tokio::process::Command;
use tokio::io::{AsyncRead, AsyncReadExt};
use uuid::Uuid;

const MAX_SOURCE: usize = 100 * 1024 * 1024;
const MAX_RESULT: usize = 40 * 1024 * 1024;

pub fn enabled() -> bool {
    std::env::var("REFERENCE_PROCESSING_ENABLED").as_deref() == Ok("true")
}
fn require_enabled() -> ApiResult<()> {
    if !enabled() {
        return Err(ApiError::new(axum::http::StatusCode::SERVICE_UNAVAILABLE,
            "参考素材处理已暂停，已有任务与素材已保留，请稍后重试"));
    }
    Ok(())
}
fn availability(row: &mut Value) {
    row["processing_paused"] = json!(!enabled() && row["status"] != "succeeded");
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Input {
    pub cap: f64,
    pub url: Option<String>,
    pub page: Option<String>,
    pub video_id: Option<String>,
    pub shop_id: Option<Uuid>,
    pub object_id: Option<Uuid>,
    #[serde(default)]
    pub title: String,
}
impl Input {
    fn validate(&self) -> ApiResult<()> {
        if !self.cap.is_finite()
            || !(0.1..=600.).contains(&self.cap)
            || self.title.chars().count() > 500
            || self.url.iter().chain(&self.page).any(|v| v.len() > 8192)
            || self.video_id.as_ref().is_some_and(|v| {
                !(15..=25).contains(&v.len()) || !v.bytes().all(|b| b.is_ascii_digit())
            })
        {
            return Err(ApiError::bad("参考视频参数无效"));
        }
        Ok(())
    }
}

pub async fn create(
    State(s): State<AppState>,
    u: AuthUser,
    Json(input): Json<Input>,
) -> ApiResult<Json<Value>> {
    require_enabled()?;
    input.validate()?;
    if input.object_id.is_none()
        && input.url.is_none()
        && input.page.is_none()
        && input.video_id.is_none()
    {
        return Err(ApiError::bad("请选择参考视频或填写原片直链"));
    }
    if let Some(id) = input.object_id {
        owned(&s, u.tenant_id, id).await?;
        let existing:Option<Uuid>=sqlx::query_scalar("SELECT id FROM reference_jobs WHERE tenant_id=$1 AND result_object=$2 AND status='succeeded' AND (input->>'cap')::float8=$3 ORDER BY created_at LIMIT 1")
            .bind(u.tenant_id).bind(id).bind(input.cap).fetch_optional(&s.pool).await?;
        if let Some(job) = existing {
            return get(State(s), u, Path(job)).await;
        }
    }
    let key = format!(
        "{:x}",
        Sha256::digest(
            serde_json::to_vec(&json!([
                input.cap,
                input.url,
                input.page,
                input.video_id,
                input.shop_id,
                input.object_id
            ]))
            .unwrap()
        )
    );
    let id = enqueue(&s, u.tenant_id, &key, input, None).await?;
    get(State(s), u, Path(id)).await
}

#[derive(Deserialize)]
pub struct Upload {
    cap: f64,
    id: Uuid,
}
pub async fn upload(
    State(s): State<AppState>,
    u: AuthUser,
    Query(q): Query<Upload>,
    bytes: Bytes,
) -> ApiResult<Json<Value>> {
    require_enabled()?;
    if bytes.is_empty() || bytes.len() > MAX_SOURCE {
        return Err(ApiError::bad("原片大小须在 100 MiB 以内"));
    }
    studio::video_type(&bytes)?;
    let input = Input {
        cap: q.cap,
        url: None,
        page: None,
        video_id: None,
        shop_id: None,
        object_id: None,
        title: "上传原片".into(),
    };
    input.validate()?;
    let id = enqueue(
        &s,
        u.tenant_id,
        &format!("upload:{}:{}", q.id, q.cap),
        input,
        Some(bytes.to_vec()),
    )
    .await?;
    get(State(s), u, Path(id)).await
}
async fn enqueue(
    s: &AppState,
    tenant: Uuid,
    key: &str,
    input: Input,
    upload: Option<Vec<u8>>,
) -> ApiResult<Uuid> {
    // A retry of a disconnected HTTP request attaches to the same durable job.
    Ok(sqlx::query_scalar(
        "INSERT INTO reference_jobs(tenant_id,cache_key,input,upload) VALUES($1,$2,$3,$4)
        ON CONFLICT(tenant_id,cache_key) DO UPDATE SET cache_key=excluded.cache_key RETURNING id",
    )
    .bind(tenant)
    .bind(key)
    .bind(json!(input))
    .bind(upload)
    .fetch_one(&s.pool)
    .await?)
}
async fn owned(s: &AppState, tenant: Uuid, id: Uuid) -> ApiResult<()> {
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM media_objects WHERE id=$1 AND tenant_id=$2 AND committed)",
    )
    .bind(id)
    .bind(tenant)
    .fetch_one(&s.pool)
    .await?;
    if !exists {
        return Err(ApiError::not_found("参考视频不存在"));
    }
    Ok(())
}
const FIELDS: &str = "id,status,stage,progress,downloaded,total_bytes,error,input->>'title' AS title,input->'cap' AS cap,result_object,created_at,updated_at";
pub async fn list(State(s): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let query=format!("SELECT to_jsonb(t) FROM (SELECT {FIELDS} FROM reference_jobs WHERE tenant_id=$1 ORDER BY updated_at DESC LIMIT 20) t");
    let mut rows: Vec<Value> = sqlx::query_scalar(&query)
        .bind(u.tenant_id)
        .fetch_all(&s.pool)
        .await?;
    rows.iter_mut().for_each(availability);
    Ok(ok(rows))
}
pub async fn get(
    State(s): State<AppState>,
    u: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let query=format!("SELECT to_jsonb(t) FROM (SELECT {FIELDS} FROM reference_jobs WHERE tenant_id=$1 AND id=$2) t");
    let mut row: Value = sqlx::query_scalar(&query)
        .bind(u.tenant_id)
        .bind(id)
        .fetch_optional(&s.pool)
        .await?
        .ok_or_else(|| ApiError::not_found("素材任务不存在"))?;
    if row["status"] == "succeeded" {
        let object = serde_json::from_value::<Uuid>(row["result_object"].clone())
            .map_err(|_| ApiError::internal("素材结果缺失"))?;
        let result = super::reference_media::metadata(State(s), u, Path(object)).await?;
        row["result"] = result.0["data"].clone();
    }
    availability(&mut row);
    Ok(ok(row))
}
pub async fn retry(
    State(s): State<AppState>,
    u: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    require_enabled()?;
    sqlx::query("UPDATE reference_jobs SET status='queued',stage='queued',progress=0,error=NULL,attempts=0,updated_at=now()
        WHERE tenant_id=$1 AND id=$2 AND status='failed'")
        .bind(u.tenant_id).bind(id).execute(&s.pool).await?;
    get(State(s), u, Path(id)).await
}

struct Job {
    id: Uuid,
    tenant: Uuid,
    lease: Uuid,
    input: Input,
}
impl Job {
    async fn progress(
        &self,
        s: &AppState,
        stage: &str,
        progress: i32,
        bytes: i64,
        total: Option<i64>,
    ) -> ApiResult<()> {
        let n=sqlx::query("UPDATE reference_jobs SET stage=$3,progress=$4,downloaded=$5,total_bytes=$6,updated_at=now() WHERE id=$1 AND lease=$2 AND status='running'")
            .bind(self.id).bind(self.lease).bind(stage).bind(progress).bind(bytes).bind(total).execute(&s.pool).await?.rows_affected();
        if n == 0 {
            return Err(ApiError::bad("素材任务已被重新接管"));
        }
        Ok(())
    }
}

// Paths are generated internally. Each attempt owns its files and child processes.
struct Scratch(PathBuf);
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
fn io_error(_: std::io::Error) -> ApiError {
    ApiError::internal("素材处理临时文件读写失败")
}
async fn command(program: &str, args: &[String]) -> ApiResult<Vec<u8>> {
    let mut command = Command::new(program);
    // These options precede -i, bounding the decoder as well as the encoder.
    command.args(["-hide_banner", "-threads", "1", "-max_alloc", "67108864"]);
    if program == "ffmpeg" {
        command.args(["-filter_threads", "1", "-filter_complex_threads", "1"]);
    }
    let mut child = command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| ApiError::internal("视频处理程序不可用，请检查服务镜像"))?;
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let (status, stdout, stderr) = tokio::time::timeout(Duration::from_secs(180), async {
        tokio::try_join!(child.wait(), output_tail(stdout, 65536), output_tail(stderr, 16384))
    })
        .await
        .map_err(|_| ApiError::bad("视频处理超时，任务已停止，请缩短原片后重试"))?
        .map_err(|_| ApiError::internal("视频处理程序不可用，请检查服务镜像"))?;
    if !status.success() {
        #[cfg(unix)]
        let killed = {
            use std::os::unix::process::ExitStatusExt;
            status.signal() == Some(9)
        };
        #[cfg(not(unix))]
        let killed = false;
        let (reason, message) = processing_failure(killed, &stderr);
        // Do not log raw FFmpeg output: it can contain paths and source metadata.
        tracing::warn!(program, code=status.code(), reason, "reference media process failed");
        return Err(ApiError::bad(message));
    }
    Ok(stdout)
}

async fn output_tail(mut stream: impl AsyncRead + Unpin, limit: usize) -> std::io::Result<Vec<u8>> {
    let mut tail = Vec::with_capacity(limit + 4096);
    let mut buffer = [0; 4096];
    loop {
        let count = stream.read(&mut buffer).await?;
        if count == 0 { return Ok(tail); }
        tail.extend_from_slice(&buffer[..count]);
        if tail.len() > limit { tail.drain(..tail.len() - limit); }
    }
}

fn processing_failure(killed: bool, stderr: &[u8]) -> (&'static str, &'static str) {
    let text = String::from_utf8_lossy(stderr).to_ascii_lowercase();
    if killed || text.contains("cannot allocate memory") || text.contains("out of memory") {
        ("resource_limit", "视频处理进程因资源不足或被系统终止而停止，请重试或使用较低分辨率原片")
    } else if text.contains("no space left on device") {
        ("scratch_full", "视频处理临时空间不足，请使用体积较小的原片")
    } else if text.contains("pthread_create") || text.contains("resource temporarily unavailable") {
        ("process_limit", "视频处理资源暂时不足，请稍后重试")
    } else if text.contains("invalid data found") || text.contains("moov atom not found") {
        ("invalid_media", "视频内容损坏或不完整，请重新上传有效的 MP4、MOV 或 WebM 原片")
    } else {
        ("processing_failed", "视频裁剪或压缩未完成，请重试；若仍失败，请更换原片并联系管理员检查处理服务")
    }
}
#[derive(Debug)]
struct Info {
    duration: f64,
    width: i32,
    height: i32,
    audio: bool,
}
fn video_info(value: &Value) -> ApiResult<Info> {
    let streams = value["streams"]
        .as_array()
        .ok_or_else(|| ApiError::bad("视频轨道缺失"))?;
    let v = streams
        .iter()
        .find(|v| v["codec_type"] == "video")
        .ok_or_else(|| ApiError::bad("视频轨道缺失"))?;
    let duration = value["format"]["duration"]
        .as_str()
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.);
    let width = v["width"].as_i64().unwrap_or(0) as i32;
    let height = v["height"].as_i64().unwrap_or(0) as i32;
    if !duration.is_finite() || duration <= 0. || width <= 0 || height <= 0 {
        return Err(ApiError::bad("视频时长或画面无效"));
    }
    if duration > 600. || width > 4096 || height > 4096 || i64::from(width) * i64::from(height) > 3840 * 2160 {
        return Err(ApiError::bad("原片须在 10 分钟、4K 画面以内，请先压缩原片"));
    }
    Ok(Info {
        duration,
        width,
        height,
        audio: streams.iter().any(|s| s["codec_type"] == "audio"),
    })
}
async fn probe(path: &std::path::Path) -> ApiResult<Info> {
    let out = command(
        "ffprobe",
        &[
            "-v",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-show_entries",
            "format=duration:stream=codec_type,width,height",
            "-of",
            "json",
        ]
        .map(str::to_owned)
        .into_iter()
        .chain([path.to_string_lossy().into_owned()])
        .collect::<Vec<_>>(),
    )
    .await?;
    video_info(&serde_json::from_slice(&out).map_err(|_| ApiError::bad("视频元数据无效"))?)
}

async fn download(s: &AppState, j: &Job, raw: &str, path: &std::path::Path) -> ApiResult<()> {
    super::reference_download::download(raw, path, MAX_SOURCE as u64, |url| super::reference_egress::request(s, url), |p| async move {
        j.progress(s, if p.reconnecting { "download_retry" } else { "download" },
            p.total.filter(|n| *n > 0).map(|n| 10 + (p.downloaded * 30 / n).min(30) as i32).unwrap_or(10),
            p.downloaded as i64, p.total.map(|n| n as i64)).await
    }).await
}

async fn source(s: &AppState, j: &Job, path: &std::path::Path) -> ApiResult<()> {
    let (saved, upload): (Option<Uuid>, Option<Vec<u8>>) =
        sqlx::query_as("SELECT source_object,upload FROM reference_jobs WHERE id=$1")
            .bind(j.id)
            .fetch_one(&s.pool)
            .await?;
    if let Some(data) = upload {
        tokio::fs::write(path, data).await.map_err(io_error)?;
        return Ok(());
    }
    if let Some(id) = saved.or(j.input.object_id) {
        owned(s, j.tenant, id).await?;
        // A new model duration reuses the full original, not a previously shortened clip.
        let original:Option<Uuid>=sqlx::query_scalar("SELECT source_object FROM reference_jobs WHERE tenant_id=$1 AND result_object=$2 AND source_object IS NOT NULL ORDER BY created_at LIMIT 1")
            .bind(j.tenant).bind(id).fetch_optional(&s.pool).await?;
        let data = media_store::read(s, original.unwrap_or(id)).await?;
        tokio::fs::write(path, data).await.map_err(io_error)?;
        return Ok(());
    }
    if let Some(url) = &j.input.url {
        return download(s, j, url, path).await;
    }
    let page = j.input.page.clone().or_else(|| {
        j.input
            .video_id
            .as_ref()
            .map(|id| format!("https://www.tiktok.com/player/v1/{id}"))
    });
    let mut failure = ApiError::bad("未取得原片，请配置原片提取账号或补充视频文件");
    if let Some(page) = page {
        match reference_resolver::resolve_for(s, j.tenant, &page).await {
            Ok(Some(url)) => match download(s, j, &url, path).await {
                Ok(()) => return Ok(()),
                Err(e) => failure = e,
            },
            Err(e) => failure = e,
            _ => {}
        }
    }
    if let Some(video) = &j.input.video_id {
        if let Some(shop) = j.input.shop_id {
            if let Ok(media) = super::analytics::reference_media_for(s, j.tenant, shop, video).await
            {
                if let Some(url) = media[video]["play_url"].as_str() {
                    if download(s, j, url, path).await.is_ok() {
                        return Ok(());
                    }
                }
            }
        }
        let local:Option<(Option<Uuid>,Option<Vec<u8>>)>=sqlx::query_as("SELECT m.object_id,m.media FROM content_posts p JOIN content_video_media m ON m.post_id=p.id WHERE p.tenant_id=$1 AND p.tiktok_video_id=$2 ORDER BY p.created_at DESC LIMIT 1")
            .bind(j.tenant).bind(video).fetch_optional(&s.pool).await?;
        if let Some((object, legacy)) = local {
            let data = match object {
                Some(id) => media_store::read(s, id).await?,
                None => legacy.unwrap_or_default(),
            };
            if !data.is_empty() {
                tokio::fs::write(path, data).await.map_err(io_error)?;
                return Ok(());
            }
        }
        let remote:Option<String>=sqlx::query_scalar("SELECT payload->>'source_url' FROM content_posts WHERE tenant_id=$1 AND tiktok_video_id=$2 AND payload->>'source_url' IS NOT NULL
            UNION ALL SELECT video_url FROM business_posts p JOIN business_accounts a ON a.id=p.account_id WHERE a.tenant_id=$1 AND p.status='PUBLISH_COMPLETE' AND p.kind='video' AND p.post_ids ? $2 AND video_url IS NOT NULL LIMIT 1")
            .bind(j.tenant).bind(video).fetch_optional(&s.pool).await?;
        if let Some(url) = remote {
            if let Some(id) = materials::linked_video(s, j.tenant, &url, 0).await? {
                tokio::fs::write(path, media_store::read(s, id).await?)
                    .await
                    .map_err(io_error)?;
                return Ok(());
            }
            return download(s, j, &url, path).await;
        }
    }
    Err(failure)
}

async fn process(s: &AppState, j: &Job) -> ApiResult<Uuid> {
    let temp = Scratch(std::env::temp_dir().join(format!("erp-reference-{}", j.lease)));
    tokio::fs::create_dir(&temp.0).await.map_err(io_error)?;
    let original = temp.0.join("source");
    j.progress(s, "download", 5, 0, None).await?;
    source(s, j, &original).await?;
    j.progress(s, "inspect", 42, 0, None).await?;
    let info = probe(&original).await?;
    let bytes = tokio::fs::read(&original).await.map_err(io_error)?;
    let mime = studio::video_type(&bytes)?;
    if bytes.len() > MAX_SOURCE {
        return Err(ApiError::bad("原片超过 100 MiB"));
    }
    j.progress(s, "source_store", 46, 0, None).await?;
    let source_id = media_store::store(s, j.tenant, mime, bytes.into()).await?;
    sqlx::query("UPDATE reference_jobs SET source_object=$3,upload=NULL WHERE id=$1 AND lease=$2")
        .bind(j.id)
        .bind(j.lease)
        .bind(source_id)
        .execute(&s.pool)
        .await?;
    j.progress(s, "transcode", 50, 0, None).await?;
    let output = temp.0.join("clip.mp4");
    let size = tokio::fs::metadata(&original)
        .await
        .map_err(io_error)?
        .len();
    let mut result = original.clone();
    if info.duration > j.input.cap || size > MAX_RESULT as u64 {
        let seconds = info.duration.min(j.input.cap) - 0.06;
        let rate =
            ((MAX_RESULT as f64 * 8. / seconds / 1000. * 0.80 - 128.) as i64).clamp(64, 8000);
        let mut args = vec![
            "-v".into(),
            "error".into(),
            "-nostdin".into(),
            "-y".into(),
            "-protocol_whitelist".into(),
            "file,pipe".into(),
            "-i".into(),
            original.to_string_lossy().into_owned(),
        ];
        args.extend(["-t",&seconds.max(0.04).to_string(),"-map","0:v:0","-map","0:a:0?"].map(str::to_owned));
        args.extend(serde_json::from_str::<Vec<String>>(include_str!("reference_transcode.json")).expect("embedded transcode options"));
        args.extend(["-b:v",&format!("{rate}k"),"-maxrate",&format!("{rate}k"),"-bufsize",&format!("{}k",rate*2),"-c:a","aac","-b:a","96k","-movflags","+faststart"].map(str::to_owned));
        args.push(output.to_string_lossy().into_owned());
        // Container and audio timestamps can exceed -t by a few frames.
        // Measure the actual result and compensate before submitting upstream.
        let time_index=args.iter().position(|a|a=="-t").unwrap()+1;
        let mut duration=seconds.max(0.04);
        for _ in 0..3 {
            args[time_index]=duration.to_string();
            command("ffmpeg", &args).await?;
            let measured=probe(&output).await?;
            if measured.duration<=j.input.cap {break;}
            duration=(duration-(measured.duration-j.input.cap)-0.05).max(0.04);
        }
        result = output;
    }
    let final_info = probe(&result).await?;
    let result_size = tokio::fs::metadata(&result).await.map_err(io_error)?.len();
    if result_size > MAX_RESULT as u64
        || final_info.duration > j.input.cap
        || (info.audio && !final_info.audio)
    {
        return Err(ApiError::bad("处理结果未满足模型时长、大小或音轨要求"));
    }
    j.progress(s, "frames", 75, 0, None).await?;
    let count = ((info.duration * 3.).ceil() as usize).clamp(4, 64);
    let cols = (count as f64).sqrt().ceil() as usize;
    let rows = count.div_ceil(cols);
    let sheet = temp.0.join("sheet.jpg");
    let (w,h)=if info.height>info.width {(168,256)}else{(288,162)};
    let filter=format!("fps={:.8},scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{}:(ow-iw)/2:0:black,drawtext=text='%{{pts\\:hms}}':fontcolor=white:fontsize=14:x=6:y={},tile={cols}x{rows}",count as f64/info.duration,h+22,h+4);
    let args = [
        "-v",
        "error",
        "-nostdin",
        "-y",
        "-protocol_whitelist",
        "file,pipe",
        "-i",
        original.to_str().unwrap(),
        "-vf",
        &filter,
        "-frames:v",
        "1",
        "-threads",
        "1",
        "-q:v",
        "3",
        sheet.to_str().unwrap(),
    ]
    .map(str::to_owned);
    command("ffmpeg", &args).await?;
    j.progress(s, "store", 90, 0, None).await?;
    // Avoid retaining the whole compressed video while decoding the storyboard.
    let bytes = tokio::fs::read(&result).await.map_err(io_error)?;
    let mime = studio::video_type(&bytes)?;
    let object = media_store::store(s, j.tenant, mime, bytes.into()).await?;
    sqlx::query("INSERT INTO studio_reference_videos(object_id,duration_seconds,width,height,has_audio) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING")
        .bind(object).bind(final_info.duration).bind(final_info.width).bind(final_info.height).bind(final_info.audio).execute(&s.pool).await?;
    let sheet_id = media_store::store(
        s,
        j.tenant,
        "image/jpeg",
        tokio::fs::read(sheet).await.map_err(io_error)?.into(),
    )
    .await?;
    sqlx::query("INSERT INTO studio_boards(tenant_id,source_id,sheet,duration) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING")
        .bind(j.tenant).bind(object).bind(sheet_id).bind(info.duration).execute(&s.pool).await?;
    Ok(object)
}

async fn next(s: &AppState) -> ApiResult<bool> {
    let lease = Uuid::new_v4();
    let row:Option<(Uuid,Uuid,Value)>=sqlx::query_as("UPDATE reference_jobs SET status='running',stage='download',lease=$1,lease_until=now()+interval '16 minutes',attempts=attempts+1,updated_at=now()
        WHERE id=(SELECT id FROM reference_jobs WHERE status='queued' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING id,tenant_id,input")
        .bind(lease).fetch_optional(&s.pool).await?;
    let Some((id, tenant, input)) = row else {
        return Ok(false);
    };
    let result = match serde_json::from_value::<Input>(input) {
        Ok(input) => tokio::time::timeout(
            Duration::from_secs(900),
            process(
                s,
                &Job {
                    id,
                    tenant,
                    lease,
                    input,
                },
            ),
        )
        .await
        .unwrap_or_else(|_| Err(ApiError::bad("素材处理超时，可在任务列表重试"))),
        Err(_) => Err(ApiError::bad("素材任务参数无效")),
    };
    match result {
        Ok(object) => {
            sqlx::query("UPDATE reference_jobs SET status='succeeded',stage='done',progress=100,result_object=$3,upload=NULL,error=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 AND lease=$2 AND status='running'")
            .bind(id).bind(lease).bind(object).execute(&s.pool).await?;
        }
        Err(e) => {
            let message = if e.status.is_server_error() {
                "服务暂时无法处理素材，请检查存储或视频处理服务后重试".to_owned()
            } else {
                e.msg
            };
            sqlx::query("UPDATE reference_jobs SET status='failed',error=$3,lease_until=NULL,updated_at=now() WHERE id=$1 AND lease=$2 AND status='running'")
            .bind(id).bind(lease).bind(message).execute(&s.pool).await?;
        }
    }
    Ok(true)
}
pub async fn run_worker(s: AppState) -> ApiResult<()> {
    require_enabled()?;
    loop {
        // A crashed/OOM-killed attempt must never create a restart/retry loop.
        sqlx::query("UPDATE reference_jobs SET status='failed',error='处理服务中断，任务已停止，请手动重试',lease=NULL,lease_until=NULL,updated_at=now() WHERE status='running' AND lease_until<now()")
            .execute(&s.pool).await?;
        if !matches!(next(&s).await, Ok(true)) {
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn process_output_is_drained_with_bounded_memory() {
        let input = vec![b'x'; 100_000];
        let mut input = &input[..];
        assert_eq!(output_tail(&mut input, 16384).await.unwrap().len(), 16384);
        assert_eq!(output_tail(&b"first final"[..], 5).await.unwrap(), b"final");
    }
    #[test]
    fn resource_failures_are_not_reported_as_bad_video_formats() {
        for text in ["Cannot allocate memory", "Out of memory"] {
            assert_eq!(processing_failure(false, text.as_bytes()).0, "resource_limit");
        }
        assert_eq!(processing_failure(true, b"").0, "resource_limit");
        assert_eq!(processing_failure(false, b"No space left on device").0, "scratch_full");
        assert_eq!(processing_failure(false, b"moov atom not found").0, "invalid_media");
        let (_, message) = processing_failure(false, b"failed at /private/path?token=secret");
        assert!(!message.contains("private") && !message.contains("secret"));
    }
    #[test]
    fn reject_missing_video_and_invalid_duration() {
        assert!(
            video_info(&json!({"streams":[{"codec_type":"audio"}],"format":{"duration":"2"}}))
                .is_err()
        );
        assert!(video_info(&json!({"streams":[{"codec_type":"video","width":10,"height":10}],"format":{"duration":"NaN"}})).is_err());
        let v=video_info(&json!({"streams":[{"codec_type":"video","width":1080,"height":1920},{"codec_type":"audio"}],"format":{"duration":"20.4"}})).unwrap();
        assert_eq!(v.duration, 20.4);
        assert!(v.audio);
    }
    #[test]
    fn reject_unbounded_decoding_work() {
        for (width, height, duration) in [(7680, 4320, "5"), (1920, 1080, "601")] {
            assert!(video_info(&json!({"streams":[{"codec_type":"video","width":width,"height":height}],"format":{"duration":duration}})).is_err());
        }
    }
}
