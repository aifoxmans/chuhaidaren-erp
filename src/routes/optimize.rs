use crate::{
    ai,
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    routes::analytics::{load_shop_ctx, shop_log},
    tiktok, AppState,
};
use axum::{
    extract::{Path, State},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

struct ProductRow {
    id: Uuid,
    shop_id: Option<Uuid>,
    tiktok_product_id: Option<String>,
    title: String,
    description: String,
    status: String,
    source: String,
    raw: Value,
}

async fn load_product(state: &AppState, tenant_id: Uuid, id: Uuid) -> ApiResult<ProductRow> {
    let row: Option<(Uuid, Option<Uuid>, Option<String>, String, String, String, String, Option<Value>)> =
        sqlx::query_as(
            "SELECT id, shop_id, tiktok_product_id, title, COALESCE(NULLIF(desc_html, ''), NULLIF(description, ''), raw_payload->>'description', ''), status, source, raw_payload
             FROM products WHERE id = $1 AND tenant_id = $2",
        )
        .bind(id)
        .bind(tenant_id)
        .fetch_optional(&state.pool)
        .await?;
    let (id, shop_id, tt, title, desc, status, source, raw) =
        row.ok_or_else(|| ApiError::not_found("product not found"))?;
    let raw = raw.unwrap_or(Value::Null);
    // Synced site products keep their description inside the raw payload.
    let description = if desc.is_empty() {
        raw.get("description").and_then(|d| d.as_str()).unwrap_or("").to_string()
    } else {
        desc
    };
    Ok(ProductRow {
        id,
        shop_id,
        tiktok_product_id: tt.filter(|s| !s.is_empty()),
        title,
        description,
        status,
        source,
        raw,
    })
}

fn is_site(p: &ProductRow) -> bool {
    p.tiktok_product_id.is_some() || p.status == "site_product" || p.source == "tiktok_sync"
}

fn leaf_category_id(raw: &Value) -> Option<String> {
    for key in ["category_id", "leaf_category_id"] {
        if let Some(s) = raw.get(key).and_then(|v| v.as_str()) {
            if !s.is_empty() {
                return Some(s.to_string());
            }
        }
    }
    raw.get("category_chains").and_then(Value::as_array)
        .and_then(|chain| chain.last()).and_then(|c| c.get("id"))
        .and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string)
        .or_else(|| raw.pointer("/category/id")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string()))
}

/// Best-effort official optimization inputs for a site product. Every call
/// failure is captured in `errors` and never fails the whole context.
async fn official_context(state: &AppState, user: &AuthUser, p: &ProductRow) -> Value {
    let mut out = json!({});
    let mut errors = json!({});
    let (Some(shop_id), Some(tt_id)) = (p.shop_id, p.tiktok_product_id.clone()) else {
        out["errors"] = json!({"official": "product has no shop or TikTok product id"});
        return out;
    };
    let ctx = match load_shop_ctx(state, user.tenant_id, shop_id).await {
        Ok(c) => c,
        Err(e) => {
            out["errors"] = json!({"official": e.msg});
            return out;
        }
    };
    let log = shop_log(state, user.tenant_id, shop_id, ctx.app_id);
    let cipher_q = vec![("shop_cipher".to_string(), ctx.cipher.clone())];
    let live = p
        .raw
        .get("status")
        .and_then(|s| s.as_str())
        .map(|s| s == "ACTIVATE")
        .unwrap_or(false);
    if live {
        let mut q = cipher_q.clone();
        q.push(("product_ids".to_string(), tt_id.clone()));
        match tiktok::api_call(&state.http, &ctx.app, &ctx.token, "GET", "/product/202405/products/seo_words", &q, None, Some(&log)).await {
            Ok(v) => out["seo_words"] = v,
            Err(e) => errors["seo_words"] = json!(e.to_string()),
        }
        match tiktok::api_call(&state.http, &ctx.app, &ctx.token, "GET", "/product/202405/products/suggestions", &q, None, Some(&log)).await {
            Ok(v) => out["suggestions"] = v,
            Err(e) => errors["suggestions"] = json!(e.to_string()),
        }
    } else {
        errors["seo_words"] = json!("only ACTIVATE products return SEO words / suggestions");
    }
    if let Some(cat) = leaf_category_id(&p.raw) {
        let body = json!({
            "product_id": tt_id,
            "category_id": cat,
            "description": p.description,
        });
        match tiktok::api_call(&state.http, &ctx.app, &ctx.token, "POST", "/product/202411/products/diagnose_optimize", &cipher_q, Some(body), Some(&log)).await {
            Ok(v) => out["diagnose"] = v,
            Err(e) => errors["diagnose"] = json!(e.to_string()),
        }
    } else {
        errors["diagnose"] = json!("leaf category_id not present in product payload");
    }
    out["errors"] = errors;
    out
}

