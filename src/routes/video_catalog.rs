//! Interpret the gateway's authorized model list and public model descriptions.
use super::video_capabilities;
use super::video_models::{profile, Capabilities, Profile};
use regex_lite::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::BTreeMap, sync::LazyLock, time::Duration};

#[derive(Serialize, Deserialize)]
pub struct Variant {
    pub capabilities: Capabilities,
    pub model: String,
    pub resolution: String,
    pub durations: Vec<u8>,
}

static SUFFIX: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)[-_](\d{3,4}p|[1248]k)$").unwrap());
static SECONDS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"(?i)([0-9]{1,3})(?:\s*(?:秒|seconds?|s)?\s*[-~～–—至到]\s*([0-9]{1,3})|((?:\s*(?:秒|seconds?|s)?\s*(?:、|,|/|或|和|or|and)\s*[0-9]{1,3})+))?\s*(?:秒|seconds?\b|s\b)"
).unwrap()
});

pub fn split_id(id: &str) -> (&str, String) {
    if let Some(c) = SUFFIX.captures(id) {
        return (&id[..c.get(0).unwrap().start()], c[1].to_ascii_lowercase());
    }
    (
        id,
        if id.eq_ignore_ascii_case("minimax-h3") {
            "2k"
        } else {
            "720p"
        }
        .into(),
    )
}

fn reference_seconds(text: &str) -> Option<u16> {
    let lower = text.to_lowercase();
    lower.split(['；',';', '。','，','\n']).filter_map(|clause| {
        let markers = ["参考视频","输入视频","视频参考","参考音视频","reference video","video reference","input video","source video"];
        let pos = markers.iter().filter_map(|tag|clause.rfind(tag)).max()?;
        let tail = &clause[pos..];
        let end = ["生成","输出","generate","output","参考音频","reference audio"].iter()
            .filter_map(|tag|tail.find(tag)).min().unwrap_or(tail.len());
        let cap = SECONDS.captures(&tail[..end])?;
        if tail[..cap.get(0)?.start()].contains("至少") && cap.get(2).is_none() {return None;}
        cap.get(0)?.as_str().split(|c:char| !c.is_ascii_digit()).filter_map(|n|n.parse::<u16>().ok()).max().filter(|n|*n>0)
    }).min()
}

fn seconds(text: &str, fallback: &[u8]) -> Vec<u8> {
    let mut best = (0, Vec::new());
    let lower = text.to_lowercase();
    for clause in lower.split(['；', ';', '。', '，', '\n']) {
        for m in SECONDS.captures_iter(clause) {
            let start = m.get(0).unwrap().start();
            let prefix = clause[..start].trim_end();
            let output = ["生成", "输出时长", "output", "generate"]
                .iter()
                .filter_map(|w| prefix.rfind(w))
                .max();
            let input = [
                "参考视频",
                "参考音频",
                "输入时长",
                "单段",
                "每段",
                "各自累计",
                "input duration",
                "reference audio",
                "reference video",
            ]
            .iter()
            .filter_map(|w| prefix.rfind(w))
            .max();
            if input.is_some() && input >= output {
                continue;
            }
            let Some(first) = m[1].parse::<u8>().ok().filter(|v| *v > 0) else {
                continue;
            };
            let (rank, values) = if let Some(end) = m.get(2) {
                let Ok(end) = end.as_str().parse::<u8>() else {
                    continue;
                };
                if first > end {
                    continue;
                }
                (4, (first..=end).collect())
            } else if let Some(list) = m.get(3) {
                let mut values = vec![first];
                values.extend(
                    list.as_str()
                        .split(|c: char| !c.is_ascii_digit())
                        .filter_map(|n| n.parse::<u8>().ok())
                        .filter(|n| *n > 0),
                );
                (3, values)
            } else if ["最长", "最多", "最高", "up to"]
                .iter()
                .any(|s| prefix.ends_with(s))
            {
                let min = fallback.first().copied().unwrap_or(first).min(first);
                (1, (min..=first).collect())
            } else {
                (2, vec![first])
            };
            let rank = rank + if output.is_some() { 8 } else { 0 };
            if rank > best.0 {
                best = (rank, values);
            }
        }
    }
    if best.1.is_empty() {
        return fallback.to_vec();
    }
    best.1.sort_unstable();
    best.1.dedup();
    best.1
}

