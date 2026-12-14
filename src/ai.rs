//! AI gateway (OverseasAPI, docs.aiid.edu.kg) integration: per-tenant
//! settings with an encrypted API key, a chat-completions client, and
//! async image/video task submission + polling.
//!
//! API key storage: the key is encrypted with an HMAC-SHA256 based
//! encrypt-then-MAC construction keyed from the server JWT secret, so the
//! database never holds the plaintext key and the API only ever returns a
//! masked form.

use crate::{error::ApiError, AppState};
use anyhow::{Context, Result};
use hmac::{Hmac, Mac};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Clone)]
pub struct AiSettings {
    pub base_url: String,
    pub api_key: String, // decrypted, in-memory only
    pub text_model: String,
    pub image_model: String,
    pub video_model: String,
    pub budget_monthly: Option<f64>,
}

fn hmac(key: &[u8], msg: &[u8]) -> Vec<u8> {
    let mut mac = HmacSha256::new_from_slice(key).expect("hmac key");
    mac.update(msg);
    mac.finalize().into_bytes().to_vec()
}

fn enc_keys(jwt_secret: &str) -> (Vec<u8>, Vec<u8>) {
    let mut h = Sha256::new();
    h.update(jwt_secret.as_bytes());
    h.update(b"ai-key-enc-master");
    let master = h.finalize().to_vec();
    (hmac(&master, b"enc"), hmac(&master, b"mac"))
}

/// Encrypt a plaintext API key -> hex(nonce || tag || ciphertext).
pub fn encrypt_key(jwt_secret: &str, plaintext: &str) -> String {
    if plaintext.is_empty() {
        return String::new();
    }
    let (enc_key, mac_key) = enc_keys(jwt_secret);
    let nonce = Uuid::new_v4().as_bytes().to_vec();
    let pt = plaintext.as_bytes();
    let mut ct = Vec::with_capacity(pt.len());
    for (i, chunk) in pt.chunks(32).enumerate() {
        let mut block_input = nonce.clone();
        block_input.extend_from_slice(&(i as u32).to_be_bytes());
        let ks = hmac(&enc_key, &block_input);
        for (j, b) in chunk.iter().enumerate() {
            ct.push(b ^ ks[j]);
        }
    }
    let mut tag_input = nonce.clone();
    tag_input.extend_from_slice(&ct);
    let tag = hmac(&mac_key, &tag_input);
    let mut out = nonce;
    out.extend_from_slice(&tag);
    out.extend_from_slice(&ct);
    hex::encode(out)
}

/// Decrypt a value produced by encrypt_key. Returns None on any tampering.
pub fn decrypt_key(jwt_secret: &str, stored: &str) -> Option<String> {
    if stored.is_empty() {
        return Some(String::new());
    }
    let raw = hex::decode(stored).ok()?;
    if raw.len() < 48 {
        return None;
    }
    let (nonce, rest) = raw.split_at(16);
    let (tag, ct) = rest.split_at(32);
    let (enc_key, mac_key) = enc_keys(jwt_secret);
    let mut tag_input = nonce.to_vec();
    tag_input.extend_from_slice(ct);
    let expect = hmac(&mac_key, &tag_input);
    if expect.as_slice() != tag {
        return None;
    }
    let mut pt = Vec::with_capacity(ct.len());
    for (i, chunk) in ct.chunks(32).enumerate() {
        let mut block_input = nonce.to_vec();
        block_input.extend_from_slice(&(i as u32).to_be_bytes());
        let ks = hmac(&enc_key, &block_input);
        for (j, b) in chunk.iter().enumerate() {
            pt.push(b ^ ks[j]);
        }
    }
    String::from_utf8(pt).ok()
}

pub fn mask_key(key: &str) -> String {
    if key.is_empty() {
        return String::new();
    }
    let tail: String = key.chars().rev().take(4).collect::<String>().chars().rev().collect();
    format!("••••••••{tail}")
}

pub async fn load_settings(state: &AppState, tenant_id: Uuid) -> Result<AiSettings, ApiError> {
    let row: Option<(String, String, String, String, String, Option<f64>)> = sqlx::query_as(
        "SELECT base_url, api_key_enc, text_model, image_model, video_model, budget_monthly::float8
         FROM ai_settings WHERE tenant_id = $1",
    )
    .bind(tenant_id)
    .fetch_optional(&state.pool)
    .await?;
    let Some((base_url, enc, text_model, image_model, video_model, budget)) = row else {
        return Ok(AiSettings {
            base_url: String::new(),
            api_key: String::new(),
            text_model: "gemini-3-flash-preview".to_string(),
            image_model: "gpt-image-2".to_string(),
            video_model: "doubao-seedance-2-0-fast-260128".to_string(),
            budget_monthly: None,
        });
    };
    let api_key = decrypt_key(&state.config.jwt_secret, &enc)
        .ok_or_else(|| ApiError::internal("stored AI api key cannot be decrypted"))?;
    Ok(AiSettings {
        base_url,
        api_key,
        text_model,
        image_model,
        video_model,
        budget_monthly: budget,
    })
}

