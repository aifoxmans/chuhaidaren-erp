mod auth;
mod config;
mod error;
mod routes;
mod tiktok;
mod worker;

use axum::{
    routing::{get, patch, post},
    Router,
};
use config::Config;
use sqlx::postgres::PgPoolOptions;
use tower_http::{cors::CorsLayer, services::ServeDir};

#[derive(Clone)]
pub struct AppState {
    pub pool: sqlx::PgPool,
    pub config: Config,
    pub http: reqwest::Client,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    dotenvy::dotenv().ok();
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .init();
    let config = Config::from_env();
    let pool = PgPoolOptions::new()
        .max_connections(10)
        .connect(&config.database_url)
        .await?;
    sqlx::migrate!("./migrations").run(&pool).await?;
    tracing::info!("migrations applied");

    let state = AppState {
        pool,
        config: config.clone(),
        http: reqwest::Client::new(),
    };
    seed_platform_app(&state).await;
    worker::spawn(state.clone());

    let api = Router::new()
        .route("/auth/register", post(routes::register))
        .route("/auth/login", post(routes::login))
        .route("/tenant/me", get(routes::tenant_me))
        .route("/tenant/plugin-key/rotate", post(routes::rotate_plugin_key))
        .route("/platforms", get(routes::list_platforms).post(routes::create_platform))
        .route("/platform-apps", get(routes::list_platform_apps).post(routes::create_platform_app))
        .route("/shops", get(routes::shops::list_shops))
        .route("/shops/tiktok/authorize-url", post(routes::shops::authorize_url))
        .route("/shops/:id/refresh-token", post(routes::shops::refresh_shop_token))
        .route("/shops/:id/sync/products", post(routes::shops::sync_products))
        .route("/shops/:id/sync/orders", post(routes::shops::sync_orders))
        .route("/products", get(routes::catalog::list_products))
        .route("/products/:id", get(routes::catalog::get_product))
        .route("/products/:id/status", patch(routes::catalog::update_product_status))
        .route("/products/:id/publish", post(routes::catalog::publish_product))
        .route("/orders", get(routes::catalog::list_orders))
        .route("/orders/:id", get(routes::catalog::get_order))
        .route("/sync-jobs", get(routes::list_sync_jobs))
        .route("/plugin/v1/shops", get(routes::catalog::plugin_list_shops))
        .route("/plugin/v1/products", post(routes::catalog::plugin_create_product));

    let app = Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/auth/tiktok/callback", get(routes::shops::tiktok_callback))
        .nest("/api", api)
        .fallback_service(ServeDir::new(&config.web_dist).append_index_html_on_directories(true))
        .layer(CorsLayer::permissive())
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(&config.bind_addr).await?;
    tracing::info!("listening on {}", config.bind_addr);
    axum::serve(listener, app).await?;
    Ok(())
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
        // The env is the source of truth for the app credentials: an early
        // first boot may have seeded the row with an empty secret, so refresh
        // the stored secret/service_id/redirect_url from env on every boot.
        if !state.config.tiktok_app_secret.is_empty() {
            let _ = sqlx::query(
                "UPDATE platform_apps SET app_secret = $1, service_id = $2, redirect_url = $3
                 WHERE app_key = $4",
            )
            .bind(&state.config.tiktok_app_secret)
            .bind(&state.config.tiktok_service_id)
            .bind(format!(
                "{}/auth/tiktok/callback",
                state.config.public_base_url
            ))
            .bind(&state.config.tiktok_app_key)
            .execute(&state.pool)
            .await;
            tracing::info!("refreshed TikTok platform app credentials from env");
        }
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