/// GET /api/products/:id/optimize/context
pub async fn context(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let p = load_product(&state, user.tenant_id, id).await?;
    let site = is_site(&p);
    let official = if site {
        official_context(&state, &user, &p).await
    } else {
        json!({})
    };
    Ok(ok(json!({
        "product": {
            "id": p.id,
            "title": p.title,
            "description": p.description,
            "model_description": split_description_images(&p.description).0,
            "status": p.status,
            "scope": if site { "site" } else { "draft" },
            "tiktok_product_id": p.tiktok_product_id,
        },
        "official": official,
    })))
}

const SENSITIVE_WORDS: &[&str] = &[
    "cure", "cures", "treat", "treatment", "heal", "healing", "anti-cancer",
    "guaranteed", "100% effective", "fda approved", "medical grade",
    "治疗", "治愈", "根除", "药效", "疗效", "包治", "特效药",
];

pub fn sensitive_hits(text: &str) -> Vec<String> {
    let lower = text.to_lowercase();
    SENSITIVE_WORDS
        .iter()
        .filter(|w| lower.contains(&w.to_lowercase()))
        .map(|w| w.to_string())
        .collect()
}

pub(super) const LISTING_PROMPT: &str = "You are a TikTok Shop listing optimization expert for the US market. \
        You rewrite product titles and descriptions to improve search ranking and conversion. \
        Rules: title <= 255 chars, keyword-rich but readable, weave in the provided SEO words and seasonal/scene words naturally; \
        description in HTML paragraphs covering scene, function, benefits, audience and visual highlights; \
        never invent specifications, certifications or medical/efficacy claims. \
        Output text HTML only, without image tags; the application preserves existing product images separately. \
        Reply with STRICT JSON only: {\"title\": \"...\", \"description\": \"...\", \"used_words\": [\"...\"], \"notes\": \"...\"}";

#[derive(Deserialize)]
pub struct GenerateBody {
    pub extra_instructions: Option<String>,
    pub system_prompt: Option<String>,
    pub reference_inputs: Option<std::collections::BTreeMap<String,String>>,
}

/// Escape raw control characters that appear INSIDE JSON string literals
/// (models often emit literal newlines/tabs in long description strings,
/// which strict JSON forbids) and drop trailing commas before } or ].
fn repair_json_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 16);
    let mut in_str = false;
    let mut escaped = false;
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if in_str {
            if escaped {
                out.push(c);
                escaped = false;
                continue;
            }
            match c {
                '\\' => {
                    out.push(c);
                    escaped = true;
                }
                '"' => {
                    out.push(c);
                    in_str = false;
                }
                '\n' => out.push_str("\\n"),
                '\r' => out.push_str("\\r"),
                '\t' => out.push_str("\\t"),
                c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
                c => out.push(c),
            }
        } else {
            match c {
                '"' => {
                    out.push(c);
                    in_str = true;
                }
                ',' => {
                    // look ahead: skip whitespace; if next is } or ], drop comma
                    let mut look = String::new();
                    let mut drop = false;
                    let mut probe = chars.clone();
                    while let Some(&n) = probe.peek() {
                        if n.is_whitespace() {
                            look.push(probe.next().unwrap());
                        } else {
                            drop = n == '}' || n == ']';
                            break;
                        }
                    }
                    if drop {
                        // consume the whitespace we peeked, emit nothing for comma
                        for _ in look.chars() {
                            chars.next();
                        }
                    } else {
                        out.push(c);
                    }
                }
                c => out.push(c),
            }
        }
    }
    out
}