pub(crate) fn gateway_base(s: &AiSettings) -> Result<String, ApiError> {
    let b = s.base_url.trim().trim_end_matches('/').to_string();
    if b.is_empty() {
        return Err(ApiError::bad("AI 网关地址未配置，请先在 AI 设置中填写"));
    }
    if s.api_key.is_empty() {
        return Err(ApiError::bad("AI 网关 API Key 未配置，请先在 AI 设置中填写"));
    }
    Ok(b)
}

fn error_detail(body: &Value) -> Option<&str> {
    let paths = [
        "/error/message", "/data/error/message", "/error", "/message", "/detail", "/detail/0/msg",
        "/data/message", "/msg", "/error/code", "/code",
    ];
    body.as_str().into_iter().chain(paths.iter().filter_map(|path| body.pointer(path)?.as_str()))
        .map(str::trim).find(|s| !s.is_empty())
}

/// Gateways can serialize a provider's JSON error inside their own message.
/// Follow only recognized error fields, never echoed request bodies.
pub fn gateway_message(body: &Value, api_key: &str) -> Option<String> {
    let mut detail = error_detail(body)?.to_owned();
    for _ in 0..4 {
        if !detail.starts_with('{') { break; }
        if detail.len() > 65536 { return None; }
        let nested: Value = serde_json::from_str(&detail).ok()?;
        detail = error_detail(&nested)?.to_owned();
    }
    if detail.starts_with('{') { return None; }
    let message = match detail.as_str() {
        "muse-video accepts at most three image references" => "muse-video 最多支持 3 张参考图片，请移除多余图片后重试。",
        other => other,
    };
    let message = if api_key.is_empty() {
        message.to_owned()
    } else {
        message.replace(api_key, "[已隐藏]")
    };
    let words: Vec<_> = message.split_whitespace().map(|word| {
        if word.contains("://") || word.contains("data:") {
            "[素材地址已隐藏]"
        } else {
            word
        }
    }).collect();
    Some(words.join(" ").chars().take(400).collect())
}

pub(crate) async fn gateway_json(resp: reqwest::Response, api_key: &str) -> Result<Value, ApiError> {
    let status = resp.status();
    if status.is_success() {
        return resp.json().await.map_err(|_| ApiError::bad("AI 网关返回了无法解析的响应"));
    }
    let request_id = ["x-oneapi-request-id", "x-request-id"].iter()
        .find_map(|name| resp.headers().get(*name)?.to_str().ok())
        .filter(|id| !id.is_empty() && id.len() <= 100
            && id.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b)))
        .map(|id| format!("（请求 ID：{id}）")).unwrap_or_default();
    let body = resp.json::<Value>().await.unwrap_or(Value::Null);
    let message = gateway_message(&body, api_key).unwrap_or_else(|| "网关未提供具体原因".into());
    Err(ApiError::bad(format!("AI 网关返回 {status}：{message}{request_id}")))
}

/// Synchronous chat completion (text model). Returns the assistant text.
pub async fn chat(state: &AppState, s: &AiSettings, system: &str, user: &str) -> Result<String, ApiError> {
    chat_content(state,s,system,Value::String(user.to_owned())).await
}

pub async fn chat_content(state: &AppState, s: &AiSettings, system: &str, content: Value) -> Result<String, ApiError> {
    let base = gateway_base(s)?;
    let stream = s.text_model.eq_ignore_ascii_case("muse-spark");
    let resp = state
        .http
        .post(format!("{base}/v1/chat/completions"))
        .bearer_auth(&s.api_key)
        .json(&json!({
            "model": s.text_model,
            "max_tokens": 2048,
            "stream": stream,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": content},
            ],
        }))
        .send()
        .await
        .map_err(|e| ApiError::bad(format!("AI 网关请求失败: {e}")))?;
    if stream && resp.status().is_success() && resp.headers().get(reqwest::header::CONTENT_TYPE)
        .and_then(|v|v.to_str().ok()).is_some_and(|v|v.starts_with("text/event-stream")) {
        let mut resp = resp;
        let mut buffer = Vec::new();
        while let Some(chunk) = resp.chunk().await.map_err(|_| ApiError::bad("AI 网关响应中断，请重试"))? {
            if buffer.len()+chunk.len()>2*1024*1024 { return Err(ApiError::bad("AI 网关响应过长")); }
            buffer.extend_from_slice(&chunk);
        }
        let events = std::str::from_utf8(&buffer).map_err(|_| ApiError::bad("AI 网关返回无效文字"))?;
        return streamed_chat_text(events, &s.api_key);
    }
    let v = gateway_json(resp, &s.api_key).await?;
    extract_chat_content(&v)
        .ok_or_else(|| ApiError::bad("AI 网关响应缺少 choices[0].message.content"))
}

