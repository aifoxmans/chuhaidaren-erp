pub mod product_terms;
mod collection;
mod covers;
pub use covers::stored_cover;
mod followup;
mod provider;
use crate::{
    ai,
    auth::AuthUser,
    error::{ok, ApiError, ApiResult},
    AppState,
};
use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;
type Output = ApiResult<Json<Value>>;
pub use collection::spawn;

#[derive(Clone, Deserialize, Serialize)]
#[serde(default)]
pub struct Filter {
    pub market: String,
    pub keyword: String,
    #[serde(skip_serializing_if="String::is_empty")]
    pub product_terms: String,
    pub days: i32,
    pub min_views: i64,
    pub provider: String,
    pub author: String,
    pub min_duration: i32,
    pub max_duration: i32,
    pub commerce: String,
    pub sort: String,
    pub batch: Option<Uuid>,
}
impl Default for Filter {
    fn default() -> Self {
        Self {
            market: "US".into(),
            keyword: String::new(),
            product_terms: String::new(),
            days: 7,
            min_views: 0,
            provider: String::new(),
            author: String::new(),
            min_duration: 0,
            max_duration: 0,
            commerce: "default".into(),
            sort: "score".into(),
            batch: None,
        }
    }
}
impl Filter {
    fn checked(mut self) -> ApiResult<Self> {
        self.market = self.market.to_ascii_uppercase();
        self.keyword = self
            .keyword
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase();
        if self.market.len() != 2
            || !self.market.bytes().all(|b| b.is_ascii_uppercase())
            || self.product_terms.chars().count() > 810 || self.product_terms.split('|').count() > 8
            || self.keyword.chars().count() > 100
            || !(1..=30).contains(&self.days)
            || self.author.chars().count() > 100
            || !["", "shortvid", "tikhub"].contains(&self.provider.as_str())
            || self.min_views < 0
            || !(0..=3600).contains(&self.min_duration)
            || !(0..=3600).contains(&self.max_duration)
            || (self.max_duration > 0 && self.max_duration < self.min_duration)
            || !["default", "all", "ad", "commercial", "unmarked", "unknown"]
                .contains(&self.commerce.as_str())
            || !["score", "views", "growth", "shares", "new"].contains(&self.sort.as_str())
        {
            return Err(ApiError::bad("请检查市场、关键词及筛选范围"));
        }
        Ok(self)
    }
}
async fn cards(db: &mut sqlx::PgConnection, t: Uuid, f: &Filter, id: &str) -> ApiResult<Vec<Value>> {
    Ok(sqlx::query_scalar(include_str!("ranked.sql"))
        .bind(t)
        .bind(&f.market)
        .bind(&f.keyword)
        .bind(f.days)
        .bind(f.min_views)
        .bind(f.min_duration)
        .bind(f.max_duration)
        .bind(&f.commerce)
        .bind(id)
        .bind(&f.sort)
        .bind(f.batch)
        .bind(&f.provider)
        .bind(f.author.trim().trim_start_matches('@').to_lowercase())
        .bind(f.product_terms.split('|').map(str::trim).filter(|s|!s.is_empty()).map(str::to_lowercase).collect::<Vec<_>>())
        .fetch_all(db)
        .await?)
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Archive {
    market: String,
    provider: String,
    keyword: String,
    batch: Option<Uuid>,
    start: Option<chrono::NaiveDate>,
    end: Option<chrono::NaiveDate>,
    page: u32,
}
pub async fn archive(State(s): State<AppState>, u: AuthUser, Query(q): Query<Archive>) -> Output {
    let market = q.market.trim().to_ascii_uppercase();
    if !market.is_empty() && (market.len() != 2 || !market.bytes().all(|b| b.is_ascii_uppercase()))
        || !["", "shortvid", "tikhub"].contains(&q.provider.as_str())
        || q.keyword.chars().count() > 100
        || matches!((q.start,q.end),(Some(a),Some(b)) if a>b)
    {
        return Err(ApiError::bad("请检查档案筛选条件"));
    }
    let mut value: Value = sqlx::query_scalar(include_str!("archive.sql"))
        .bind(u.tenant_id)
        .bind(market)
        .bind(q.provider)
        .bind(q.keyword.trim().trim_start_matches('@').to_lowercase())
        .bind(q.batch)
        .bind(q.start)
        .bind(q.end)
        .bind(i64::from(q.page.saturating_sub(1)) * 40)
        .fetch_one(&s.pool)
        .await?;
    for item in value["items"].as_array_mut().into_iter().flatten() {add_poster(&s,u.tenant_id,item);}
    Ok(ok(value))
}
pub(super) fn add_poster(s: &AppState, tenant: Uuid, w: &mut Value) {
    if let Some(object) = w["cover_object_id"].as_str().and_then(|v| v.parse().ok()) {
        w["s3_cover_url"] = json!(covers::stored_cover_link(&s.config.jwt_secret,tenant,object));
    }
    let Some(id) = w["video_id"].as_str().and_then(|v| v.parse().ok()) else {
        return;
    };
    if let Some(url) = super::shop_video_file::issue(
        &s.config.jwt_secret,
        tenant,
        super::shop_video_file::MediaOwner::PotentialWork(id),
        w["cover"].as_str(),
        true,
    ) {
        w["poster_url"] = json!(url);
    }
}
pub async fn list(State(s): State<AppState>, u: AuthUser, Query(f): Query<Filter>) -> Output {
    let mut items = cards(&mut *s.pool.acquire().await?, u.tenant_id, &f.checked()?, "").await?;
    for item in &mut items {
        add_poster(&s, u.tenant_id, item);
    }
    Ok(ok(json!({"items":items})))
}
pub async fn search(State(s): State<AppState>, u: AuthUser, Json(f): Json<Filter>) -> Output {
    let mut f = f.checked()?;
    f.batch = None;
    let value = json!(f);
    sqlx::query("INSERT INTO trend_saved(tenant_id,user_id,filter) VALUES($1,$2,$3) ON CONFLICT(tenant_id,user_id,filter) DO UPDATE SET recent_at=now()")
        .bind(u.tenant_id).bind(u.user_id).bind(value).execute(&s.pool).await?;
    sqlx::query("DELETE FROM trend_saved WHERE tenant_id=$1 AND user_id=$2 AND NOT saved AND NOT subscribed AND filter IN (SELECT filter FROM trend_saved WHERE tenant_id=$1 AND user_id=$2 ORDER BY recent_at DESC OFFSET 10)")
        .bind(u.tenant_id).bind(u.user_id).execute(&s.pool).await?;
    Ok(ok(collection::collect(&s, u.tenant_id, &f, "search").await?))
}
#[derive(Deserialize)]
pub struct Save {
    filter: Filter,
    saved: bool,
    subscribed: bool,
}
pub async fn save(State(s): State<AppState>, u: AuthUser, Json(input): Json<Save>) -> Output {
    let mut f = input.filter.checked()?;
    f.batch = None;
    sqlx::query("INSERT INTO trend_saved(tenant_id,user_id,filter,saved,subscribed) VALUES($1,$2,$3,$4,$5) ON CONFLICT(tenant_id,user_id,filter) DO UPDATE SET saved=excluded.saved,subscribed=excluded.subscribed")
        .bind(u.tenant_id).bind(u.user_id).bind(json!(f)).bind(input.saved||input.subscribed).bind(input.subscribed).execute(&s.pool).await?;
    Ok(ok(true))
}
pub async fn saved(State(s): State<AppState>, u: AuthUser) -> Output {
    let rows:Vec<Value>=sqlx::query_scalar("SELECT to_jsonb(x) FROM (SELECT filter,saved,subscribed,recent_at FROM (SELECT *,row_number() OVER(ORDER BY recent_at DESC) AS n FROM trend_saved WHERE tenant_id=$1 AND user_id=$2) h WHERE n<=10 OR saved OR subscribed ORDER BY recent_at DESC) x")
        .bind(u.tenant_id).bind(u.user_id).fetch_all(&s.pool).await?;
    Ok(ok(rows))
}
pub async fn detail(
    State(s): State<AppState>,
    u: AuthUser,
    Path(id): Path<String>,
    Query(f): Query<Filter>,
) -> Output {
    let mut item = cards(&mut *s.pool.acquire().await?, u.tenant_id, &f.checked()?, &id)
        .await?
        .pop()
        .ok_or_else(|| ApiError::not_found("未找到该市场作品"))?;
    let obs:Vec<Value>=sqlx::query_scalar("SELECT (to_jsonb(o)-'tenant_id')||jsonb_build_object('keyword',b.keyword) FROM trend_observations o JOIN trend_batches b ON b.id=o.batch_id WHERE o.tenant_id=$1 AND o.video_id=$2 ORDER BY o.observed_at DESC LIMIT 100")
        .bind(u.tenant_id).bind(&id).fetch_all(&s.pool).await?;
    add_poster(&s, u.tenant_id, &mut item);
    Ok(ok(json!({"item":item,"observations":obs})))
}
#[derive(Deserialize)]
pub struct Decision {
    #[serde(default)]
    product_terms:String,
    market: String,
    action: String,
    #[serde(default)]
    reason: String,
}
pub async fn decide(
    State(s): State<AppState>,
    u: AuthUser,
    Path(id): Path<String>,
    Json(d): Json<Decision>,
) -> Output {
    if !["save", "skip", "adopt", "clear"].contains(&d.action.as_str())
        || d.reason.chars().count() > 400
    {
        return Err(ApiError::bad("无效的选题决定"));
    }
    let f = Filter {
        market: d.market,
        product_terms:d.product_terms,
        ..Default::default()
    }
    .checked()?;
    let snap = cards(&mut *s.pool.acquire().await?, u.tenant_id, &f, &id)
        .await?
        .pop()
        .ok_or_else(|| ApiError::not_found("未找到参考作品"))?;
    let mut tx = s.pool.begin().await?;
    if d.action=="save" {
        sqlx::query("INSERT INTO opportunity_favorites(tenant_id,kind,item_key,payload) VALUES($1,'trend_videos',$2,$3) ON CONFLICT DO NOTHING")
            .bind(u.tenant_id).bind(&id).bind(json!({"title":snap["title"],"image":snap["cover"],"raw":snap})).execute(&mut *tx).await?;
    } else if d.action=="clear" {
        sqlx::query("DELETE FROM opportunity_favorites WHERE tenant_id=$1 AND kind='trend_videos' AND item_key=$2")
            .bind(u.tenant_id).bind(&id).execute(&mut *tx).await?;
    }
    let key:Uuid=sqlx::query_scalar("INSERT INTO trend_decisions(tenant_id,user_id,video_id,action,reason,evidence) VALUES($1,$2,$3,$4,$5,$6) RETURNING id")
        .bind(u.tenant_id).bind(u.user_id).bind(id).bind(d.action).bind(d.reason).bind(&snap).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    let mut snap=snap;
    add_poster(&s,u.tenant_id,&mut snap);
    Ok(ok(json!({"id":key,"item":snap})))
}
pub async fn adoption(State(s): State<AppState>, u: AuthUser, Path(id): Path<Uuid>) -> Output {
    let item:Value=sqlx::query_scalar("SELECT jsonb_build_object('id',id,'reason',reason,'item',d.evidence || jsonb_build_object('cover_object_id',w.cover_object_id,'cover',w.cover)) FROM trend_decisions d JOIN trend_works w USING (tenant_id,video_id) WHERE d.id=$1 AND d.tenant_id=$2 AND d.action='adopt'")
        .bind(id).bind(u.tenant_id).fetch_optional(&s.pool).await?.ok_or_else(||ApiError::not_found("找不到选题"))?;
    let mut item = item;
    add_poster(&s, u.tenant_id, &mut item["item"]);
    Ok(ok(item))
}
pub(super) async fn validate_refs(s: &AppState, t: Uuid, ids: &[Uuid]) -> ApiResult<()> {
    if ids.is_empty() {
        return Ok(());
    }
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM trend_decisions WHERE tenant_id=$1 AND action='adopt' AND id=ANY($2)",
    )
    .bind(t)
    .bind(ids)
    .fetch_one(&s.pool)
    .await?;
    if ids.len() > 12 || count as usize != ids.len() {
        return Err(ApiError::bad("参考选题无效或重复"));
    }
    Ok(())
}
pub(super) async fn source_refs(
    s: &AppState,
    t: Uuid,
    source: &str,
    id: Uuid,
) -> ApiResult<Vec<Uuid>> {
    let sql = match source {
        "ai_task" => "SELECT studio_input->'trend_refs' FROM ai_tasks WHERE id=$1 AND tenant_id=$2",
        "post" => "SELECT payload->'trend_refs' FROM content_posts WHERE id=$1 AND tenant_id=$2",
        _ => return Ok(Vec::new()),
    };
    let data = sqlx::query_scalar::<_, Option<Value>>(sql)
        .bind(id)
        .bind(t)
        .fetch_optional(&s.pool)
        .await?
        .flatten();
    Ok(data
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default())
}
pub async fn batch(State(s): State<AppState>, u: AuthUser, Path(id): Path<Uuid>) -> Output {
    let b = sqlx::query_scalar::<_, Value>(
        "SELECT to_jsonb(b)-'tenant_id' FROM trend_batches b WHERE id=$1 AND tenant_id=$2",
    )
    .bind(id)
    .bind(u.tenant_id)
    .fetch_optional(&s.pool)
    .await?
    .ok_or_else(|| ApiError::not_found("找不到采集记录"))?;
    Ok(ok(b))
}
#[derive(Deserialize)]
pub struct Brief {
    #[serde(default)]
    account: String,
    #[serde(default)]
    brief: String,
}
pub async fn brief(State(s): State<AppState>, u: AuthUser, Query(q): Query<Brief>) -> Output {
    let v:Option<String>=sqlx::query_scalar("SELECT brief FROM trend_briefs WHERE tenant_id=$1 AND account IN ('',$2) ORDER BY (account=$2) DESC LIMIT 1")
        .bind(u.tenant_id).bind(q.account).fetch_optional(&s.pool).await?;
    Ok(ok(v.unwrap_or_default()))
}
pub async fn save_brief(State(s): State<AppState>, u: AuthUser, Json(q): Json<Brief>) -> Output {
    if q.account.len() > 80 || q.brief.chars().count() > 2000 {
        return Err(ApiError::bad("简报过长"));
    }
    sqlx::query("INSERT INTO trend_briefs VALUES($1,$2,$3) ON CONFLICT(tenant_id,account) DO UPDATE SET brief=excluded.brief")
        .bind(u.tenant_id).bind(q.account).bind(q.brief).execute(&s.pool).await?;
    Ok(ok(true))
}
#[derive(Deserialize)]
pub struct Analysis {
    system: String,
    input: String,
    confirmed: bool,
}
pub async fn analyze(State(s): State<AppState>, u: AuthUser, Json(a): Json<Analysis>) -> Output {
    if !a.confirmed
        || a.system.trim().is_empty()
        || a.input.trim().is_empty()
        || a.system.len() > 12000
        || a.input.len() > 30000
    {
        return Err(ApiError::bad("请确认系统提示与分析依据"));
    }
    let settings = ai::load_settings(&s, u.tenant_id).await?;
    Ok(ok(ai::chat(&s, &settings, &a.system, &a.input).await?))
}
pub async fn admin(State(s): State<AppState>, u: AuthUser) -> Output {
    u.require_platform_admin()?;
    let keys: Vec<String> =
        sqlx::query_scalar("SELECT provider FROM trend_providers ORDER BY provider")
            .fetch_all(&s.pool)
            .await?;
    let budgets: Vec<Value> = sqlx::query_scalar("SELECT to_jsonb(b) FROM trend_budgets b")
        .fetch_all(&s.pool)
        .await?;
    let enabled: bool = sqlx::query_scalar("SELECT auto_probe_enabled FROM trend_collection_settings")
        .fetch_one(&s.pool)
        .await?;
    Ok(ok(json!({"configured":keys,"budgets":budgets,"auto_probe_enabled":enabled})))
}