/// Extract the first balanced {...} span (string/escape aware).
fn first_balanced_object(s: &str) -> Option<String> {
    let start = s.find('{')?;
    let mut depth = 0i32;
    let mut in_str = false;
    let mut escaped = false;
    for (i, c) in s.char_indices().skip_while(|(i, _)| *i < start) {
        if in_str {
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '"' {
                in_str = false;
            }
            continue;
        }
        match c {
            '"' => in_str = true,
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(s[start..=i].to_string());
                }
            }
            _ => {}
        }
    }
    None
}

pub(super) fn parse_ai_json(text: &str) -> Option<Value> {
    // strip code fences wherever they lead the payload
    let mut t = text.trim().to_string();
    if let Some(idx) = t.find("```") {
        if idx == 0 {
            t = t
                .trim_start_matches("```json")
                .trim_start_matches("```")
                .trim()
                .to_string();
        }
    }
    let candidates: Vec<String> = {
        let mut v = vec![t.clone()];
        if let Some(obj) = first_balanced_object(&t) {
            v.push(obj);
        }
        if let (Some(a), Some(b)) = (t.find('{'), t.rfind('}')) {
            if b > a {
                v.push(t[a..=b].to_string());
            }
        }
        v
    };
    for cand in &candidates {
        if let Ok(v) = serde_json::from_str::<Value>(cand) {
            if v.is_object() {
                return Some(v);
            }
        }
        let repaired = repair_json_text(cand);
        if let Ok(v) = serde_json::from_str::<Value>(&repaired) {
            if v.is_object() {
                return Some(v);
            }
        }
    }
    None
}

/// Separate existing images from copy: URLs are not writing instructions and
/// must not consume the model's output budget or disappear during a rewrite.
fn split_description_images(html: &str) -> (String, Vec<String>) {
    let lower = html.to_ascii_lowercase();
    let bytes = html.as_bytes();
    let mut text = String::new();
    let mut images = Vec::new();
    let mut cursor = 0;
    while let Some(offset) = lower[cursor..].find("<img") {
        let start = cursor + offset;
        let mut end = start + 4;
        if bytes.get(end).map(|b| !b.is_ascii_whitespace() && *b != b'>' && *b != b'/').unwrap_or(true) {
            text.push_str(&html[cursor..end]); cursor = end; continue;
        }
        let mut quote = 0u8;
        while end < bytes.len() {
            let byte = bytes[end];
            if quote != 0 { if byte == quote { quote = 0; } }
            else if byte == b'\'' || byte == b'"' { quote = byte; }
            else if byte == b'>' { break; }
            end += 1;
        }
        if end == bytes.len() { break; }
        text.push_str(&html[cursor..start]);
        images.push(html[start..=end].to_string());
        cursor = end + 1;
    }
    text.push_str(&html[cursor..]);
    (text, images)
}

