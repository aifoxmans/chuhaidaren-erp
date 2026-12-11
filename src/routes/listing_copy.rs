use crate::error::{ApiError, ApiResult};
use regex_lite::Regex;
use serde_json::{json, Value};
use std::{ops::Range, sync::OnceLock};

/// Keep every tag, illustration and whitespace run in place. Only the text
/// inside existing blocks is replaceable, including text inside table cells.
fn slots(html: &str) -> Vec<Range<usize>> {
    static TAG: OnceLock<Regex> = OnceLock::new();
    let tag = TAG.get_or_init(|| {
        Regex::new(r#"(?is)<!--.*?-->|</?[a-z](?:[^>"']|"[^"]*"|'[^']*')*>|<![^>]*>"#).unwrap()
    });
    let mut slots = Vec::new();
    let mut cursor = 0;
    for (start, end) in tag
        .find_iter(html)
        .map(|m| (m.start(), m.end()))
        .chain([(html.len(), html.len())])
    {
        let part = &html[cursor..start];
        let text = part.trim();
        if !html_escape::decode_html_entities(text).trim().is_empty() {
            let from = start - part.trim_start().len();
            slots.push(from..from + text.len());
        }
        cursor = end;
    }
    slots
}

pub fn model_input(html: &str) -> String {
    let parts: Vec<_> = slots(html)
        .into_iter()
        .map(|r| html_escape::decode_html_entities(&html[r]))
        .collect();
    json!({"parts":parts}).to_string()
}

pub const PROMPT: &str = "Improve this TikTok Shop product listing in its original language and target market. Keep specifications, brand, colors, quantities and factual claims accurate. Use relevant supplied keywords naturally. Return strict JSON with title (1–255 characters), parts (one plain-text rewrite for each original text segment in exactly the same order), description (plain text when the original has no text), used_words and notes. The application restores the original HTML layout and image positions.";

pub fn revised(html: &str, parsed: &Value) -> ApiResult<(String, String)> {
    let title = parsed["title"].as_str().unwrap_or("").trim();
    if title.is_empty() || title.chars().count() > 255 {
        return Err(ApiError::bad("AI 返回的商品标题无效，请重试"));
    }
    let ranges = slots(html);
    let fallback = parsed["description"].as_str().unwrap_or("");
    let parts: Vec<String> = match parsed["parts"].as_array() {
        Some(items) => items
            .iter()
            .map(|v| {
                v.as_str()
                    .map(str::to_owned)
                    .ok_or_else(|| ApiError::bad("AI 返回的段落格式无效"))
            })
            .collect::<ApiResult<_>>()?,
        None => slots(fallback)
            .into_iter()
            .map(|r| html_escape::decode_html_entities(&fallback[r]).into_owned())
            .collect(),
    };
    let mut output = html.to_string();
    if ranges.is_empty() {
        let text = if parts.is_empty() {
            fallback.to_owned()
        } else {
            parts.join("\n")
        };
        for line in text.lines().map(str::trim).filter(|s| !s.is_empty()) {
            output.push_str(&format!("<p>{}</p>", html_escape::encode_text(line)));
        }
    } else {
        if parts.len() != ranges.len() || parts.iter().any(|s| s.trim().is_empty()) {
            return Err(ApiError::bad(
                "AI 返回的段落与原排版不匹配，请保留逐段输出要求后重试",
            ));
        }
        for (r, part) in ranges.into_iter().zip(parts).rev() {
            output.replace_range(r, &html_escape::encode_text(part.trim()));
        }
    }
    Ok((title.to_owned(), output))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rewrite_preserves_images_inline_tags_lists_and_cells() {
        let raw = "<h2>Title</h2><img alt='a > b' src='pic'><ul><li> Nice <b>hat</b></li></ul><table><tr><td>2 sizes</td></tr></table>";
        let result = revised(
            raw,
            &json!({"title":"Hat","parts":["Heading","Soft","cap","S & M"]}),
        )
        .unwrap()
        .1;
        assert_eq!(result,"<h2>Heading</h2><img alt='a > b' src='pic'><ul><li> Soft <b>cap</b></li></ul><table><tr><td>S &amp; M</td></tr></table>");
        assert!(revised(raw, &json!({"title":"Hat","description":"flattened"})).is_err());
    }
}