fn streamed_chat_text(events: &str, key: &str) -> Result<String, ApiError> {
    let mut text = String::new();
    let mut finished = false;
    for line in events.lines().filter_map(|l| l.strip_prefix("data:").map(str::trim)) {
        if line == "[DONE]" { finished=true; break; }
        if line.is_empty() { continue; }
        let frame: Value = serde_json::from_str(line).map_err(|_| ApiError::bad("AI 网关返回了无效的流式响应"))?;
        if frame.get("error").is_some_and(|v| !v.is_null()) {
            let detail=gateway_message(&frame,key).unwrap_or_else(||"模型暂不可用".into());
            return Err(ApiError::bad(format!("AI 网关生成失败：{detail}")));
        }
        if let Some(delta)=frame.pointer("/choices/0/delta/content").and_then(Value::as_str) { text.push_str(delta); }
        if let Some(reason)=frame.pointer("/choices/0/finish_reason").and_then(Value::as_str) {
            if reason!="stop" { return Err(ApiError::bad("模型未完成文本生成，请缩短原文后重试")); }
            finished=true;
        }
    }
    if !finished || text.trim().is_empty() { return Err(ApiError::bad("AI 网关未返回完整文本，请重试")); }
    Ok(text)
}

/// Extract assistant text from a chat-completions response, tolerating the
/// shapes different models/gateways return: content as a plain string,
/// content as an array of parts ({type:"text", text}), legacy
/// choices[0].text, and top-level output_text.
pub fn extract_chat_content(v: &Value) -> Option<String> {
    if let Some(c) = v.pointer("/choices/0/message/content") {
        if let Some(s) = c.as_str() {
            if !s.trim().is_empty() {
                return Some(s.to_string());
            }
        }
        if let Some(parts) = c.as_array() {
            let joined: String = parts
                .iter()
                .filter_map(|p| {
                    p.get("text")
                        .and_then(|t| t.as_str())
                        .or_else(|| p.as_str())
                })
                .collect::<Vec<_>>()
                .join("");
            if !joined.trim().is_empty() {
                return Some(joined);
            }
        }
    }
    if let Some(s) = v.pointer("/choices/0/text").and_then(|t| t.as_str()) {
        if !s.trim().is_empty() {
            return Some(s.to_string());
        }
    }
    if let Some(s) = v.get("output_text").and_then(|t| t.as_str()) {
        if !s.trim().is_empty() {
            return Some(s.to_string());
        }
    }
    None
}

/// Submit an async task (image via /v1/responses, video via /v1/videos).
/// Returns the gateway task id.
pub fn submission_uncertain(message: &str) -> bool {
    message.contains("提交结果未确认")
}

fn unconfirmed_submission(detail: &str) -> ApiError {
    ApiError::bad(format!("提交结果未确认（{detail}），请先核对上游任务，勿重复提交"))
}

pub async fn submit_task(
    state: &AppState,
    s: &AiSettings,
    kind: &str,
    payload: Value,
) -> Result<String, ApiError> {
    let base = gateway_base(s)?;
    let path = if kind == "image" { "/v1/responses" } else { "/v1/videos" };
    let resp = state
        .http
        .post(format!("{base}{path}"))
        .bearer_auth(&s.api_key)
        .json(&payload)
        .send()
        .await
        .map_err(|_| unconfirmed_submission("上游连接中断或未响应"))?;
    // A proxy/server failure does not prove that the generation was rejected.
    // Never automatically replay a request whose acknowledgement was lost.
    if resp.status().is_server_error() || resp.status() == reqwest::StatusCode::REQUEST_TIMEOUT {
        return Err(unconfirmed_submission(&format!("上游 HTTP {}", resp.status().as_u16())));
    }
    let successful = resp.status().is_success();
    let v = gateway_json(resp, &s.api_key).await.map_err(|error| {
        if successful { unconfirmed_submission("上游响应无法解析") } else { error }
    })?;
    extract_task_id(&v).ok_or_else(|| unconfirmed_submission("上游响应缺少任务 ID"))
}

pub fn extract_task_id(v: &Value) -> Option<String> {
    for ptr in ["/id", "/task_id", "/data/id", "/data/task_id"] {
        if let Some(s) = v.pointer(ptr).and_then(|x| x.as_str()) {
            if !s.is_empty() {
                return Some(s.to_string());
            }
        }
    }
    None
}

