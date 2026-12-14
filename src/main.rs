mod ai;
mod auth;
mod config;
mod error;
mod media_store;
mod routes;
mod tiktok;
mod worker;
mod shop_events;

use axum::{
    routing::{delete, get, patch, post, put},
    Router,
};
use config::Config;
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;
use tower_http::{cors::CorsLayer, services::{ServeDir, ServeFile}};

#[derive(Clone)]
pub struct AppState {
    pub pool: sqlx::PgPool,
    pub config: Config,
    pub http: reqwest::Client,
    pub media_http: reqwest::Client,
    pub business_http: reqwest::Client,
    pub business_proxy_cache: routes::business_proxy::ClientCache,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    dotenvy::dotenv().ok();
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .init();
    if std::env::args().nth(1).as_deref() == Some("--sync-video-models") {
        let base = std::env::args().nth(2).ok_or_else(|| anyhow::anyhow!("Usage: --sync-video-models GATEWAY_URL"))?;
        let key = std::env::var("VIDEO_CATALOG_API_KEY").ok().filter(|s| !s.is_empty());
        let models = routes::video_catalog::fetch(&reqwest::Client::new(), &base, key.as_deref()).await?;
        println!("{}", serde_json::to_string_pretty(&models)?);
        return Ok(());
    }
    let config = Config::from_env();
    let reference_worker = std::env::args().nth(1).as_deref() == Some("--reference-worker");
    if reference_worker && !routes::reference_jobs::enabled() {
        anyhow::bail!("Reference processing is paused; worker was not started");
    }
    let business_http = routes::business::http_client(&routes::business::deployment_proxy_url())?;
    let pool = PgPoolOptions::new()
        .max_connections(if reference_worker { 3 } else { 10 })
        .connect(&config.database_url)
        .await?;
    let state = AppState {
        pool,
        config: config.clone(),
        http: reqwest::Client::new(),
        media_http: media_store::client()?,
        business_http,
        business_proxy_cache: Default::default(),
    };
    if reference_worker {
        // Dedicated process: no HTTP listener, migrations or other business jobs.
        return routes::reference_jobs::run_worker(state).await
            .map_err(|error| anyhow::anyhow!("{}", error.msg));
    }
    if std::env::args().nth(1).as_deref() == Some("--check-business-egress") {
        let client = if std::env::args().nth(2).as_deref() == Some("--deployment-default") {
            state.business_http.clone()
        } else {
            routes::business_proxy::active_client(&state).await
                .map_err(|error| anyhow::anyhow!("{}", error.msg))?
        };
        routes::business::check_egress(&client).await?;
        println!("Business API TLS connection verified (HTTP 405 for GET).");
        return Ok(());
    }
    if std::env::args().nth(1).as_deref()==Some("--seed-business-app"){
        return routes::business::seed_from_stdin(&state).await;
    }
    sqlx::migrate!("./migrations").run(&state.pool).await?;
    if std::env::args().nth(1).as_deref()==Some("--migrate-s3-media"){
        return media_store::migrate(&state).await.map_err(|e|anyhow::anyhow!("{}",e.msg));
    }
    tracing::info!("migrations applied");
    seed_platform_app(&state).await;
    seed_platform_admin(&state).await;
    worker::spawn(state.clone());
    routes::potential::spawn(state.clone());
    routes::product_copy::spawn(state.clone());
    media_store::start_migration(state.clone());