// Serialize enrollment and claims with an administrator changing the platform policy.
async fn auto_probe_enabled(tx: &mut sqlx::PgConnection) -> ApiResult<bool> {
    Ok(sqlx::query_scalar("SELECT auto_probe_enabled FROM trend_collection_settings FOR SHARE")
        .fetch_one(tx)
        .await?)
}

#[derive(Deserialize)]
pub struct AutoProbeSetting {
    enabled: bool,
}
pub async fn set_auto_probe(State(s): State<AppState>, u: AuthUser, Json(p): Json<AutoProbeSetting>) -> Output {
    u.require_platform_admin()?;
    let mut tx = s.pool.begin().await?;
    sqlx::query("UPDATE trend_collection_settings SET auto_probe_enabled=$1")
        .bind(p.enabled)
        .execute(&mut *tx)
        .await?;
    if !p.enabled {
        sqlx::query("UPDATE trend_probes SET state='cancelled' WHERE state='waiting'")
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(ok(p.enabled))
}
#[derive(Deserialize)]
pub struct Key {
    provider: String,
    key: String,
}
pub async fn key(State(s): State<AppState>, u: AuthUser, Json(p): Json<Key>) -> Output {
    u.require_platform_admin()?;
    if !["shortvid", "tikhub"].contains(&p.provider.as_str())
        || !(8..=1024).contains(&p.key.trim().len())
    {
        return Err(ApiError::bad("供应商或凭据格式无效"));
    }
    sqlx::query("INSERT INTO trend_providers VALUES($1,$2) ON CONFLICT(provider) DO UPDATE SET key_enc=excluded.key_enc")
        .bind(p.provider).bind(ai::encrypt_key(&s.config.jwt_secret,p.key.trim())).execute(&s.pool).await?;
    Ok(ok(true))
}
#[derive(Deserialize)]
pub struct Budget {
    tenant_id: Uuid,
    providers: Vec<String>,
    daily_calls: i32,
    monthly_micros: i64,
}
pub async fn budget(State(s): State<AppState>, u: AuthUser, Json(b): Json<Budget>) -> Output {
    u.require_platform_admin()?;
    if !(0..=100000).contains(&b.daily_calls)
        || !(0..=1_000_000_000_000).contains(&b.monthly_micros)
        || b.providers
            .iter()
            .any(|p| !["shortvid", "tikhub"].contains(&p.as_str()))
    {
        return Err(ApiError::bad("额度或供应商无效"));
    }
    sqlx::query("INSERT INTO trend_budgets VALUES($1,$2,$3,$4) ON CONFLICT(tenant_id) DO UPDATE SET providers=excluded.providers,daily_calls=excluded.daily_calls,monthly_micros=excluded.monthly_micros")
        .bind(b.tenant_id).bind(b.providers).bind(b.daily_calls).bind(b.monthly_micros).execute(&s.pool).await?;
    Ok(ok(true))
}
pub async fn report(State(s): State<AppState>, u: AuthUser) -> Output {
    Ok(ok(followup::report(&s, u.tenant_id).await?))
}
pub async fn review(State(s): State<AppState>, u: AuthUser, Json(v): Json<Value>) -> Output {
    if !v.is_object() || v.to_string().len() > 10000 {
        return Err(ApiError::bad("复盘内容无效"));
    }
    sqlx::query("INSERT INTO trend_reviews(tenant_id,user_id,review) VALUES($1,$2,$3)")
        .bind(u.tenant_id)
        .bind(u.user_id)
        .bind(v)
        .execute(&s.pool)
        .await?;
    Ok(ok(true))
}