/// POST /api/products/:id/optimize/generate — AI draft (title + description),
/// stored as an optimization record in status 'draft'. Nothing is written
/// back to TikTok here.
pub async fn generate(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(body): Json<GenerateBody>,
) -> ApiResult<Json<Value>> {
    let p = load_product(&state, user.tenant_id, id).await?;
    let site = is_site(&p);
    let settings = ai::load_settings(&state, user.tenant_id).await?;
    let system=body.system_prompt.as_deref().unwrap_or(LISTING_PROMPT);
    super::copywriting::validate_prompt(system)?;
    let reviewed=body.reference_inputs.is_some();
    let official = if site && !reviewed {
        official_context(&state, &user, &p).await
    } else {
        json!({})
    };

    let (description_text, existing_images) = split_description_images(&p.description);
    let mut prompt = format!(
        "Current title:\n{}\n\nCurrent description:\n{}\n\nOfficial SEO words and suggestions (JSON, may be empty):\n{}\n",
        p.title,
        description_text,
        serde_json::to_string(&official).unwrap_or_default(),
    );
    if let Some(extra) = body.extra_instructions.as_deref().filter(|s| !s.trim().is_empty()) {
        prompt.push_str(&format!("\nExtra instructions from the seller:\n{extra}\n"));
    }
    if let Some(inputs)=body.reference_inputs {
        if inputs.is_empty() || inputs.len()>32 || inputs.iter().any(|(k,v)|k.trim().is_empty() || k.len()>200 || v.chars().count()>24000) {
            return Err(ApiError::bad("请保留至少一项商品资料，每项最多 24000 字"));
        }
        prompt=json!(inputs).to_string();
    }
    let raw_out = ai::chat(&state, &settings, system, &prompt).await?;
    let parsed = match parse_ai_json(&raw_out) {
        Some(v) => v,
        None if reviewed => return Err(ApiError::bad("模型未返回商品优化 JSON，请核对系统提示词后重试")),
        None => {
            // One retry with a stricter format instruction; some models wrap
            // or truncate the first attempt.
            eprintln!(
                "[optimize] AI JSON parse failed, retrying. raw excerpt: {}",
                raw_out.chars().take(400).collect::<String>()
            );
            let retry_prompt = format!(
                "{prompt}\n\nIMPORTANT: Your previous reply could not be parsed. Reply with ONE single-line strict JSON object only — no markdown fences, no explanations, no literal line breaks inside strings (use \\n if needed). Keys: title, description, used_words, notes."
            );
            let raw2 = ai::chat(&state, &settings, system, &retry_prompt).await?;
            parse_ai_json(&raw2).ok_or_else(|| {
                let excerpt: String = raw2.chars().take(200).collect();
                ApiError::bad(format!(
                    "AI 返回内容无法解析为 JSON（已自动重试一次）。返回开头：{excerpt}"
                ))
            })?
        }
    };
    let new_title = parsed.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let (description_text, _) = split_description_images(parsed.get("description").and_then(Value::as_str).unwrap_or(""));
    let new_desc = format!("{}{}", description_text, existing_images.join(""));
    if new_title.trim().is_empty() || new_title.chars().count() > 255 || description_text.trim().is_empty() {
        return Err(ApiError::bad("AI 返回的标题或描述不完整，请重试（标题须为 1–255 字）"));
    }
    let rid = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO optimization_records (id, tenant_id, product_id, scope, before_json, after_json, status, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, 'draft', $7)",
    )
    .bind(rid)
    .bind(user.tenant_id)
    .bind(p.id)
    .bind(if site { "site" } else { "draft" })
    .bind(json!({"title": p.title, "description": p.description}))
    .bind(json!({
        "title": new_title,
        "description": new_desc,
        "used_words": parsed.get("used_words").cloned().unwrap_or(json!([])),
        "notes": parsed.get("notes").cloned().unwrap_or(json!("")),
    }))
    .bind(user.user_id)
    .execute(&state.pool)
    .await?;
    let warnings = sensitive_hits(&format!("{new_title} {new_desc}"));
    Ok(ok(json!({
        "record_id": rid,
        "after": {"title": new_title, "description": new_desc},
        "used_words": parsed.get("used_words").cloned().unwrap_or(json!([])),
        "notes": parsed.get("notes").cloned().unwrap_or(json!("")),
        "warnings": warnings,
        "official": official,
    })))
}

#[derive(Deserialize)]
pub struct ApplyBody {
    pub title: String,
    pub description: String,
}

/// Save a reviewed draft without changing the product or calling TikTok.
pub async fn save_draft(
    State(state): State<AppState>, user: AuthUser, Path(rid): Path<Uuid>,
    Json(body): Json<ApplyBody>,
) -> ApiResult<Json<Value>> {
    let title = body.title.trim();
    if title.is_empty() || title.chars().count() > 255 {
        return Err(ApiError::bad("title must contain 1–255 characters"));
    }
    let result = sqlx::query(
        "UPDATE optimization_records SET after_json = after_json || $3::jsonb, updated_at = now()
         WHERE id = $1 AND tenant_id = $2 AND status IN ('draft', 'confirmed')",
    ).bind(rid).bind(user.tenant_id)
        .bind(json!({"title": title, "description": body.description}))
        .execute(&state.pool).await?;
    if result.rows_affected() == 0 { return Err(ApiError::bad("草稿不存在或已经回写，请刷新记录")); }
    Ok(ok(json!({"saved": true})))
}