    let api = Router::new()
        .route("/trends/potential", get(routes::potential::list).post(routes::potential::search))
        .route("/trends/archive", get(routes::potential::archive))
        .route("/trends/stored-covers/:sealed", get(routes::potential::stored_cover))
        .route("/trends/covers/:sealed", get(routes::shop_video_file::stream))
        .route("/trends/saved", get(routes::potential::saved).put(routes::potential::save))
        .route("/trends/batches/:id", get(routes::potential::batch))
        .route("/trends/brief", get(routes::potential::brief).put(routes::potential::save_brief))
        .route("/trends/works/:id", get(routes::potential::detail).post(routes::potential::decide))
        .route("/trends/adoptions/:id", get(routes::potential::adoption))
        .route("/trends/product-terms/:id", post(routes::potential::product_terms::analyze))
        .route("/trends/analyze", post(routes::potential::analyze))
        .route("/trends/report", get(routes::potential::report).post(routes::potential::review))
        .route("/trends/admin", get(routes::potential::admin))
        .route("/trends/admin/auto-probe", put(routes::potential::set_auto_probe))
        .route("/trends/admin/key", put(routes::potential::key))
        .route("/trends/admin/budget", put(routes::potential::budget))
        .route("/platform-storage",get(media_store::get).put(media_store::save))
        .route("/platform-storage/test",post(media_store::test))
        .route("/platform-storage/migration",get(media_store::migration_status))
        .route("/references/connections", get(routes::reference_sources::connections).put(routes::reference_sources::save))
        .route("/references/connections/:id", axum::routing::delete(routes::reference_sources::remove))
        .route("/references/business/:source", get(routes::reference_sources::business_source))
        .route("/references/resolver/accounts/:tenant", get(routes::reference_resolver::account).put(routes::reference_resolver::save_account).delete(routes::reference_resolver::remove_account))
        .route("/references/jobs", get(routes::reference_jobs::list).post(routes::reference_jobs::create))
        .route("/references/jobs/upload", post(routes::reference_jobs::upload).layer(axum::extract::DefaultBodyLimit::max(100*1024*1024)))
        .route("/references/jobs/:id", get(routes::reference_jobs::get))
        .route("/references/jobs/:id/retry", post(routes::reference_jobs::retry))
        .route("/references/video-file", post(routes::reference_media::relay))
        .route("/references/video-objects", post(routes::reference_media::archive).layer(axum::extract::DefaultBodyLimit::max(40*1024*1024)))
        .route("/references/video-objects/:id", get(routes::reference_media::metadata))
        .route("/references/resolve-video", post(routes::reference_resolver::resolve))
        .route("/references/collaborations", get(routes::reference_sources::collaborations))
        .route("/business/app", get(routes::business::list_apps).post(routes::business::create).put(routes::business::configure))
        .route("/business/proxy", get(routes::business_proxy::get).put(routes::business_proxy::save))
        .route("/business/proxy/test", post(routes::business_proxy::test))
        .route("/business/accounts", get(routes::business::accounts))
        .route("/business/accounts/:id", delete(routes::business::disconnect))
        .route("/business/accounts/:id/record", delete(routes::business::remove_record))
        .route("/business/authorize", post(routes::business::start))
        .route("/business/accounts/:id/avatar", get(routes::account_avatar::business))
        .route("/creators/:id/avatar", get(routes::account_avatar::creator))
        .route("/business/accounts/:id/profile", post(routes::business::profile))
        .route("/business/video-cover/:ticket", get(routes::shop_video_file::stream))
        .route("/business/accounts/:id/videos", get(routes::business_content::videos))
        .route("/business/accounts/:id/insights", get(routes::business_content::insights))
        .route("/business/accounts/:id/comments", get(routes::business_content::comments).post(routes::business_content::edit_comment))
        .route("/business/accounts/:id/privacy", get(routes::business_content::privacy))
        .route("/business/accounts/:id/posts", get(routes::business_content::history).post(routes::business_content::publish))
        .route("/business/accounts/:id/posts/:post/status", post(routes::business_content::status))
        .route("/business/originals/:item", get(routes::business_content::original))
        .route("/auth/register", post(routes::register))
        .route("/auth/login", post(routes::login))
        .route("/tenant/me", get(routes::tenant_me))
        .route("/tenant/plugin-key/rotate", post(routes::rotate_plugin_key))
        .route("/platforms", get(routes::list_platforms).post(routes::create_platform))
        .route("/platform-apps", get(routes::platform_apps::list).post(routes::platform_apps::create))
        .route("/platform-apps/:id", put(routes::platform_apps::update))
        .route("/shops", get(routes::shops::list_shops))
        .route("/shops/tiktok/authorize-url", post(routes::shops::authorize_url))
        .route("/shops/tiktok/apps", get(routes::shops::list_authorize_apps))
        .route("/shops/:id/refresh-token", post(routes::shops::refresh_shop_token))
        .route("/creators", get(routes::creators::list_creators))
        .route("/creators/tiktok/authorize-url", post(routes::creators::creator_authorize_url))
        .route("/creators/:id/refresh-token", post(routes::creators::refresh_creator_token))
        .route("/creators/:id/refresh-profile", post(routes::creators::refresh_creator_profile))
        .route("/content/upload", post(routes::content::upload_video).layer(axum::extract::DefaultBodyLimit::max(101 * 1024 * 1024)))
        .route("/content/caption", post(routes::captions::extract).layer(axum::extract::DefaultBodyLimit::max(3 * 1024 * 1024)))
        .route("/content/caption/source", post(routes::captions::source))
        .route("/ai/copy/preferences", get(routes::copywriting::preferences).put(routes::copywriting::save_preferences))
        .route("/ai/translate", post(routes::copywriting::translate))
        .route("/ai/copy/rewrite", post(routes::copywriting::rewrite))
        .route("/content/posts", get(routes::content::list_posts).post(routes::content::create_post))
        .route("/content/posts/from-link", post(routes::content::create_post_from_link))
        .route("/content/photo-tasks", post(routes::content::retired_photo_task))
        .route("/content/plans", post(routes::content_plan::create))
        .route("/content/studio", post(routes::studio::enqueue).layer(axum::extract::DefaultBodyLimit::max(101 * 1024 * 1024)))
        .route("/content/studio/:id/media", get(routes::studio::media))
        .route("/studio/play/:kind/:id", post(routes::playback::authorize).get(routes::playback::play))
        .route("/content/studio/:id/action", post(routes::studio::action))
        .route("/studio/accounts", get(routes::studio_people::accounts))
        .route("/studio/cast", get(routes::studio_people::list).post(routes::studio_people::save).layer(axum::extract::DefaultBodyLimit::max(32*1024*1024)))
        .route("/studio/cast/:id", axum::routing::delete(routes::studio_people::remove))
        .route("/studio/portrait", post(routes::studio_people::portrait).layer(axum::extract::DefaultBodyLimit::max(16*1024*1024)))
        .route("/studio/voice", post(routes::studio_people::voice))
        .route("/studio/boards/:id", post(routes::remix::board).layer(axum::extract::DefaultBodyLimit::max(3*1024*1024)))
        .route("/studio/templates", get(routes::remix::templates))
        .route("/ai/videos", post(routes::studio::generate))
        .route("/ai/video-models", get(routes::video_catalog_store::catalog))
        .route("/ai/videos/with-files", post(routes::studio::generate_with_files).layer(axum::extract::DefaultBodyLimit::max(101 * 1024 * 1024)))
        .route("/ai/video-assets/:token", get(routes::studio::asset_media))
        .route("/ai/videos/:id/media", get(routes::studio::generation_media))
        .route_service("/assets/files/tiktokytv4TDvvPPr0jnv1FobdKw1Fk9WHLzVx.txt", ServeFile::new(format!("{}/tiktok-verification/tiktokytv4TDvvPPr0jnv1FobdKw1Fk9WHLzVx.txt",config.web_dist)))
        .route("/assets/files/:key/:name", get(routes::materials::deliver))
        .route("/assets/materials/:source/:id", get(routes::materials::selection).post(routes::materials::resolve))
        .route("/assets/upload", post(routes::materials::upload).layer(axum::extract::DefaultBodyLimit::max(101 * 1024 * 1024)))
        .route("/assets/works/:source/:id", delete(routes::assets::delete_work))
        .route("/content/posts/:id", delete(routes::content::delete_task))
        .route("/content/posts/:id/material", get(routes::materials::task_material))
        .route("/assets/works", get(routes::assets::works))
        .route("/assets/brands", get(routes::assets::brand_list).post(routes::assets::brand_create))
        .route("/assets/brands/:id", put(routes::assets::brand_update).delete(routes::assets::brand_delete))
        .route("/assets/knowledge/:product_id", get(routes::assets::knowledge_get).put(routes::assets::knowledge_put).delete(routes::assets::delete_knowledge))
        .route("/content/posts/:id/refresh-status", post(routes::content::refresh_post_status))
        .route("/creators/:id/showcase", get(routes::content::creator_showcase))
        .route("/creators/:id/shop-products", get(routes::content::creator_shop_products))
        .route("/analytics/shop-performance", get(routes::analytics::shop_performance))
        .route("/analytics/shop-products", get(routes::analytics::shop_products_performance))
        .route("/analytics/shop-video-overview", get(routes::analytics::shop_video_overview))
        .route("/analytics/shop-video-file/:ticket", get(routes::shop_video_file::stream))
        .route("/analytics/shop-video-media", get(routes::analytics::shop_video_media))
        .route("/analytics/shop-videos", get(routes::analytics::shop_videos_performance))
        .route("/analytics/bestselling", get(routes::analytics::bestselling))
        .route("/analytics/creator-media", get(routes::media::creator_media))
        .route("/analytics/live-room", get(routes::analytics::live_room_stats))
        .route("/finance/statements", get(routes::finance::statements))
        .route("/support/conversations", get(routes::support::conversations))
        .route("/ai/settings", get(routes::ai_settings::get_settings).put(routes::ai_settings::save_settings))
        .route("/ai/settings/test", post(routes::ai_settings::test_settings))
        .route("/ai/tasks", get(routes::ai_settings::list_tasks))
        .route("/products/:id/optimize/context", get(routes::optimize::context))
        .route("/products/:id/optimize/generate", post(routes::optimize::generate))
        .route("/products/:id/optimize/records", get(routes::optimize::records).post(routes::optimize::manual_draft))
        .route("/optimize/records/:rid/draft", post(routes::optimize::save_draft))
        .route("/optimizer/products", get(routes::opportunities::optimizer_products))
        .route("/opportunities/favorites", get(routes::opportunities::favorites_list))
        .route("/opportunities/favorites", post(routes::opportunities::favorites_add))
        .route("/opportunities/favorites", delete(routes::opportunities::favorites_remove))
        .route("/opportunities/keywords", get(routes::opportunities::keywords))
        .route("/optimize/records/:rid/apply", post(routes::optimize::apply))
        .route("/optimize/records/:rid/rollback", post(routes::optimize::rollback))
        .route("/support/conversations/:cid/messages", get(routes::support::messages))
        .route("/support/conversations/:cid/read", post(routes::support::mark_read))
        .route("/support/conversations/:cid/send", post(routes::support::send_message))
        .route("/finance/payments", get(routes::finance::payments))
        .route("/finance/withdrawals", get(routes::finance::withdrawals))
        .route("/ops/products/:id/delete", post(routes::ops::delete_product))
        .route("/ops/products/:id/recover", post(routes::ops::recover_product))
        .route("/ops/promotions/:shop_id/activities/:activity_id/deactivate", post(routes::ops::deactivate_activity))
        .route("/ops/promotions/:shop_id/activities/:activity_id/remove-products", post(routes::ops::remove_activity_products))
        .route("/ops/orders/:id/packages/combine", post(routes::ops::combine_packages))
        .route("/ops/orders/:id/packages/uncombine", post(routes::ops::uncombine_package))
        .route("/ops/orders/:id/packages/deliver", post(routes::ops::update_delivery_status))
        .route("/shops/:id/sync/products", post(routes::shops::sync_products))
        .route("/shops/:id/sync/orders/:job_id", get(routes::shops::order_sync_status))
        .route("/shops/:id/sync/orders", post(routes::shops::sync_orders))
        .route("/products", get(routes::catalog::list_products))
        .route("/products/:id", get(routes::catalog::get_product))
        .route("/products/:id/status", patch(routes::catalog::update_product_status))
        .route("/products/:id/edit", post(routes::catalog::edit_product))
        .route("/products/:id/clone", post(routes::product_copy::enqueue))
        .route("/products/copy-jobs", get(routes::product_copy::jobs))
        .route("/products/copy-jobs/:id/retry", post(routes::product_copy::retry))
        .route("/products/copy-images/:id", get(routes::product_copy::image))
        .route("/products/:id/publish", post(routes::catalog::publish_product))
        .route("/orders", get(routes::catalog::list_orders))
        .route("/orders/:id", get(routes::catalog::get_order))
        .route("/orders/:id/recipient/refresh", post(routes::catalog::refresh_order_recipient))
        .route("/sync-jobs", get(routes::list_sync_jobs))
        .route("/api-logs", get(routes::list_api_logs))
        .route("/webhook-events", get(routes::list_webhook_events))
        .route("/menu-config", get(routes::menu::effective_config))
        .route("/admin/menu-config", get(routes::menu::admin_list).put(routes::menu::admin_set))
        .route("/admin/overview", get(routes::admin::overview))
        .route("/admin/tenants", get(routes::admin::tenants))
        .route("/admin/tenants/:id/plugin-key/rotate", post(routes::admin::rotate_tenant_plugin_key))
        .route("/admin/shops", get(routes::admin::shops))
        .route("/admin/products", get(routes::admin::products))
        .route("/admin/orders", get(routes::admin::orders))
        .route("/admin/api-logs", get(routes::admin::api_logs))
        .route("/admin/webhook-events", get(routes::admin::webhook_events))
        .route("/admin/sync-jobs", get(routes::admin::sync_jobs))
        .route("/admin/scheduler", get(routes::admin::scheduler))
        .route("/plugin/v1/shops", get(routes::catalog::plugin_list_shops))
        .route("/plugin/v1/products", post(routes::catalog::plugin_create_product));

