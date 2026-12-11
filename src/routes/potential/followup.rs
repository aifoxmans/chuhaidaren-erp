use super::*;
use chrono::{DateTime, Utc};

pub(super) async fn probe(s: &AppState) -> ApiResult<()> {
    let mut tx = s.pool.begin().await?;
    if !auto_probe_enabled(&mut tx).await? {
        tx.commit().await?;
        return Ok(());
    }
    let next:Option<(Uuid,Uuid,String,String,i32,String,Value)>=sqlx::query_as("WITH due AS (SELECT batch_id,video_id,hours FROM trend_probes WHERE state='waiting' AND due_at<=now() ORDER BY due_at FOR UPDATE SKIP LOCKED LIMIT 1)
        UPDATE trend_probes p SET due_at=now()+interval '20 minutes',attempts=attempts+1 FROM due,trend_batches b
        WHERE (p.batch_id,p.video_id,p.hours)=(due.batch_id,due.video_id,due.hours) AND b.id=p.batch_id RETURNING p.batch_id,b.tenant_id,b.market,p.video_id,p.hours,b.keyword,p.evidence")
        .fetch_optional(&mut *tx).await?;
    tx.commit().await?;
    let Some((parent, t, market, id, hours, keyword, ev)) = next else {
        return Ok(());
    };
    let cached:Option<i64>=sqlx::query_scalar("SELECT views FROM trend_observations WHERE tenant_id=$1 AND market=$2 AND video_id=$3 AND provider=$4 AND views IS NOT NULL AND observed_at>now()-interval '15 minutes' ORDER BY observed_at DESC LIMIT 1")
        .bind(t).bind(&market).bind(&id).bind(ev["provider"].as_str()).fetch_optional(&s.pool).await?;
    let result = if let Some(v) = cached {
        Ok(v)
    } else {
        let b:Uuid=sqlx::query_scalar("INSERT INTO trend_batches(tenant_id,market,keyword,trigger_name) VALUES($1,$2,$3,'probe') RETURNING id")
            .bind(t).bind(&market).bind(&keyword).fetch_one(&s.pool).await?;
        let p = ev["provider"].as_str().unwrap_or("shortvid");
        let checked = async {
            let short = p == "shortvid";
            let (path, param) = if short {
                ("/v1/video/detail", "url")
            } else {
                ("/api/v1/tiktok/app/v3/fetch_one_video", "aweme_id")
            };
            let val = if short {
                format!(
                    "https://www.tiktok.com/@{}/video/{id}",
                    ev["author"].as_str().unwrap_or("user")
                )
            } else {
                id.clone()
            };
            let reply = provider::fetch(
                s,
                t,
                b,
                p,
                path,
                &[(param, val)],
                if short { 1000 } else { 10000 },
            )
            .await?;
            let item = provider::parse(&reply.data, short)
                .or_else(|| {
                    provider::rows(&reply.data)
                        .first()
                        .and_then(|v| provider::parse(v, short))
                })
                .filter(|w| w.id == id)
                .ok_or_else(|| ApiError::bad("详情未返回匹配作品"))?;
            let views = item.views.ok_or_else(|| ApiError::bad("详情缺少播放量"))?;
            let mut tx = s.pool.begin().await?;
            collection::store_work(
                &mut tx,
                t,
                b,
                &Filter {
                    market: market.clone(),
                    ..Default::default()
                },
                p,
                &item,
                ev["author_multiple"].as_f64(),
            )
            .await?;
            tx.commit().await?;
            Ok::<_, ApiError>(views)
        }
        .await;
        sqlx::query(
            "UPDATE trend_batches SET status=$2,note=$3,received=$4,finished_at=now() WHERE id=$1",
        )
        .bind(b)
        .bind(if checked.is_ok() { "ok" } else { "error" })
        .bind(checked.as_ref().err().map(|e| e.msg.as_str()).unwrap_or(""))
        .bind(i32::from(checked.is_ok()))
        .execute(&s.pool)
        .await?;
        checked
    };
    // A result already in flight can count, but a failed attempt must not revive a cancelled retry.
    sqlx::query("UPDATE trend_probes SET state=CASE WHEN $4::bigint IS NOT NULL THEN 'done' WHEN attempts>=3 THEN 'missing' ELSE 'waiting' END,final_views=$4,observed_at=now() WHERE batch_id=$1 AND video_id=$2 AND hours=$3 AND (state='waiting' OR (state='cancelled' AND $4 IS NOT NULL))")
        .bind(parent).bind(id).bind(hours).bind(result.ok()).execute(&s.pool).await?;
    Ok(())
}

pub(super) async fn outcome(s: &AppState) -> ApiResult<()> {
    let mut tx = s.pool.begin().await?;
    type Due = (
        Uuid,
        Uuid,
        Option<Uuid>,
        Option<Uuid>,
        DateTime<Utc>,
        String,
        i32,
    );
    let job:Option<Due>=sqlx::query_as("SELECT p.id,p.tenant_id,b.account_id,COALESCE(sh.id,pr.shop_id),p.trend_public_at,item.id,h.hours
        FROM content_posts p LEFT JOIN business_posts b ON b.studio_post_id=p.id
        LEFT JOIN shops sh ON sh.tenant_id=p.tenant_id AND sh.id::text=p.payload->>'shop_id'
        LEFT JOIN LATERAL(SELECT (array_agg(x.shop_id))[1] AS shop_id FROM products x WHERE x.tenant_id=p.tenant_id AND x.tiktok_product_id=NULLIF(p.product_id_external,'') HAVING count(*)=1) pr ON true
        CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN b.id IS NULL THEN jsonb_build_array(p.tiktok_video_id) ELSE b.post_ids END) item(id)
        CROSS JOIN (VALUES(24),(72)) h(hours)
        LEFT JOIN trend_outcomes o ON o.post_id=p.id AND o.item_id=item.id AND o.hours=h.hours
        WHERE p.trend_public_at IS NOT NULL AND p.trend_public_at+make_interval(hours=>h.hours)<=now() AND item.id IS NOT NULL AND item.id<>''
        AND (o.post_id IS NULL OR o.metrics ? 'pending' AND o.observed_at<now()-interval '6 hours' AND p.trend_public_at>now()-interval '8 days')
        ORDER BY p.trend_public_at+make_interval(hours=>h.hours) LIMIT 1 FOR UPDATE OF p SKIP LOCKED").fetch_optional(&mut *tx).await?;
    let Some((post, t, acct, shop, at, id, h)) = job else {
        return Ok(());
    };
    sqlx::query("INSERT INTO trend_outcomes VALUES($1,$2,$3,'{\"pending\":true}',now()) ON CONFLICT(post_id,item_id,hours) DO UPDATE SET observed_at=now()")
        .bind(post).bind(&id).bind(h).execute(&mut *tx).await?;
    tx.commit().await?;
    let data = if let Some(account) = acct {
        super::super::business_content::outcome_video(s, t, account, &id).await
    } else if let Some(shop) = shop {
        super::super::analytics::trend_video(
            s,
            t,
            shop,
            &id,
            at.date_naive(),
            (Utc::now() - chrono::Duration::days(1)).date_naive(),
        )
        .await
    } else {
        Err(ApiError::bad("缺少关联店铺"))
    };
    let mut metrics = json!({});
    match data {
        Ok(v) => {
            for field in [
                "video_views",
                "views",
                "likes",
                "shares",
                "comments",
                "average_time_watched",
                "full_video_watched_rate",
                "product_clicks",
                "sku_orders",
                "items_sold",
                "attributed_gmv",
                "click_through_rate",
                "video_finish_rate",
                "window_start",
                "window_end",
                "create_time",
            ] {
                if let Some(count) = v.get(field) {
                    metrics[field] = count.clone();
                }
            }
        }
        Err(e) => {
            metrics = json!({"pending":true,"reason":if e.msg.contains("授权")||e.msg.contains("权限"){"缺少授权"}else{"待匹配或平台指标暂缺"}})
        }
    }
    sqlx::query("UPDATE trend_outcomes SET metrics=$4,observed_at=now() WHERE post_id=$1 AND item_id=$2 AND hours=$3")
        .bind(post).bind(id).bind(h).bind(metrics).execute(&s.pool).await?;
    Ok(())
}

pub(super) async fn report(s: &AppState, t: Uuid) -> ApiResult<Value> {
    let read = |query: &'static str| {
        sqlx::query_scalar::<_, Value>(query)
            .bind(t)
            .fetch_all(&s.pool)
    };
    let batches=read("SELECT to_jsonb(b)-'tenant_id'||jsonb_build_object('calls',(SELECT count(*) FROM trend_calls c WHERE c.batch_id=b.id),'cost',(SELECT COALESCE(sum(cost_micros),0) FROM trend_calls c WHERE c.batch_id=b.id),'providers',(SELECT string_agg(DISTINCT provider,', ') FROM trend_calls c WHERE c.batch_id=b.id)) FROM trend_batches b WHERE tenant_id=$1 ORDER BY started_at DESC LIMIT 100").await?;
    let decisions=read("SELECT jsonb_build_object('id',d.id,'action',d.action,'reason',d.reason,'at',d.created_at,'item',d.evidence,
        'generated',(SELECT count(*) FROM ai_tasks a WHERE a.tenant_id=d.tenant_id AND a.studio_input->'trend_refs' ? d.id::text),
        'tasks',(SELECT COALESCE(jsonb_agg(jsonb_build_object('id',p.id,'status',p.status,'product',p.product_id_external,'public_at',p.trend_public_at,'account',COALESCE(b.account_id,p.creator_id),'inbox',b.status='SEND_TO_USER_INBOX',
        'metrics',(SELECT COALESCE(jsonb_agg(to_jsonb(o)-'post_id' ORDER BY hours),'[]') FROM trend_outcomes o WHERE o.post_id=p.id))), '[]') FROM content_posts p LEFT JOIN business_posts b ON b.studio_post_id=p.id WHERE p.tenant_id=d.tenant_id AND p.payload->'trend_refs' ? d.id::text)) FROM trend_decisions d WHERE d.tenant_id=$1 ORDER BY d.created_at DESC LIMIT 100").await?;
    let experiments=read("SELECT jsonb_build_object('batch',b.id,'keyword',b.keyword,'market',b.market,'at',b.started_at,'arm',arm,'total',count(*),'complete',count(p.final_views),
        'cancelled',count(*) FILTER (WHERE p.state='cancelled'),
        'overlap',count(*) FILTER (WHERE p.arms @> ARRAY['score','views']::text[]),
        'median_growth',percentile_cont(0.5) WITHIN GROUP(ORDER BY p.final_views-(p.evidence->>'views')::bigint) FILTER(WHERE p.final_views>=(p.evidence->>'views')::bigint))
        FROM trend_probes p JOIN trend_batches b ON b.id=p.batch_id CROSS JOIN unnest(p.arms) arm WHERE b.tenant_id=$1 AND p.hours=24 GROUP BY b.id,arm ORDER BY b.started_at DESC LIMIT 120").await?;
    let own=read("SELECT jsonb_build_object('caption',p.caption,'account',COALESCE(b.account_id,p.creator_id),'product',p.product_id_external,'reference',jsonb_array_length(COALESCE(p.payload->'trend_refs','[]'))>0,'hours',o.hours,'item_id',o.item_id,'observed_at',o.observed_at,'public_at',p.trend_public_at,'metrics',o.metrics) FROM trend_outcomes o JOIN content_posts p ON p.id=o.post_id LEFT JOIN business_posts b ON b.studio_post_id=p.id WHERE p.tenant_id=$1 ORDER BY o.observed_at DESC LIMIT 150").await?;
    let weekly:Value=sqlx::query_scalar("WITH adopted AS (SELECT count(DISTINCT video_id) n FROM trend_decisions WHERE tenant_id=$1 AND action='adopt' AND created_at>=now()-interval '7 days'),
        costs AS (SELECT COALESCE(sum(cost_micros),0) n FROM trend_calls WHERE tenant_id=$1 AND created_at>=now()-interval '7 days')
        SELECT jsonb_build_object('cost',c.n,'adopted',a.n,'per_adoption',round(c.n/NULLIF(a.n,0))) FROM costs c,adopted a")
        .bind(t).fetch_one(&s.pool).await?;
    let notes=read("SELECT jsonb_build_object('at',created_at,'note',review) FROM trend_reviews WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 30").await?;
    let budget:Option<Value>=sqlx::query_scalar("SELECT to_jsonb(b)-'tenant_id'||jsonb_build_object('today',(SELECT count(*) FROM trend_calls WHERE tenant_id=$1 AND created_at>=(now() AT TIME ZONE 'UTC')::date AT TIME ZONE 'UTC'),'month',(SELECT COALESCE(sum(cost_micros),0) FROM trend_calls WHERE tenant_id=$1 AND created_at>=date_trunc('month',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')) FROM trend_budgets b WHERE tenant_id=$1")
        .bind(t).fetch_optional(&s.pool).await?;
    Ok(
        json!({"weekly":weekly,"batches":batches,"decisions":decisions,"experiments":experiments,"outcomes":own,"notes":notes,"budget":budget}),
    )
}