fn field<'a>(row: &'a Value, key: &str) -> &'a str {
    row[key].as_str().unwrap_or_default().trim()
}

fn video(row: &Value, id: &str, meta: &Value) -> bool {
    let name = id.to_ascii_lowercase();
    let tagged = [meta, row].iter().any(|r| {
        ["supported_endpoint_types", "output_modalities"]
            .iter()
            .any(|k| {
                r[*k].as_array().is_some_and(|v| {
                    v.iter().any(|t| {
                        t.as_str()
                            .is_some_and(|s| s.to_ascii_lowercase().contains("video"))
                    })
                })
            })
    });
    let tags = field(meta, "tags");
    tagged
        || tags.contains("视频")
        || tags.to_ascii_lowercase().contains("video")
        || [
            "video",
            "seedance",
            "sd-2-",
            "sora",
            "veo",
            "hailuo",
            "happyhorse",
            "vidu",
            "kling",
            "minimax-h3",
            "happywan",
            "wan-3.",
            "magi-2",
            "omni-flash",
        ]
        .iter()
        .any(|k| name.contains(k))
        || name == "gemini-omni"
}

fn resolution_order(value: &str) -> u32 {
    match value {
        "1k" => 1024,
        "2k" => 1440,
        "4k" => 2160,
        "8k" => 4320,
        _ => value.trim_end_matches('p').parse().unwrap_or(u32::MAX),
    }
}

pub fn interpret(rows: &[Value], pricing: &Value) -> Vec<Profile> {
    let metadata: BTreeMap<_, _> = pricing["data"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|r| (field(r, "model_name"), r))
        .collect();
    let vendors: BTreeMap<_, _> = pricing["vendors"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| Some((v["id"].as_i64()?, v)))
        .collect();
    let mut groups = BTreeMap::new();
    // Visiting bare IDs first also makes duplicate aliases for the same resolution deterministic.
    let ordered: BTreeMap<_, _> = rows
        .iter()
        .filter_map(|r| Some((r["id"].as_str().or_else(|| r["model_name"].as_str())?, r)))
        .collect();
    for (id, row) in ordered {
        let (base, resolution) = split_id(id);
        // Older gateway IDs share the public alias's description and branding.
        // Keep the authorized ID itself for submission.
        let public = match base {
            "doubao-seedance-2-0-260128" => Some("sd-2-0"),
            "doubao-seedance-2-0-fast-260128" => Some("sd-2-0-fast"),
            "doubao-seedance-2-0-mini-260615" => Some("sd-2-0-mini"),
            "happyhorse-1.0-t2v" | "happyhorse-1.0-i2v" | "happyhorse-1.0-r2v" => {
                Some("happyhorse-1.0")
            }
            _ => None,
        };
        let alias = public.map(|name| format!("{}{}", name, &id[base.len()..]));
        let meta = metadata
            .get(id)
            .or_else(|| alias.as_deref().and_then(|name| metadata.get(name)))
            .copied()
            .unwrap_or(row);
        if !video(row, id, meta) {
            continue;
        }
        let group = groups
            .entry(base.to_owned())
            .or_insert_with(|| profile(base));
        if group.variants.iter().any(|v| v.resolution == resolution) {
            continue;
        }
        let vendor = meta["vendor_id"]
            .as_i64()
            .and_then(|i| vendors.get(&i).copied())
            .unwrap_or(&Value::Null);
        if group.vendor.is_empty() {
            group.vendor = [field(vendor, "name"), field(row, "owned_by")]
                .into_iter()
                .find(|s| !s.is_empty())
                .unwrap_or("")
                .into();
        }
        if group.vendor_icon.is_empty() {
            group.vendor_icon = field(vendor, "icon").into();
        }
        if base.starts_with("agnes-") {
            if field(vendor, "name").is_empty() {
                group.vendor = "Agnes AI".into();
            }
            if group.vendor_icon.is_empty() {
                group.vendor_icon = "Agnes".into();
            }
        }
        if group.icon.is_empty() {
            group.icon = field(meta, "icon").into();
            if group.icon.is_empty() && base.starts_with("agnes-") {
                group.icon = "Agnes".into();
            }
        }
        let description = [field(meta, "description"), field(row, "description")]
            .into_iter()
            .find(|s| !s.is_empty())
            .unwrap_or("");
        let parent = metadata
            .get(public.unwrap_or(base))
            .map(|row| field(row, "description"))
            .unwrap_or("");
        let mut caps = group.caps.clone();
        if parent != description {
            video_capabilities::apply(&mut caps, parent);
        }
        video_capabilities::apply(&mut caps, description);
        video_capabilities::restrict_mode_alias(&mut caps, base);
        caps.max_reference_video_seconds = reference_seconds(description).or_else(|| reference_seconds(parent)).or(caps.max_reference_video_seconds);
        let durations = seconds(description, &seconds(parent, &group.durations));
        group.variants.push(Variant {
            capabilities: caps,
            model: id.to_owned(),
            resolution,
            durations,
        });
    }
    for g in groups.values_mut() {
        if g.vendor.is_empty() {
            g.vendor = "其他供应商".into();
        }
        g.variants.sort_by_key(|v| resolution_order(&v.resolution));
        if let Some(default) = g
            .variants
            .iter()
            .find(|v| v.model == g.id)
            .or_else(|| g.variants.first())
        {
            g.caps = default.capabilities.clone();
        }
        g.resolutions = g.variants.iter().map(|v| v.resolution.clone()).collect();
        g.durations = g
            .variants
            .iter()
            .flat_map(|v| v.durations.iter().copied())
            .collect();
        g.durations.sort_unstable();
        g.durations.dedup();
        g.apply_route_contract();
    }
    groups.into_values().collect()
}