    let app = Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/auth/tiktok-business/callback/", get(routes::business::callback))
        .route("/auth/tiktok/callback", get(routes::shops::tiktok_callback))
        .route("/webhooks/tiktok", post(routes::webhooks::tiktok_webhook))
        .route("/img-proxy", get(routes::img_proxy))
        .nest("/api", api)
        .fallback_service(
            ServeDir::new(&config.web_dist)
                .append_index_html_on_directories(true)
                // SPA fallback: client-side routes (e.g. the /shops?authorized=1
                // redirect target after the TikTok OAuth callback) have no file
                // on disk; serve the app shell instead of a 404.
                .fallback(ServeFile::new(format!("{}/index.html", config.web_dist))),
        )
        .layer(axum::middleware::map_response(revalidate_html))
        .layer(CorsLayer::permissive())
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(&config.bind_addr).await?;
    tracing::info!("listening on {}", config.bind_addr);
    axum::serve(listener, app).await?;
    Ok(())
}

// A cached SPA document can otherwise keep loading a previous deployment's JS bundle.
async fn revalidate_html(mut response: axum::response::Response) -> axum::response::Response {
    use axum::http::{header, HeaderValue};
    let headers=response.headers_mut();
    if !headers.contains_key(header::CACHE_CONTROL)
        && headers.get(header::CONTENT_TYPE).and_then(|h|h.to_str().ok()).is_some_and(|v|v.starts_with("text/html")) {
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    }
    response
}

