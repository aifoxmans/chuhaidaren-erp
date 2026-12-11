use super::*;
use crate::ai::decrypt_key;
use serde::Serialize;
use std::time::Duration;

#[derive(Debug, Serialize)]
pub(super) struct Work {
    pub id: String,
    pub title: String,
    pub author: String,
    pub region: Option<String>,
    pub duration: Option<i32>,
    pub posted: Option<i64>,
    pub cover: Option<String>,
    pub sound: Option<String>,
    pub commerce: &'static str,
    pub views: Option<i64>,
    pub likes: Option<i64>,
    pub shares: Option<i64>,
    pub collects: Option<i64>,
    pub comments: Option<i64>,
}
fn num(v: &Value) -> Option<i64> {
    v.as_i64()
        .or_else(|| v.as_str()?.parse().ok())
        .filter(|x| *x >= 0)
}
fn string(v: &Value) -> Option<String> {
    v.as_str().filter(|v| !v.is_empty()).map(str::to_owned)
}
pub(super) fn parse(raw: &Value, short: bool) -> Option<Work> {
    let v = raw.get("aweme_info").unwrap_or(raw);
    let id = ["video_id", "id", "aweme_id"]
        .iter()
        .filter_map(|k| v.get(k))
        .find_map(|v| {
            let id = string(v).or_else(|| v.as_u64().map(|i| i.to_string()))?;
            ((15..=25).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit())).then_some(id)
        })?;
    let count = |key: &str| num(&v[key]).or_else(|| num(&v["statistics"][key]));
    let image = string(&v["cover"])
        .or_else(|| string(&v["origin_cover"]))
        .or_else(|| string(&v["video"]["cover"]["url_list"][0]));
    let cover = image.filter(|u| {
        reqwest::Url::parse(u).is_ok_and(|url| {
            url.scheme() == "https" && url.username().is_empty() && url.password().is_none()
        })
    });
    let anchor = v["anchors"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|a| a["type"] == 33 || a["type"] == "product" || a.get("product_id").is_some());
    let commerce =
        if v["is_ad"] == true || num(&v["commerce_info"]["is_diversion_ad"]).unwrap_or(0) > 0 {
            "ad"
        } else if anchor || num(&v["commerce_info"]["branded_content_type"]).unwrap_or(0) > 0 {
            "commercial"
        } else if v["is_ad"] == false {
            "unmarked"
        } else {
            "unknown"
        };
    Some(Work {
        id,
        title: string(&v["title"])
            .or_else(|| string(&v["desc"]))
            .unwrap_or_default()
            .chars()
            .take(4000)
            .collect(),
        author: string(&v["author"]["unique_id"])
            .or_else(|| string(&v["author"]["uniqueId"]))
            .unwrap_or_default(),
        region: string(&v["region"]),
        posted: num(&v["create_time"]).filter(|n| *n > 0 && *n < 4102444800),
        duration: if short {
            num(&v["duration"])
        } else {
            num(&v["video"]["duration"]).map(|x| x / 1000)
        }
        .and_then(|n| i32::try_from(n).ok()),
        sound: [v.pointer("/music_info/title"),v.pointer("/music/title"),v.get("music_title"),v.pointer("/music_info/author")].into_iter().flatten().filter_map(Value::as_str).find(|s|!s.trim().is_empty()).map(|s|s.chars().take(300).collect()),
        cover,
        commerce,
        views: count("play_count"),
        likes: count("digg_count"),
        shares: count("share_count"),
        collects: count("collect_count"),
        comments: count("comment_count"),
    })
}

