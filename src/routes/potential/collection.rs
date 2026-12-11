use super::*;
use provider::{fetch, parse, rows, Work};
use std::collections::HashSet;

async fn baseline(s: &AppState, t: Uuid, b: Uuid, w: &Work, enrich: bool) -> Option<f64> {
    if w.author.is_empty() {
        return None;
    }
    let cached:Option<Value>=sqlx::query_scalar("SELECT posts FROM trend_author_baselines WHERE tenant_id=$1 AND author=$2 AND checked_at>now()-interval '1 day'")
        .bind(t).bind(&w.author).fetch_optional(&s.pool).await.ok()?;
    let posts = match cached {
        Some(p) => p,
        None if enrich => {
            let data = fetch(
                s,
                t,
                b,
                "shortvid",
                "/v1/user/posts",
                &[("unique_id", w.author.clone()), ("count", "20".into())],
                4000,
            )
            .await
            .ok()?;
            let items: Vec<_> = rows(&data.data)
                .iter()
                .filter(|v| v["is_top"] != 1 && v["is_top"] != true && v["is_pinned"] != true)
                .filter_map(|v| parse(v, true))
                .map(|p| json!([p.id, p.posted, p.views]))
                .collect();
            let p = json!(items);
            sqlx::query("INSERT INTO trend_author_baselines VALUES($1,$2,$3,now()) ON CONFLICT(tenant_id,author) DO UPDATE SET posts=excluded.posts,checked_at=now()")
                .bind(t).bind(&w.author).bind(&p).execute(&s.pool).await.ok()?;
            p
        }
        _ => return None,
    };
    let mut samples: Vec<_> = posts
        .as_array()?
        .iter()
        .filter_map(|a| Some((a[0].as_str()?, a[1].as_i64()?, a[2].as_i64()?)))
        .filter(|(id, date, _)| *id != w.id && Some(*date) < w.posted)
        .collect();
    samples.sort_by_key(|p| std::cmp::Reverse(p.1));
    samples.truncate(10);
    if samples.len() < 5 {
        return None;
    }
    samples.sort_by_key(|p| p.2);
    let n = samples.len();
    let median = (samples[(n - 1) / 2].2 as f64 + samples[n / 2].2 as f64) / 2.;
    (median > 0.).then_some(w.views? as f64 / median)
}
pub(super) async fn store_work(
    tx: &mut sqlx::PgConnection,
    t: Uuid,
    b: Uuid,
    f: &Filter,
    p: &str,
    w: &Work,
    multiple: Option<f64>,
) -> ApiResult<bool> {
    let inserted:bool=sqlx::query_scalar("INSERT INTO trend_works(tenant_id,video_id,title,author,region,duration,posted_at,cover,commerce,sound)
        VALUES($1,$2,$3,$4,$5,$6,to_timestamp($7),$8,$9,$10) ON CONFLICT(tenant_id,video_id) DO UPDATE SET title=COALESCE(NULLIF(excluded.title,''),trend_works.title),
        author=COALESCE(NULLIF(excluded.author,''),trend_works.author),region=COALESCE(excluded.region,trend_works.region),duration=COALESCE(excluded.duration,trend_works.duration),
        posted_at=COALESCE(excluded.posted_at,trend_works.posted_at),cover=COALESCE(excluded.cover,trend_works.cover),
        cover_retry_at=CASE WHEN trend_works.cover_object_id IS NULL AND trend_works.cover_failures>0
            AND excluded.cover IS NOT NULL AND excluded.cover IS DISTINCT FROM trend_works.cover
            THEN now() ELSE trend_works.cover_retry_at END,
        sound=coalesce(excluded.sound,trend_works.sound),commerce=CASE WHEN excluded.commerce='unknown' THEN trend_works.commerce ELSE excluded.commerce END RETURNING xmax=0")
        .bind(t).bind(&w.id).bind(&w.title).bind(&w.author).bind(&w.region).bind(w.duration).bind(w.posted.map(|d|d as f64))
        .bind(&w.cover).bind(w.commerce).bind(&w.sound).fetch_one(&mut *tx).await?;
    sqlx::query("INSERT INTO trend_observations(tenant_id,video_id,batch_id,market,provider,views,likes,shares,collects,comments,author_multiple) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING")
        .bind(t).bind(&w.id).bind(b).bind(&f.market).bind(p).bind(w.views).bind(w.likes).bind(w.shares).bind(w.collects).bind(w.comments).bind(multiple).execute(&mut *tx).await?;
    Ok(inserted)
}
pub(super) async fn collect(s: &AppState, t: Uuid, f: &Filter, trigger: &str) -> ApiResult<Value> {
    let mut tx = s.pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))")
        .bind(format!("{t}/{}/{}", f.market, f.keyword))
        .execute(&mut *tx)
        .await?;
    let cached:Option<(Uuid,String)>=sqlx::query_as("SELECT id,status FROM trend_batches WHERE tenant_id=$1 AND market=$2 AND keyword=$3 AND trigger_name IN ('search','subscription')
        AND ((status='ok' AND finished_at>now()-interval '30 minutes') OR (status='running' AND started_at>now()-interval '5 minutes')) ORDER BY started_at DESC LIMIT 1")
        .bind(t).bind(&f.market).bind(&f.keyword).fetch_optional(&mut *tx).await?;
    if let Some((id, status)) = cached {
        sqlx::query("UPDATE trend_batches SET cache_hits=cache_hits+1 WHERE id=$1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        return Ok(json!({"id":id,"cached":true,"status":status}));
    }
    let b:Uuid=sqlx::query_scalar("INSERT INTO trend_batches(tenant_id,market,keyword,trigger_name) VALUES($1,$2,$3,$4) RETURNING id")
        .bind(t).bind(&f.market).bind(&f.keyword).bind(trigger).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    // The job owns its lifetime, including when a browser closes mid-search.
    let state = s.clone();
    let filter = f.clone();
    tokio::spawn(async move {
        if let Err(e) = run(&state, t, b, &filter).await {
            let _ = sqlx::query(
                "UPDATE trend_batches SET status='error',note=$2,finished_at=now() WHERE id=$1",
            )
            .bind(b)
            .bind(e.msg)
            .execute(&state.pool)
            .await;
        }
    });
    Ok(json!({"id":b,"cached":false,"status":"running"}))
}
async fn run(s: &AppState, t: Uuid, b: Uuid, f: &Filter) -> ApiResult<()> {
    let providers:Vec<String>=sqlx::query_scalar("SELECT p.provider FROM trend_providers p JOIN trend_budgets b ON p.provider=ANY(b.providers) WHERE b.tenant_id=$1 ORDER BY (p.provider='shortvid') DESC")
        .bind(t).fetch_all(&s.pool).await?;
    let mut error = ApiError::bad("请在平台配置中为当前租户开通外部数据源和额度");
    let mut result = None;
    for p in providers {
        let short = p == "shortvid";
        let mut params = vec![("region", f.market.clone()), ("count", "30".into())];
        let path = if !f.keyword.is_empty() {
            params.extend([
                (
                    if short { "keywords" } else { "keyword" },
                    f.keyword.clone(),
                ),
                ("publish_time", "30".into()),
                ("sort_type", "0".into()),
            ]);
            if short {
                "/v1/video/search"
            } else {
                "/api/v1/tiktok/app/v3/fetch_video_search_result"
            }
        } else if short {
            "/v1/feed/list"
        } else {
            continue;
        };
        match fetch(s, t, b, &p, path, &params, if short { 6000 } else { 10000 }).await {
            Ok(reply) => {
                result = Some((p, reply));
                break;
            }
            Err(e) => {
                let retry =
                    e.msg.contains("429") || e.msg.contains("HTTP 5") || e.msg.contains("连接失败");
                error = e;
                if !retry {
                    break;
                }
            }
        }
    }
    let (p, reply) = result.ok_or(error)?;
    let mut enriched = 0;
    let mut works = Vec::new();
    let mut ids = HashSet::new();
    for w in rows(&reply.data)
        .iter()
        .filter_map(|v| parse(v, p == "shortvid"))
        .filter(|w| ids.insert(w.id.clone()))
        .take(30)
    {
        let want = p == "shortvid" && enriched < 2 && w.views.unwrap_or(0) >= 500;
        if want {
            enriched += 1;
        }
        let multiple = baseline(s, t, b, &w, want).await;
        works.push((w, multiple));
    }
    if reply.count > 0 && works.is_empty() {
        return Err(ApiError::bad("供应商数据格式不匹配，未识别到有效作品 ID"));
    }
    let mut tx = s.pool.begin().await?;
    let mut added = 0;
    for (w, m) in &works {
        if store_work(&mut tx, t, b, f, &p, w, *m).await? {
            added += 1
        }
    }
    sqlx::query("UPDATE trend_batches SET received=$2,inserted=$3 WHERE id=$1")
        .bind(b)
        .bind(works.len() as i32)
        .bind(added)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let mut tx = s.pool.begin().await?;
    if auto_probe_enabled(&mut tx).await? {
        enqueue_probes(&mut tx, t, b, f).await?;
    }
    sqlx::query("UPDATE trend_batches SET status='ok',finished_at=now() WHERE id=$1")
        .bind(b)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

async fn enqueue_probes(tx: &mut sqlx::PgConnection, t: Uuid, b: Uuid, f: &Filter) -> ApiResult<()> {
    let group = cards(
        &mut *tx,
        t,
        &Filter {
            market: f.market.clone(),
            days: 30,
            batch: Some(b),
            commerce: "all".into(),
            ..Default::default()
        },
        "",
    )
    .await?;
    let mut views = group.clone();
    views.sort_by_key(|v| std::cmp::Reverse(v["views"].as_i64().unwrap_or(-1)));
    let mut random = group.clone();
    random.sort_by_cached_key(|v| {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        (b, v["video_id"].as_str()).hash(&mut h);
        h.finish()
    });
    for v in &group {
        let mut arms = Vec::new();
        for (label, list, limit) in [
            ("score", &group, 10),
            ("views", &views, 10),
            ("sample", &random, 3),
        ] {
            if list
                .iter()
                .take(limit)
                .any(|k| k["video_id"] == v["video_id"])
            {
                arms.push(label.to_string())
            }
        }
        if arms.is_empty() {
            continue;
        }
        for hours in [6_i32, 24] {
            sqlx::query("INSERT INTO trend_probes(batch_id,video_id,evidence,arms,hours,due_at) VALUES($1,$2,$3,$4,$5,now()+make_interval(hours=>$5)) ON CONFLICT DO NOTHING")
                .bind(b).bind(v["video_id"].as_str()).bind(v).bind(&arms).bind(hours).execute(&mut *tx).await?;
        }
    }
    Ok(())
}
pub fn spawn(s: AppState) {
    super::covers::spawn(s.clone());
    tokio::spawn(async move {
        loop {
            if let Err(e) = tick(&s).await {
                tracing::warn!("potential content scheduler: {}", e.msg);
            }
            tokio::time::sleep(std::time::Duration::from_secs(15)).await;
        }
    });
}
async fn tick(s: &AppState) -> ApiResult<()> {
    sqlx::query("UPDATE trend_batches SET status='error',finished_at=now(),note='采集进程中断，可重新查询' WHERE status='running' AND started_at<now()-interval '5 minutes'").execute(&s.pool).await?;
    let due:Option<(Uuid,Value)>=sqlx::query_as("UPDATE trend_saved SET due_at=now()+interval '6 hours' WHERE (tenant_id,user_id,filter)=(SELECT tenant_id,user_id,filter FROM trend_saved WHERE subscribed AND due_at<=now() ORDER BY due_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING tenant_id,filter")
        .fetch_optional(&s.pool).await?;
    if let Some((t, v)) = due {
        if let Ok(f) = serde_json::from_value::<Filter>(v) {
            collect(s, t, &f, "subscription").await?;
        }
    }
    followup::probe(s).await?;
    followup::outcome(s).await?;
    Ok(())
}
