//! Read generation modes and reference limits from upstream catalog descriptions.
use super::video_models::Capabilities;
use regex_lite::Regex;
use std::sync::LazyLock;

static MATERIAL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"(?i)(\d{1,3})(?:\s*[-~～–—至到]\s*(\d{1,3}))?\s*(?:张|段|个|份|条)?\s*(?:mp3\s*)?(?:参考\s*|reference\s+)?(图(?:片|像)?|视频|音频|images?|videos?|audio(?: clips?)?)"
).unwrap()
});
static TOTAL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"(?i)(?:总素材数|素材总数|总计|合计|共|total(?: of)?)\s*(?:最多|不能超过|不超过|上限为|上限|为|[:：])?\s*(\d{1,3})"
).unwrap()
});
static DECLARATION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"(?i)不支持|仅支持|只支持|仅限|仅可|支持|does not support|not supported|only supports?|supports?"
).unwrap()
});

fn any(text: &str, words: &[&str]) -> bool {
    words.iter().any(|w| text.contains(w))
}

#[derive(Default)]
struct Excluded {
    text: bool,
    frames: bool,
    reference: bool,
    media: [bool; 3],
}

fn modes(caps: &mut Capabilities, segment: &str, declaration: &str, denied: &mut Excluded) {
    let image = any(
        segment,
        &[
            "图片",
            "参考图",
            "单图",
            "多图",
            "图像",
            "image reference",
            "reference image",
        ],
    );
    let video = any(
        segment,
        &[
            "参考视频",
            "视频参考",
            "视频及音频",
            "视频和音频",
            "视频编辑",
            "reference video",
            "video reference",
        ],
    );
    let audio = any(segment, &["音频", "audio"]);
    let text = any(
        segment,
        &[
            "文生",
            "文本",
            "纯文字",
            "text-to-video",
            "text to video",
            "t2v",
        ],
    );
    let ends = any(
        segment,
        &[
            "首尾帧",
            "尾帧",
            "first and last",
            "first/last",
            "last frame",
            "last-frame",
        ],
    );
    let frames =
        ends || any(
            segment,
            &[
                "首帧",
                "first frame",
                "first-frame",
                "image-to-video",
                "i2v",
            ],
        ) || segment.replace("参考图生视频", "").contains("图生");
    let references = any(
        segment,
        &["参考", "reference", "全能", "多模态", "视频编辑", "r2v"],
    );
    let negative = matches!(declaration, "不支持" | "does not support" | "not supported");
    if negative {
        denied.text |= text;
        denied.frames |= frames;
        denied.reference |= references && !(image || video || audio);
        for (flag, found) in denied.media.iter_mut().zip([image, video, audio]) {
            *flag |= found;
        }
        return;
    }
    let only = any(declaration, &["仅", "只", "only"]) && (text || frames || references);
    if only {
        denied.text |= !text;
        denied.frames |= !frames;
        denied.reference |= !references;
        if references && (image || video || audio) {
            for (flag, present) in denied.media.iter_mut().zip([image, video, audio]) {
                *flag |= !present;
            }
        }
    }
    if text && !caps.modes.contains(&"text") {
        caps.modes.push("text");
    }
    if ends {
        caps.frames = 2;
    } else if frames {
        caps.frames = if only { 1 } else { caps.frames.max(1) };
    }
    if references {
        if image || !(video || audio) {
            caps.images = caps.images.max(1);
        }
        if video {
            caps.videos = caps.videos.max(1);
        }
        if audio {
            caps.audio = caps.audio.max(1);
        }
    }
    if any(
        segment,
        &["需要首帧", "必须提供首帧", "requires a first frame"],
    ) {
        denied.text = true;
    }
}

