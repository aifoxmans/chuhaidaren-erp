use super::video_catalog::{self, Variant};
use crate::{
    ai,
    error::{ApiError, ApiResult},
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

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

#[derive(Clone, Serialize, Deserialize)]
pub struct Asset {
    pub kind: String,
    pub url: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct VideoEdit {
    min_images: usize,
    pub(super) max_images: usize,
}

#[derive(Serialize, Deserialize)]
pub struct Profile {
    pub id: String,
    pub durations: Vec<u8>,
    pub ratios: Vec<String>,
    pub resolutions: Vec<String>,
    pub vendor: String,
    pub vendor_icon: String,
    pub icon: String,
    pub variants: Vec<Variant>,
    #[serde(flatten)]
    pub caps: Capabilities,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Capabilities {
    #[serde(default, skip_serializing_if="Option::is_none")]
    pub max_reference_video_seconds: Option<u16>,
    pub modes: Vec<String>,
    pub frames: usize,
    pub images: usize,
    pub videos: usize,
    pub audio: usize,
    pub total: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video_edit: Option<VideoEdit>,
    pub minimum: [usize; 3],
    pub requires_visual: bool,
    pub limit_sources: [String; 4],
    pub reference_doc: Option<String>,
}

fn seedance(id: &str) -> bool {
    id.contains("seedance") || id.starts_with("sd-2-")
}

pub fn profile(id: &str) -> Profile {
    let name = id.to_lowercase();
    let extended =
        name.contains("sd-2-5") || name.contains("seedance-2-5") || name.contains("seedance-2.5");
    // Muse uses the gateway's public model contract, including its strict image limit.
    let (durations, frames, images, videos, audio, total) = if name.contains("muse-video") {
        ((5..=30).collect(), 1, 3, 1, 0, 4)
    } else if extended && name.contains("flash") {
        ((4..=30).collect(), 2, 10, 5, 5, 20)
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
    } else if name == "omni-flash-1.2" {
        ((4..=15).collect(), 2, 10, 3, 0, 10)
    } else if name == "agnes-video-v2.0" {
        (vec![5, 10], 2, 2, 0, 0, 2)
    } else if name == "gemini-omni" {
        (vec![4, 6, 8, 10], 2, 7, 1, 0, 7)
    } else if name.contains("gemini") || name.contains("omni") {
        (vec![4, 6, 8, 10], 2, 7, 0, 0, 7)
    } else if name == "grok-imagine-video-1.5-preview" {
        ((6..=15).collect(), 1, 7, 0, 0, 7)
    } else if name.contains("grok") {
        (vec![6, 10, 12, 16, 20, 30], 0, 3, 0, 0, 3)
    } else if name == "vidu-q4" {
        ((3..=16).collect(), 0, 15, 0, 3, 18)
    } else if name.starts_with("wan-3.0") {
        ((2..=30).collect(), 2, 10, 5, 5, 20)
    } else if name == "happywan" {
        ((4..=45).collect(), 2, 50, 10, 10, 70)
    } else if name == "magi-2" {
        ((4..=30).collect(), 2, 10, 5, 5, 20)
    } else if name == "minimax-h3" {
        ((5..=15).collect(), 2, 9, 0, 3, 12)
    } else if name.starts_with("hailuo-2.3") {
        (vec![6, 10], 1, 0, 0, 0, 0)
    } else if name.starts_with("kling-4.") {
        ((4..=30).collect(), 2, 10, 5, 1, 16)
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
    if !(name.contains("veo") && name.contains("components"))
        && name != "vidu-q4"
        && !name.starts_with("hailuo-2.3")
    {
        modes.push("text");
    }
    match name.as_str() {
        "happyhorse-1.0-t2v" => modes = vec!["text"],
        "happyhorse-1.0-i2v" => modes = vec!["frames"],
        "happyhorse-1.0-r2v" => modes = vec!["reference"],
        _ => {}
    }
    let (origin, doc) = super::video_capabilities::reference_source(&name);
    Profile {
        id: id.to_owned(),
        durations,
        caps: Capabilities {
            max_reference_video_seconds: (name == "gemini-omni").then_some(10),
            frames,
            images,
            videos,
            audio,
            total,
            video_edit: (name == "gemini-omni").then_some(VideoEdit {
                min_images: 1,
                max_images: 5,
            }),
            modes: modes.into_iter().map(str::to_owned).collect(),
            minimum: [usize::from(name == "vidu-q4"), 0, 0],
            requires_visual: seedance(&name) && !extended || name == "minimax-h3",
            limit_sources: std::array::from_fn(|_| origin.to_owned()),
            reference_doc: doc.map(str::to_owned),
        },
        ratios: ["9:16", "16:9", "1:1", "3:4", "4:3", "21:9"]
            .map(str::to_owned)
            .to_vec(),
        resolutions: vec![],
        vendor: String::new(),
        vendor_icon: String::new(),
        icon: String::new(),
        variants: vec![],
    }
}

pub(super) fn presets(settings: &ai::AiSettings) -> Vec<Profile> {
    let mut ids = PRESETS.to_vec();
    if !settings.video_model.is_empty() {
        ids.push(settings.video_model.trim());
    }
    let rows = ids
        .iter()
        .map(|id| json!({"id":id, "output_modalities":["video"]}))
        .collect::<Vec<_>>();
    video_catalog::interpret(&rows, &Value::Null)
}

impl Profile {
    /// The gateway's Muse catalog lists sample durations and omits its video input.
    /// Keep the verified route contract on both newly synced and persisted catalogs.
    pub(super) fn apply_route_contract(&mut self) {
        if !self.id.eq_ignore_ascii_case("muse-video") {
            return;
        }
        let contract = profile(&self.id);
        let reference_seconds=self.caps.max_reference_video_seconds;
        self.caps = contract.caps;
        self.caps.max_reference_video_seconds=reference_seconds;
        self.durations = contract.durations;
        for variant in &mut self.variants {
            let limit=variant.capabilities.max_reference_video_seconds;
            variant.capabilities = self.caps.clone();
            variant.capabilities.max_reference_video_seconds=limit;
            variant.durations = self.durations.clone();
        }
    }

    pub fn check(
        &self,
        mode: &str,
        ratio: &str,
        resolution: &str,
        duration: u8,
        assets: &[Asset],
    ) -> ApiResult<()> {
        let caps = self
            .variants
            .iter()
            .find(|v| v.resolution == resolution)
            .map(|v| &v.capabilities)
            .unwrap_or(&self.caps);
        if !caps.modes.iter().any(|m| m == mode)
            || !self.ratios.iter().any(|r| r == ratio)
            || !self.resolutions.iter().any(|v| v == resolution)
            || !self.durations.contains(&duration)
        {
            return Err(ApiError::bad("该模型不支持所选生成方式或参数"));
        }
        let count = |kind: &str| assets.iter().filter(|a| a.kind == kind).count();
        if mode == "reference" {
            if caps.requires_visual && count("audio") > 0 && count("image") + count("video") == 0 {
                return Err(ApiError::bad("音频参考需搭配图片或视频"));
            }
            for ((kind, label), min) in [
                ("image", "张图片"),
                ("video", "段视频"),
                ("audio", "段音频"),
            ]
            .into_iter()
            .zip(caps.minimum)
            {
                if count(kind) < min {
                    return Err(ApiError::bad(format!("参考生成至少需要 {min} {label}")));
                }
            }
        }
        if mode == "reference" && count("video") > 0 {
            if let Some(edit) = &caps.video_edit {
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
                !assets.is_empty() && count("image") == assets.len() && assets.len() <= caps.frames
            }
            "reference" => {
                !assets.is_empty()
                    && assets.len() <= caps.total
                    && count("image") <= caps.images
                    && count("video") <= caps.videos
                    && count("audio") <= caps.audio
                    && count("image") + count("video") + count("audio") == assets.len()
            }
            _ => false,
        };
        if !valid {
            if mode == "reference" && self.id.eq_ignore_ascii_case("muse-video") {
                return Err(ApiError::bad(format!(
                    "muse-video 参考素材最多支持 {} 张图片和 {} 段视频，请检查素材类型和数量。",
                    caps.images, caps.videos
                )));
            }
            if mode == "reference" && caps.audio == 0 && caps.videos == 0 {
                return Err(ApiError::bad(format!(
                    "{} 仅支持图片参考，请选择 1 至 {} 张图片。",
                    self.id,
                    caps.images.min(caps.total)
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
    if id == "agnes-video-v2.0" && !assets.is_empty() {
        payload["extra_body"] = json!({"image":assets.iter().map(|a|&a.url).collect::<Vec<_>>()});
        if mode == "frames" && assets.len() > 1 {
            payload["extra_body"]["mode"] = json!("keyframes");
        }
    }
    if mode == "frames" {
        payload["mode"] = json!("i2v");
        if id.contains("vidu") && assets.len() == 2 {
            payload["mode"] = json!("first_last");
            payload["image_urls"] = json!([assets[0].url, assets[1].url]);
        } else if id.contains("muse-video") {
            payload["image_url"] = json!(assets[0].url);
            if let Some(last) = assets.get(1) {
                payload["last_frame_url"] = json!(last.url);
                payload["end_frame_url"] = json!(last.url);
            }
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
            for (kind, field) in [("image", "images"), ("video", "videos")] {
                let urls: Vec<_> = assets
                    .iter()
                    .filter(|a| a.kind == kind)
                    .map(|a| &a.url)
                    .collect();
                if !urls.is_empty() {
                    payload[field] = json!(urls);
                }
            }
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