/// Poll one async task. Returns (status, full json).
pub async fn poll_task(state: &AppState, s: &AiSettings, kind: &str, task_id: &str) -> Result<(String, Value)> {
    let base = s.base_url.trim().trim_end_matches('/');
    let path = if kind == "image" {
        format!("/v1/responses/{task_id}")
    } else {
        format!("/v1/videos/{task_id}")
    };
    let resp = state
        .http
        .get(format!("{base}{path}"))
        .bearer_auth(&s.api_key)
        .send()
        .await
        .context("gateway poll request failed")?.error_for_status().context("gateway poll rejected")?;
    let v: Value = resp.json().await.context("gateway poll parse failed")?;
    let status = v
        .pointer("/status")
        .or_else(|| v.pointer("/data/status"))
        .and_then(|x| x.as_str())
        .unwrap_or("running").to_ascii_lowercase();
    let status = match status.as_str() {
        "success" | "done" | "completed" | "succeeded" => "completed",
        "failure" | "error" | "cancelled" | "canceled" | "expired" | "failed" => "failed",
        _ => "running",
    }.to_string();
    Ok((status, v))
}

/// Best-effort extraction of a result media URL from a finished task payload.
pub fn extract_result_url(v: &Value) -> Option<String> {
    const PTRS: &[&str] = &[
        "/output/video_url",
        "/data/output/video_url",
        "/metadata/video_url",
        "/metadata/url",
        "/output_url",
        "/result/url",
        "/data/url",
        "/url",
        "/data/video_url",
        "/video_url",
        "/data/output/url",
        "/output/url",
        "/data/content/video_url",
        "/content/video_url",
    ];
    for p in PTRS {
        if let Some(s) = v.pointer(p).and_then(|x| x.as_str()) {
            if s.starts_with("http") {
                return Some(s.to_string());
            }
        }
    }
    // OpenAI-responses style: output[].content[].image_url / url
    if let Some(arr) = v.pointer("/output").and_then(|o| o.as_array()) {
        for item in arr {
            if let Some(content) = item.get("content").and_then(|c| c.as_array()) {
                for c in content {
                    for key in ["image_url", "url"] {
                        if let Some(s) = c.get(key).and_then(|x| x.as_str()) {
                            if s.starts_with("http") {
                                return Some(s.to_string());
                            }
                        }
                    }
                }
            }
        }
    }
    None
}

pub fn is_terminal(status: &str) -> bool {
    matches!(status, "succeeded" | "completed" | "failed")
}

#[cfg(test)]
mod tests {
    #[test]
    fn muse_stream_joins_content_and_rejects_incomplete_or_error_frames() {
        let start = r#"data: {"choices":[{"delta":{"content":"旅行"}}]}"#;
        let end = r#"data: {"choices":[{"delta":{"content":"包"},"finish_reason":"stop"}]}"#;
        assert_eq!(super::streamed_chat_text(&format!(": keepalive\n{start}\n\n{end}\ndata: [DONE]"),"").unwrap(),"旅行包");
        assert!(super::streamed_chat_text(start,"").is_err());
        assert!(super::streamed_chat_text(&format!("{start}\ndata: {{\"error\":{{\"message\":\"unavailable\"}}}}"),"").is_err());
    }

    use super::*;

    #[test]
    fn reads_muse_limit_inside_serialized_provider_errors() {
        let inner = json!({"detail":"muse-video accepts at most three image references"}).to_string();
        let outer = json!({"error":{"message":inner,"type":null,"param":null,"code":"400"}}).to_string();
        assert_eq!(gateway_message(&json!({"message":outer}), "").as_deref(),
            Some("muse-video 最多支持 3 张参考图片，请移除多余图片后重试。"));
        assert!(gateway_message(&json!({"message":"{\"input\":\"private\"}"}), "").is_none());
    }

    #[test]
    fn gateway_validation_errors_explain_the_failure_without_echoing_credentials() {
        let body = json!({"detail":[{"msg":"Invalid reference at https://example.com/private?signature=abc for key secret","input":"private input"}]});
        assert_eq!(gateway_message(&body, "secret").as_deref(),
            Some("Invalid reference at [素材地址已隐藏] for key [已隐藏]"));
        assert_eq!(gateway_message(&json!({"code":"invalid_json"}), "").as_deref(), Some("invalid_json"));
    }

    #[test]
    fn key_encrypt_roundtrip() {
        let secret = "test-jwt-secret";
        let enc = encrypt_key(secret, "sk-live-abcdef123456");
        assert!(!enc.contains("sk-live"));
        assert_eq!(decrypt_key(secret, &enc).as_deref(), Some("sk-live-abcdef123456"));
        assert_eq!(decrypt_key("other-secret", &enc), None);
        assert_eq!(encrypt_key(secret, ""), "");
        assert_eq!(decrypt_key(secret, "").as_deref(), Some(""));
    }
}