pub fn apply(caps: &mut Capabilities, description: &str) {
    if description.trim().is_empty() {
        return;
    }
    let s = description.to_lowercase();
    let previous_sum = caps.images + caps.videos + caps.audio;
    let mut denied = Excluded::default();
    for clause in s.split(['。', '；', ';', '，', '\n']) {
        let mut start = 0;
        let mut declaration = "";
        for marker in DECLARATION.find_iter(clause) {
            modes(
                caps,
                &clause[start..marker.start()],
                declaration,
                &mut denied,
            );
            start = marker.end();
            declaration = marker.as_str();
        }
        modes(caps, &clause[start..], declaration, &mut denied);
        for m in MATERIAL.captures_iter(clause) {
            let prefix = &clause[..m.get(0).unwrap().start()];
            // A model version such as “Hailuo 2.3 视频生成模型” is not a reference count.
            if prefix.ends_with(['.', '-', '_'])
                || any(
                    prefix.trim_end().split_whitespace().last().unwrap_or(""),
                    &["每次输出", "每次生成"],
                )
            {
                continue;
            }
            let first = m[1].parse::<usize>().unwrap();
            let upper = m.get(2).map(|v| v.as_str().parse::<usize>().unwrap());
            let word = &m[3];
            let index = if word.starts_with('图') || word.starts_with("image") {
                0
            } else if word.starts_with("视频") || word.starts_with("video") {
                1
            } else {
                2
            };
            let min_only = [
                "至少",
                "至少需要",
                "最少",
                "minimum of",
                "at least",
                "requires",
            ]
            .iter()
            .any(|w| prefix.trim_end().ends_with(w));
            if min_only || upper.is_some() {
                caps.minimum[index] = first;
            }
            let max = match index {
                0 => &mut caps.images,
                1 => &mut caps.videos,
                _ => &mut caps.audio,
            };
            if min_only && upper.is_none() {
                *max = (*max).max(first);
            } else {
                *max = upper.unwrap_or(first);
            }
        }
    }
    let mut maxima = [caps.images, caps.videos, caps.audio];
    for (i, max) in maxima.iter_mut().enumerate() {
        if denied.reference || denied.media[i] {
            *max = 0;
            caps.minimum[i] = 0;
        }
    }
    [caps.images, caps.videos, caps.audio] = maxima;
    let sum = maxima.iter().sum::<usize>();
    let inherited = if caps.total < previous_sum {
        caps.total.min(sum)
    } else {
        sum
    };
    caps.total = TOTAL
        .captures(&s)
        .and_then(|m| m[1].parse::<usize>().ok())
        .unwrap_or(inherited)
        .min(sum);
    if denied.frames {
        caps.frames = 0;
    }
    let text = caps.modes.contains(&"text") && !denied.text;
    caps.modes.clear();
    if caps.total > 0 {
        caps.modes.push("reference");
    }
    if caps.frames > 0 {
        caps.modes.push("frames");
    }
    if text {
        caps.modes.push("text");
    }
}

pub fn restrict_mode_alias(caps: &mut Capabilities, name: &str) {
    let suffix = name.rsplit('-').next();
    let mode = match suffix {
        Some("i2v") => "frames",
        Some("r2v") => "reference",
        Some("t2v") => "text",
        _ => return,
    };
    caps.modes.retain(|m| *m == mode);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routes::video_models::profile;

    #[test]
    fn reads_modes_counts_and_explicit_reference_exclusions() {
        let mut c = profile("unlisted-video").caps;
        apply(
            &mut c,
            "支持文生、首尾帧及多模态参考；最多 50 张图、10 段视频、10 段音频，共 60 份素材。",
        );
        assert_eq!(c.modes, ["reference", "frames", "text"]);
        assert_eq!(
            [c.images, c.videos, c.audio, c.total, c.frames],
            [50, 10, 10, 60, 2]
        );
        apply(&mut c, "支持单图与多图参考，至少需要 1 张图片，最多支持 15 张参考图及 3 段 MP3 参考音频；暂不支持参考视频、纯文生及指定首尾帧");
        assert_eq!(c.modes, ["reference"]);
        assert_eq!([c.images, c.videos, c.audio, c.total], [15, 0, 3, 18]);
        assert_eq!(c.minimum, [1, 0, 0]);
    }

    #[test]
    fn distinguishes_version_numbers_and_compact_reference_counts() {
        let mut c = profile("hailuo-2.3").caps;
        apply(
            &mut c,
            "MiniMax Hailuo 2.3 视频生成模型，需要首帧图片，仅提交 6 秒或 10 秒",
        );
        assert_eq!(c.modes, ["frames"]);
        let mut c = profile("new-video").caps;
        apply(&mut c, "支持10图5音频5视频。");
        assert_eq!([c.images, c.videos, c.audio, c.total], [10, 5, 5, 20]);
    }
}