async fn partial_edit(
    state: &AppState,
    user: &AuthUser,
    p: &ProductRow,
    title: &str,
    description: &str,
) -> ApiResult<()> {
    let shop_id = p.shop_id.ok_or_else(|| ApiError::bad("product has no shop"))?;
    let tt_id = p
        .tiktok_product_id
        .clone()
        .ok_or_else(|| ApiError::bad("product has no TikTok product id"))?;
    let ctx = load_shop_ctx(state, user.tenant_id, shop_id).await?;
    let log = shop_log(state, user.tenant_id, shop_id, ctx.app_id);
    let q = vec![("shop_cipher".to_string(), ctx.cipher.clone())];
    let path = format!("/product/202509/products/{tt_id}/partial_edit");
    tiktok::api_call(
        &state.http,
        &ctx.app,
        &ctx.token,
        "POST",
        &path,
        &q,
        Some(json!({"title": title, "description": description})),
        Some(&log),
    )
    .await
    .map_err(|e| ApiError::bad(format!("回写 TikTok 失败: {e}")))?;
    Ok(())
}

async fn apply_local(state: &AppState, tenant_id: Uuid, p: &ProductRow, title: &str, description: &str) -> ApiResult<()> {
    sqlx::query(
        "UPDATE products SET title = $3, description = $4, desc_html = $4,
           raw_payload = CASE WHEN raw_payload IS NOT NULL AND jsonb_typeof(raw_payload) = 'object'
                              THEN jsonb_set(jsonb_set(raw_payload, '{title}', to_jsonb($3::text)), '{description}', to_jsonb($4::text))
                              ELSE raw_payload END,
           updated_at = now()
         WHERE id = $1 AND tenant_id = $2",
    )
    .bind(p.id)
    .bind(tenant_id)
    .bind(title)
    .bind(description)
    .execute(&state.pool)
    .await?;
    Ok(())
}

/// POST /api/optimize/records/:rid/apply — human-confirmed write-back of the
/// (possibly hand-edited) final draft.
pub async fn apply(
    State(state): State<AppState>,
    user: AuthUser,
    Path(rid): Path<Uuid>,
    Json(body): Json<ApplyBody>,
) -> ApiResult<Json<Value>> {
    let rec: Option<(Uuid, String, String, Value)> = sqlx::query_as(
        "SELECT product_id, scope, status, before_json FROM optimization_records WHERE id = $1 AND tenant_id = $2",
    )
    .bind(rid)
    .bind(user.tenant_id)
    .fetch_optional(&state.pool)
    .await?;
    let (product_id, scope, status_val, before) = rec.ok_or_else(|| ApiError::not_found("record not found"))?;
    if status_val != "draft" && status_val != "confirmed" {
        return Err(ApiError::bad(format!("record is {status_val}, cannot apply")));
    }
    let title = body.title.trim().to_string();
    if title.is_empty() || title.chars().count() > 255 {
        return Err(ApiError::bad("title must contain 1–255 characters"));
    }
    let p = load_product(&state, user.tenant_id, product_id).await?;
    if before.get("title").and_then(Value::as_str) != Some(p.title.as_str())
        || before.get("description").and_then(Value::as_str) != Some(p.description.as_str()) {
        return Err(ApiError::bad("商品内容已在生成后更新，请重新生成优化稿，避免覆盖较新的编辑"));
    }
    if scope == "site" || is_site(&p) {
        partial_edit(&state, &user, &p, &title, &body.description).await?;
    }
    apply_local(&state, user.tenant_id, &p, &title, &body.description).await?;
    sqlx::query(
        "UPDATE optimization_records SET after_json = after_json || $3::jsonb, status = 'applied', updated_at = now() WHERE id = $1 AND tenant_id = $2",
    )
    .bind(rid)
    .bind(user.tenant_id)
    .bind(json!({"title": title, "description": body.description}))
    .execute(&state.pool)
    .await?;
    let warnings = sensitive_hits(&format!("{title} {}", body.description));
    Ok(ok(json!({"applied": true, "warnings": warnings})))
}

