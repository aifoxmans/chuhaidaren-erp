//! A separate bounded lane keeps small webhook refreshes ahead of full scans.
use crate::{tiktok, worker, AppState};
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use uuid::Uuid;

async fn reconcile(state: &AppState, job: Uuid, shop: Uuid, kind: &str, id: &str) -> Result<()> {
    let (app, token, cipher, tenant, app_id) = worker::shop_ctx(state, shop).await?;
    let log = worker::log_ctx(state, tenant, shop, app_id, "webhook");
    let fetched_at = chrono::Utc::now();
    let value = match kind {
        "products" => {
            let data = tiktok::get_product_detail(&state.http,&app,&token,&cipher,id,Some(&log)).await?;
            data.get("product").cloned().unwrap_or(data)
        }
        "orders" => {
            let data = tiktok::get_order_detail(&state.http,&app,&token,&cipher,id,Some(&log)).await?;
            data.get("orders").and_then(Value::as_array)
                .and_then(|rows| rows.iter().find(|r| r.get("id").and_then(Value::as_str)==Some(id)))
                .cloned().ok_or_else(|| anyhow!("order detail missing requested order"))?
        }
        _ => return Err(anyhow!("unsupported resource")),
    };
    worker::validate_snapshot(&value, id)?;
    let notification: Option<Value> = sqlx::query_scalar("SELECT payload FROM webhook_events WHERE sync_job_id=$1 LIMIT 1")
        .bind(job).fetch_optional(&state.pool).await?;
    let event_version = notification.as_ref().and_then(|v| v.pointer("/data/update_time")).and_then(Value::as_i64);
    let current_version = value.get("update_time").and_then(Value::as_i64);
    if matches!((event_version,current_version),(Some(event),Some(current)) if current < event) {
        return Err(anyhow!("upstream detail has not caught up with notification"));
    }
    match kind {
        "products" => worker::upsert_product(state,tenant,shop,&value,fetched_at).await?,
        _ => worker::upsert_order(state,tenant,shop,&value,fetched_at).await?,
    };
    Ok(())
}

async fn tick(state: &AppState) -> Result<()> {
    // Recovery is safe: these jobs only GET upstream, never issue writes there.
    sqlx::query("UPDATE sync_jobs SET status=CASE WHEN attempts<5 THEN 'pending' ELSE 'failed' END,
        error='同步进程中断，等待重试',next_attempt_at=now(),finished_at=CASE WHEN attempts>=5 THEN now() END
        WHERE target_id IS NOT NULL AND status='running' AND started_at<now()-interval '3 minutes'")
        .execute(&state.pool).await?;
    let job: Option<(Uuid,Uuid,String,String,i32)> = sqlx::query_as(
        "UPDATE sync_jobs SET status='running',started_at=now(),attempts=attempts+1,finished_at=NULL
         WHERE id=(SELECT id FROM sync_jobs WHERE status='pending' AND target_id IS NOT NULL
           AND next_attempt_at<=now() ORDER BY next_attempt_at,created_at FOR UPDATE SKIP LOCKED LIMIT 1)
         RETURNING id,shop_id,kind,target_id,attempts",
    ).fetch_optional(&state.pool).await?;
    let Some((job,shop,kind,id,attempt)) = job else { return Ok(()) };
    let result = tokio::time::timeout(std::time::Duration::from_secs(90),reconcile(state,job,shop,&kind,&id)).await;
    let success = matches!(result,Ok(Ok(())));
    // Detailed provider responses are in the existing tenant-scoped API log;
    // never copy raw response/PII or token-bearing URLs into job errors.
    let error = if success { None } else { Some("拉取上游最新详情失败，请检查 API 日志、店铺授权或权限") };
    let delay = [0,10,30,120,600,1800][attempt.clamp(0,5) as usize];
    let mut tx = state.pool.begin().await?;
    sqlx::query("UPDATE sync_jobs SET status=$2,error=$3,next_attempt_at=now()+make_interval(secs=>$4),
        finished_at=CASE WHEN $2 IN ('succeeded','failed') THEN now() ELSE NULL END,
        fetched_count=CASE WHEN $2='succeeded' THEN 1 ELSE fetched_count END,
        upserted_count=CASE WHEN $2='succeeded' THEN 1 ELSE upserted_count END
        WHERE id=$1 AND status='running' AND attempts=$5")
        .bind(job).bind(if success {"succeeded"} else if attempt<5 {"pending"} else {"failed"})
        .bind(error).bind(delay as f64).bind(attempt).execute(&mut *tx).await?;
    sqlx::query("UPDATE webhook_events w SET processed=(j.status='succeeded'),processing_error=j.error
        FROM sync_jobs j WHERE w.sync_job_id=j.id AND j.id=$1")
        .bind(job).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

pub fn spawn(state: AppState) {
    let subscriptions = state.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(60));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            if subscription_tick(&subscriptions).await.is_err() { tracing::warn!("shop webhook subscription check failed"); }
        }
    });
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(1));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            if tick(&state).await.is_err() { tracing::warn!("webhook reconciliation worker failed"); }
        }
    });
}