/// If TIKTOK_APP_KEY / TIKTOK_SERVICE_ID are set in env and no platform app exists
/// yet, seed the Kuaxixing TikTok Shop app (secret comes from env only, never the repo).
async fn seed_platform_app(state: &AppState) {
    if state.config.tiktok_app_key.is_empty() {
        return;
    }
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM platform_apps")
        .fetch_one(&state.pool)
        .await
        .unwrap_or(0);
    if count > 0 {
        return;
    }
    let platform_id: Option<uuid::Uuid> =
        sqlx::query_scalar("SELECT id FROM platforms WHERE code = 'tiktok_shop'")
            .fetch_optional(&state.pool)
            .await
            .ok()
            .flatten();
    let Some(platform_id) = platform_id else { return };
    let _ = sqlx::query(
        "INSERT INTO platform_apps (platform_id, region, app_key, app_secret, service_id, redirect_url)
         VALUES ($1,'US',$2,$3,$4,$5) ON CONFLICT DO NOTHING",
    )
    .bind(platform_id)
    .bind(&state.config.tiktok_app_key)
    .bind(&state.config.tiktok_app_secret)
    .bind(&state.config.tiktok_service_id)
    .bind(format!("{}/auth/tiktok/callback", state.config.public_base_url))
    .execute(&state.pool)
    .await;
    tracing::info!("seeded TikTok platform app from env");
}