/// POST /api/optimize/records/:rid/rollback — restore the before snapshot.
pub async fn rollback(
    State(state): State<AppState>,
    user: AuthUser,
    Path(rid): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let rec: Option<(Uuid, String, Value, String, Value)> = sqlx::query_as(
        "SELECT product_id, scope, before_json, status, after_json FROM optimization_records WHERE id = $1 AND tenant_id = $2",
    )
    .bind(rid)
    .bind(user.tenant_id)
    .fetch_optional(&state.pool)
    .await?;
    let (product_id, scope, before, status, after) = rec.ok_or_else(|| ApiError::not_found("record not found"))?;
    if status != "applied" {
        return Err(ApiError::bad(format!("record is {status}, only applied records can roll back")));
    }
    let title = before.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let description = before.get("description").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let p = load_product(&state, user.tenant_id, product_id).await?;
    if after.get("title").and_then(Value::as_str) != Some(p.title.as_str())
        || after.get("description").and_then(Value::as_str) != Some(p.description.as_str()) {
        return Err(ApiError::bad("商品已有后续修改，不能直接回滚该历史版本"));
    }
    if scope == "site" || is_site(&p) {
        partial_edit(&state, &user, &p, &title, &description).await?;
    }
    apply_local(&state, user.tenant_id, &p, &title, &description).await?;
    sqlx::query("UPDATE optimization_records SET status = 'rolled_back', updated_at = now() WHERE id = $1 AND tenant_id = $2")
        .bind(rid)
        .bind(user.tenant_id)
        .execute(&state.pool)
        .await?;
    Ok(ok(json!({"rolled_back": true})))
}

/// GET /api/products/:id/optimize/records
pub async fn records(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let rows: Vec<(Uuid, String, Value, Value, chrono::DateTime<chrono::Utc>)> = sqlx::query_as(
        "SELECT id, status, before_json, after_json, created_at FROM optimization_records
         WHERE product_id = $1 AND tenant_id = $2 ORDER BY created_at DESC LIMIT 50",
    )
    .bind(id)
    .bind(user.tenant_id)
    .fetch_all(&state.pool)
    .await?;
    Ok(ok(json!({
        "items": rows.iter().map(|r| json!({
            "id": r.0, "status": r.1, "before": r.2, "after": r.3, "created_at": r.4,
        })).collect::<Vec<_>>()
    })))
}

#[cfg(test)]
mod tests {
    use super::parse_ai_json;

    #[test]
    fn synced_category_chain_uses_leaf() {
        assert_eq!(super::leaf_category_id(&serde_json::json!({"category_chains":[{"id":"parent"},{"id":"leaf"}]})).as_deref(), Some("leaf"));
    }

    #[test]
    fn copy_rewrite_keeps_images_without_sending_urls_to_model() {
        let html = "<p>尺寸 & 材质</p><IMG alt='a > b' src='https://cdn.example/image?x=1'><p>详情</p><img src=\"b\"/>";
        let (text, images) = super::split_description_images(html);
        assert_eq!(text, "<p>尺寸 & 材质</p><p>详情</p>");
        assert_eq!(images.len(), 2);
        assert!(images[0].contains("alt='a > b'"));
        assert_eq!(super::split_description_images("<img-unrelated>text</img-unrelated>").0, "<img-unrelated>text</img-unrelated>");
        assert_eq!(super::split_description_images("<p>safe</p><img src='unfinished").0, "<p>safe</p><img src='unfinished");
    }

    #[test]
    fn parses_plain_json() {
        let v = parse_ai_json(r#"{"title":"T","description":"D","used_words":["a"],"notes":""}"#).unwrap();
        assert_eq!(v["title"], "T");
    }

    #[test]
    fn parses_fenced_with_preamble() {
        let s = "Here is the result:\n```json\n{\"title\":\"T\",\"description\":\"D\"}\n```\nDone.";
        let v = parse_ai_json(s).unwrap();
        assert_eq!(v["title"], "T");
    }

    #[test]
    fn parses_literal_newlines_in_strings() {
        let s = "{\"title\":\"T\",\"description\":\"line1\nline2\tend\"}";
        let v = parse_ai_json(s).unwrap();
        assert!(v["description"].as_str().unwrap().contains("line1"));
    }

    #[test]
    fn parses_trailing_commas() {
        let s = r#"{"title":"T","used_words":["a","b",],"notes":"x",}"#;
        let v = parse_ai_json(s).unwrap();
        assert_eq!(v["used_words"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn rejects_garbage() {
        assert!(parse_ai_json("no json here").is_none());
    }
}