const TOPICS: &[&str] = &[
    "ORDER_STATUS_CHANGE", "RECIPIENT_ADDRESS_UPDATE", "CANCELLATION_STATUS_CHANGE", "RETURN_STATUS_CHANGE",
    "PRODUCT_STATUS_CHANGE", "PRODUCT_INFORMATION_CHANGE", "PRODUCT_CREATION", "PRODUCT_CATEGORY_CHANGE", "PRODUCT_AUDIT_STATUS_CHANGE",
];

async fn subscriptions(state: &AppState, shop: Uuid) -> Result<bool> {
    let address = format!("{}/webhooks/tiktok",state.config.public_base_url.trim_end_matches('/'));
    let parsed = reqwest::Url::parse(&address)?;
    if parsed.scheme()!="https" || parsed.domain().is_none() || parsed.port().is_some() {
        return Err(anyhow!("invalid public webhook URL"));
    }
    let (app,token,cipher,tenant,app_id) = worker::shop_ctx(state,shop).await?;
    let log = worker::log_ctx(state,tenant,shop,app_id,"scheduled");
    let query = [("shop_cipher".into(),cipher)];
    let data = tiktok::api_call(&state.http,&app,&token,"GET","/event/202309/webhooks",&query,None,Some(&log)).await?;
    let existing = data.get("webhooks").and_then(Value::as_array).ok_or_else(||anyhow!("invalid subscription response"))?;
    let mut conflict = false;
    let mut failed = false;
    for topic in TOPICS {
        let configured: Vec<&Value> = existing.iter().filter(|v|v.get("event_type").and_then(Value::as_str)==Some(*topic)).collect();
        if !configured.is_empty() {
            // Never replace another integration's callback, even on the same host.
            if configured.iter().any(|v|v.get("address").and_then(Value::as_str)!=Some(address.as_str())) { conflict=true; }
            continue;
        }
        if tiktok::api_call(&state.http,&app,&token,"PUT","/event/202309/webhooks",&query,
            Some(json!({"event_type":topic,"address":address})),Some(&log)).await.is_err() {
            failed = true;
        }
    }
    if failed { return Err(anyhow!("one or more webhook topics could not be configured")); }
    Ok(conflict)
}

async fn subscription_tick(state: &AppState) -> Result<()> {
    // One shop per tick and once per hour; preserve existing callbacks and rate limits.
    let shop: Option<Uuid> = sqlx::query_scalar("UPDATE shops SET webhook_checked_at=now() WHERE id=(
        SELECT s.id FROM shops s JOIN eligible_app_shops e ON e.id=s.id WHERE s.status='authorized'
        AND (s.webhook_checked_at IS NULL OR s.webhook_checked_at<now()-interval '1 hour')
        ORDER BY s.webhook_checked_at NULLS FIRST FOR UPDATE OF s SKIP LOCKED LIMIT 1) RETURNING id")
        .fetch_optional(&state.pool).await?;
    let Some(shop)=shop else { return Ok(()) };
    let result = tokio::time::timeout(std::time::Duration::from_secs(90),subscriptions(state,shop)).await;
    let (status,error) = match result {
        Ok(Ok(false)) => ("ready",None),
        Ok(Ok(true)) => ("conflict",Some("部分事件已绑定其他回调地址，已保留；请核对 TikTok 事件订阅")),
        _ => ("failed",Some("订阅检查失败，请检查店铺授权、应用事件权限和 API 日志")),
    };
    sqlx::query("UPDATE shops SET webhook_status=$2,webhook_error=$3 WHERE id=$1")
        .bind(shop).bind(status).bind(error).execute(&state.pool).await?;
    Ok(())
}
