use crate::{
    ai,
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    AppState,
};
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeSet, time::Duration};

const PRESETS: &[&str] = &[
    "muse-video",
    "sd-2-5",
    "doubao-seedance-2-0-fast-260128",
    "doubao-seedance-2-0-260128",
    "sora-2",
    "sora-2-pro",
    "happyhorse-video",
    "gemini-omni",
    "gemini-omni-video",
    "grok-video",
    "vidu-video",
    "veo3.1-fast",
    "veo3.1-components",
    "kling-v3-video",
    "kling-o3-video",
];

#[derive(Serialize, Deserialize)]
pub struct Asset {
    pub kind: String,
    pub url: String,
}

#[derive(Serialize)]
pub struct VideoEdit {
    min_images: usize,
    max_images: usize,
}

#[derive(Serialize)]
pub struct Profile {
    pub id: String,
    pub durations: Vec<u8>,
    pub ratios: Vec<&'static str>,
    pub resolutions: Vec<&'static str>,
    pub modes: Vec<&'static str>,
    pub frames: usize,
    pub images: usize,
    pub videos: usize,
    pub audio: usize,
    pub total: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video_edit: Option<VideoEdit>,
}

fn seedance(id: &str) -> bool {
    id.contains("seedance") || id.contains("sd-2-5")
}

pub fn profile(id: &str) -> Profile {
    let name = id.to_lowercase();
    let extended =
        name.contains("sd-2-5") || name.contains("seedance-2-5") || name.contains("seedance-2.5");
    // Muse uses the gateway's public model contract, including its strict image limit.
    let (durations, frames, images, videos, audio, total) = if name.contains("muse-video") {
        ((5..=30).collect(), 1, 3, 0, 0, 3)
    } else if extended {
        ((5..=30).collect(), 2, 30, 10, 10, 50)
    } else if seedance(&name) {
        ((5..=15).collect(), 2, 9, 3, 3, 15)
    } else if name.contains("sora") {
        (vec![4, 8, 12], 0, 1, 0, 0, 1)
    } else if name.contains("veo") {
        if name.contains("components") {
            (vec![8], 0, 3, 0, 0, 3)
        } else {
            (vec![8], 2, 0, 0, 0, 0)
        }
    } else if name.contains("happyhorse") {
        ((5..=15).collect(), 1, 9, 0, 0, 9)
    } else if name == "gemini-omni" {
        (vec![4, 6, 8, 10], 2, 7, 1, 0, 7)
    } else if name.contains("gemini") || name.contains("omni") {
        (vec![4, 6, 8, 10], 2, 7, 0, 0, 7)
    } else if name.contains("grok") {
        (vec![6, 10, 12, 16, 20, 30], 0, 3, 0, 0, 3)
    } else if name.contains("vidu") {
        ((5..=15).collect(), 2, 1, 0, 0, 1)
    } else if name.contains("kling") && name.contains("o3") {
        ((5..=15).collect(), 0, 1, 0, 0, 1)
    } else if name.contains("kling") {
        ((5..=15).collect(), 2, 0, 0, 0, 0)
    } else {
        (vec![4, 5, 6, 8, 10, 12, 15], 2, 0, 0, 0, 0)
    };
    let mut modes = Vec::new();
    if total > 0 {
        modes.push("reference");
    }
    if frames > 0 {
        modes.push("frames");
    }
    if !(name.contains("veo") && name.contains("components")) {
        modes.push("text");
    }
    let (ratios, resolutions) = if name.contains("muse-video") {
        (
            vec!["9:16", "16:9", "1:1", "3:4", "4:3"],
            vec!["720p", "1080p", "4k"],
        )
    } else {
        (vec!["9:16", "16:9"], vec!["720p"])
    };
    Profile {
        id: id.to_owned(),
        durations,
        frames,
        images,
        videos,
        audio,
        total,
        video_edit: (name == "gemini-omni").then_some(VideoEdit {
            min_images: 1,
            max_images: 5,
        }),
        modes,
        ratios,
        resolutions,
    }
}

pub async fn catalog(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    let s = ai::load_settings(&state, user.tenant_id).await?;
    let mut ids = BTreeSet::new();
    let mut listed = false;
    if !s.api_key.is_empty() && !s.base_url.is_empty() {
        let response = state
            .http
            .get(format!("{}/v1/models", s.base_url.trim_end_matches('/')))
            .bearer_auth(&s.api_key)
            .timeout(Duration::from_secs(6))
            .send()
            .await;
        if let Ok(r) = response.and_then(|r| r.error_for_status()) {
            if let Ok(data) = r.json::<Value>().await {
                if let Some(rows) = data["data"].as_array() {
                    listed = true;
                    for row in rows {
                        let Some(id) = row["id"].as_str() else {
                            continue;
                        };
                        let name = id.to_lowercase();
                        let tagged = ["supported_endpoint_types", "output_modalities"]
                            .iter()
                            .any(|k| {
                                row[*k].as_array().is_some_and(|a| {
                                    a.iter()
                                        .any(|v| v.as_str().is_some_and(|s| s.contains("video")))
                                })
                            });
                        if tagged
                            || name == "gemini-omni"
                            || [
                                "video",
                                "seedance",
                                "sd-2-5",
                                "sora",
                                "veo",
                                "hailuo",
                                "happyhorse",
                                "vidu",
                                "kling",
                            ]
                            .iter()
                            .any(|k| name.contains(k))
                        {
                            ids.insert(id.to_owned());
                        }
                    }
                }
            }
        }
    }
    if !listed {
        ids.extend(PRESETS.iter().map(|s| s.to_string()));
    }
    if !s.video_model.trim().is_empty() {
        ids.insert(s.video_model.clone());
    }
    let models: Vec<_> = ids.iter().map(|id| profile(id)).collect();
    Ok(ok(
        json!({"models":models,"source":if listed {"gateway"} else {"presets"}}),
    ))
}