/// Seed the platform super admin from PLATFORM_ADMIN_EMAIL /
/// PLATFORM_ADMIN_PASSWORD. The admin belongs to a dedicated `platform`
/// tenant; its JWT carries the platform-admin flag and bypasses tenant
/// scoping in the /admin views. Re-running only ensures the flag is set —
/// the password is never overwritten after first creation.
async fn seed_platform_admin(state: &AppState) {
    let email = state.config.platform_admin_email.trim().to_lowercase();
    let password = &state.config.platform_admin_password;
    if email.is_empty() || password.is_empty() {
        return;
    }
    let tenant_id: Uuid = match sqlx::query_scalar(
        "INSERT INTO tenants (name, slug) VALUES ('平台管理', 'platform') ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name RETURNING id",
    )
    .fetch_one(&state.pool)
    .await
    {
        Ok(id) => id,
        Err(e) => {
            tracing::warn!("seed platform admin tenant failed: {e}");
            return;
        }
    };
    let existing: Option<Uuid> = sqlx::query_scalar("SELECT id FROM users WHERE tenant_id = $1 AND email = $2")
        .bind(tenant_id)
        .bind(&email)
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten();
    if existing.is_some() {
        let _ = sqlx::query("UPDATE users SET is_platform_admin = TRUE, role = 'platform_admin' WHERE tenant_id = $1 AND email = $2")
            .bind(tenant_id)
            .bind(&email)
            .execute(&state.pool)
            .await;
        return;
    }
    let Ok(hash) = auth::hash_password(password) else { return };
    let _ = sqlx::query(
        "INSERT INTO users (tenant_id, email, password_hash, role, is_platform_admin) VALUES ($1,$2,$3,'platform_admin',TRUE)",
    )
    .bind(tenant_id)
    .bind(&email)
    .bind(&hash)
    .execute(&state.pool)
    .await;
    tracing::info!("seeded platform admin {email}");
}