pub async fn fetch(
    client: &reqwest::Client,
    base: &str,
    key: Option<&str>,
) -> anyhow::Result<Vec<Profile>> {
    let base = base.trim_end_matches('/');
    let get = |path: &str| {
        let mut req = client
            .get(format!("{base}{path}"))
            .timeout(Duration::from_secs(7));
        if let Some(token) = key {
            req = req.bearer_auth(token);
        }
        async move { req.send().await?.error_for_status()?.json::<Value>().await }
    };
    if key.is_some() {
        let (listed, pricing) = tokio::join!(get("/v1/models"), get("/api/pricing"));
        let list = listed?;
        let rows = list["data"]
            .as_array()
            .ok_or_else(|| anyhow::anyhow!("无可用的网关模型目录"))?;
        let metadata = match pricing {
            Ok(p) if p["data"].is_array() => p,
            // A models-only gateway can still use its model rows and our version-specific rules.
            Err(e) if e.status() == Some(reqwest::StatusCode::NOT_FOUND) => Value::Null,
            _ => anyhow::bail!("模型描述目录暂不可用"),
        };
        Ok(interpret(rows, &metadata))
    } else {
        let pricing = get("/api/pricing").await?;
        let rows = pricing["data"]
            .as_array()
            .ok_or_else(|| anyhow::anyhow!("上游缺少模型描述目录"))?;
        Ok(interpret(rows, &pricing))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_output_seconds_without_reference_media_lengths() {
        assert_eq!(reference_seconds("参考视频时长均为 2～30 秒；支持生成 3~16秒"), Some(30));
        assert_eq!(reference_seconds("输出视频最多 16 秒；参考音频 2～30 秒"), None);
        let fallback = [2, 5, 10];
        for description in [
            "每段音频 3～12 秒；支持生成 3～16 秒视频",
            "参考视频时长均为 2～30 秒；支持生成 3~16秒",
            "生成 3–16 seconds；单段 2～30 秒",
        ] {
            assert_eq!(
                seconds(description, &fallback),
                (3..=16).collect::<Vec<_>>()
            );
        }
        assert_eq!(seconds("仅提交 6 秒或 10 秒", &fallback), vec![6, 10]);
        assert_eq!(
            seconds(
                "支持 5、8、10 秒单视频，以及最高 30 秒多镜头拼接视频",
                &fallback
            ),
            vec![5, 8, 10]
        );
        assert_eq!(
            seconds("最长 30 秒", &fallback),
            (2..=30).collect::<Vec<_>>()
        );
        assert_eq!(
            seconds("支持 720p，16:9，参考视频为 2～30 秒", &fallback),
            fallback
        );
        assert_eq!(
            split_id("sd-2-0-fast-1080P"),
            ("sd-2-0-fast", "1080p".into())
        );
        assert_eq!(split_id("minimax-h3"), ("minimax-h3", "2k".into()));
    }
}