impl Profile {
    pub fn check(
        &self,
        mode: &str,
        ratio: &str,
        resolution: &str,
        duration: u8,
        assets: &[Asset],
    ) -> ApiResult<()> {
        if !self.modes.contains(&mode)
            || !self.ratios.contains(&ratio)
            || !self.resolutions.contains(&resolution)
            || !self.durations.contains(&duration)
        {
            return Err(ApiError::bad("该模型不支持所选生成方式或参数"));
        }
        let count = |kind: &str| assets.iter().filter(|a| a.kind == kind).count();
        if mode == "reference" && count("video") > 0 {
            if let Some(edit) = &self.video_edit {
                if !(edit.min_images..=edit.max_images).contains(&count("image")) {
                    return Err(ApiError::bad(format!(
                        "视频编辑需要搭配 {} 至 {} 张参考图",
                        edit.min_images, edit.max_images
                    )));
                }
            }
        }
        let valid = match mode {
            "text" => assets.is_empty(),
            "frames" => {
                !assets.is_empty() && count("image") == assets.len() && assets.len() <= self.frames
            }
            "reference" => {
                !assets.is_empty()
                    && assets.len() <= self.total
                    && count("image") <= self.images
                    && count("video") <= self.videos
                    && count("audio") <= self.audio
                    && count("image") + count("video") + count("audio") == assets.len()
            }
            _ => false,
        };
        if !valid {
            if mode == "reference" && self.audio == 0 && self.videos == 0 {
                return Err(ApiError::bad(format!(
                    "{} 仅支持图片参考，请选择 1 至 {} 张图片。",
                    self.id,
                    self.images.min(self.total)
                )));
            }
            return Err(ApiError::bad("素材类型或数量与所选生成方式不符"));
        }
        Ok(())
    }
}

pub fn apply_assets(payload: &mut Value, model: &str, mode: &str, assets: &[Asset]) {
    let id = model.to_lowercase();
    if id.contains("muse-video") {
        payload["size"] = payload["aspect_ratio"].clone();
    }
    if mode == "frames" {
        payload["mode"] = json!("i2v");
        if id.contains("vidu") && assets.len() == 2 {
            payload["mode"] = json!("first_last");
            payload["image_urls"] = json!([assets[0].url, assets[1].url]);
        } else if id.contains("muse-video") {
            payload["image_url"] = json!(assets[0].url);
        } else {
            for key in ["image", "image_url", "first_frame_url"] {
                payload[key] = json!(assets[0].url);
            }
            if let Some(last) = assets.get(1) {
                for key in ["end_frame_url", "last_frame_url"] {
                    payload[key] = json!(last.url);
                }
            }
        }
    } else if mode == "reference" {
        payload["mode"] = json!("r2v");
        if id == "gemini-omni" && assets.iter().any(|a| a.kind == "video") {
            payload["mode"] = json!("edit");
            let mut content = vec![json!({"type":"text","text":payload["prompt"]})];
            for a in assets {
                let key = format!("{}_url", a.kind);
                content.push(json!({"type":key, (key.clone()):{"url":a.url}}));
            }
            payload["content"] = json!(content);
        } else if seedance(&id) {
            payload["mode"] = json!("reference_material");
            let mut content = vec![json!({"type":"text","text":payload["prompt"]})];
            for a in assets {
                let key = format!("{}_url", a.kind);
                content.push(json!({"type":key, (key.clone()):{"url":a.url}, "role":format!("reference_{}",a.kind)}));
            }
            payload["content"] = json!(content);
        } else if id.contains("muse-video") {
            // The gateway decodes Muse reference images as ordered URL strings.
            payload["images"] = json!(assets.iter().map(|asset| &asset.url).collect::<Vec<_>>());
        } else {
            for (kind, plural, alias) in [
                ("image", "image_urls", "reference_images"),
                ("video", "video_urls", "reference_videos"),
                ("audio", "audio_urls", "reference_audio"),
            ] {
                let urls: Vec<_> = assets
                    .iter()
                    .filter(|a| a.kind == kind)
                    .map(|a| &a.url)
                    .collect();
                if !urls.is_empty() {
                    payload[plural] = json!(urls);
                    payload[alias] = json!(urls);
                }
            }
        }
    }
}