pub(super) struct Reply {
    pub data: Value,
    pub count: usize,
}
pub(super) async fn fetch(
    s: &AppState,
    t: Uuid,
    batch: Uuid,
    p: &str,
    path: &str,
    params: &[(&str, String)],
    max_cost: i64,
) -> ApiResult<Reply> {
    // Reserve using the higher published entry-tier dollar price per credit.
    let max_cost = if p == "shortvid" {
        max_cost * 12 / 10
    } else {
        max_cost
    };
    let mut tx = s.pool.begin().await?;
    let rule:Option<(i32,i64,String)>=sqlx::query_as("SELECT b.daily_calls,b.monthly_micros,p.key_enc FROM trend_budgets b JOIN trend_providers p ON p.provider=$2 AND p.provider=ANY(b.providers) WHERE b.tenant_id=$1 FOR UPDATE OF b")
        .bind(t).bind(p).fetch_optional(&mut *tx).await?;
    let (daily, monthly, enc) = rule.ok_or_else(|| ApiError::bad("供应商未对当前租户启用"))?;
    let (calls,spent):(i64,i64)=sqlx::query_as("SELECT count(*) FILTER(WHERE created_at>=date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'),COALESCE(sum(cost_micros),0)::bigint FROM trend_calls WHERE tenant_id=$1 AND created_at>=date_trunc('month',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'")
        .bind(t).fetch_one(&mut *tx).await?;
    if calls >= i64::from(daily) || spent + max_cost > monthly {
        return Err(ApiError::bad("已达租户采集额度，仍可查看缓存"));
    }
    let key = decrypt_key(&s.config.jwt_secret, &enc)
        .ok_or_else(|| ApiError::bad("供应商凭据无法解密"))?;
    let call:i64=sqlx::query_scalar("INSERT INTO trend_calls(batch_id,tenant_id,provider,endpoint,cost_micros) VALUES($1,$2,$3,$4,$5) RETURNING id")
        .bind(batch).bind(t).bind(p).bind(path).bind(max_cost).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    let short = p == "shortvid";
    let transport = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| ApiError::bad("采集网络初始化失败"))?;
    let client = if short {
        transport
            .get(format!("https://api.shortvidapi.com{path}"))
            .header("x-api-key", key)
    } else {
        transport
            .get(format!("https://api.tikhub.io{path}"))
            .bearer_auth(key)
    };
    let resp = client
        .query(params)
        .timeout(Duration::from_secs(18))
        .send()
        .await
        .map_err(|_| ApiError::bad("供应商连接失败，待核对用量"))?;
    let status = resp.status();
    let body: Value = resp
        .json()
        .await
        .map_err(|_| ApiError::bad("供应商响应无效，待核对用量"))?;
    let ok = status.is_success()
        && (if short {
            body["code"] == 0
        } else {
            body["code"] == 200
        });
    let data = body.get("data").cloned().unwrap_or(Value::Null);
    let count = rows(&data).len();
    let cost = if !ok {
        0
    } else if short && max_cost > 1200 {
        (count as i64 * 240).max(1200).min(max_cost)
    } else {
        max_cost
    };
    sqlx::query("UPDATE trend_calls SET status=$2,cost_micros=$3 WHERE id=$1")
        .bind(call)
        .bind(if ok { "ok" } else { "error" })
        .bind(cost)
        .execute(&s.pool)
        .await?;
    if !ok {
        return Err(ApiError::bad(format!(
            "{} 请求失败（HTTP {}，业务码 {}）",
            p,
            status.as_u16(),
            body["code"].as_i64().unwrap_or(-1)
        )));
    }
    Ok(Reply { data, count })
}
pub(super) fn rows(v: &Value) -> &[Value] {
    [
        Some(v),
        v.get("videos"),
        v.get("aweme_list"),
        v.get("data"),
        v.get("items"),
    ]
    .into_iter()
    .flatten()
    .find_map(|x| x.as_array())
    .map(Vec::as_slice)
    .unwrap_or(&[])
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keeps_zero_and_missing_distinct() {
        let w=parse(&json!({"aweme_id":"invalid","video_id":"1234567890123456789","play_count":0,"author":{"unique_id":"demo"}}),true).unwrap();
        assert_eq!(w.views, Some(0));
        assert_eq!(w.shares, None);
        assert_eq!(w.commerce, "unknown");
    }
    #[test]
    fn parses_tikhub_units() {
        let w=parse(&json!({"aweme_info":{"aweme_id":"1234567890123456789","video":{"duration":15000},"statistics":{"share_count":2}}}),false).unwrap();
        assert_eq!(w.duration, Some(15));
        assert_eq!(w.shares, Some(2));
    }
}
