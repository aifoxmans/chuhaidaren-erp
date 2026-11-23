use std::env;

#[derive(Clone, Debug)]
pub struct Config {
    pub database_url: String,
    pub bind_addr: String,
    pub jwt_secret: String,
    pub web_dist: String,
    /// Seed a platform app from env on boot when the table is empty (Kuaxixing TikTok app).
    pub tiktok_app_key: String,
    pub tiktok_app_secret: String,
    pub tiktok_service_id: String,
    pub public_base_url: String,
    /// Platform super admin, seeded on boot when both are set. The admin user
    /// belongs to a dedicated "platform" tenant and can view all tenants.
    pub platform_admin_email: String,
    pub platform_admin_password: String,
    /// Scheduled incremental sync cadence per authorized shop.
    pub sync_orders_interval_min: i64,
    pub sync_products_interval_min: i64,
}

impl Config {
    pub fn from_env() -> Self {
        Self {
            database_url: env::var("DATABASE_URL")
                .unwrap_or_else(|_| "postgres://erp:erp@localhost:5432/erp".to_string()),
            bind_addr: env::var("BIND_ADDR").unwrap_or_else(|_| "0.0.0.0:8080".to_string()),
            jwt_secret: env::var("JWT_SECRET")
                .unwrap_or_else(|_| "dev-only-change-me-in-production".to_string()),
            web_dist: env::var("WEB_DIST").unwrap_or_else(|_| "web/dist".to_string()),
            tiktok_app_key: env::var("TIKTOK_APP_KEY").unwrap_or_default(),
            tiktok_app_secret: env::var("TIKTOK_APP_SECRET").unwrap_or_default(),
            tiktok_service_id: env::var("TIKTOK_SERVICE_ID").unwrap_or_default(),
            public_base_url: env::var("PUBLIC_BASE_URL")
                .unwrap_or_else(|_| "https://erp.kuaxixing.com".to_string()),
            platform_admin_email: env::var("PLATFORM_ADMIN_EMAIL").unwrap_or_default(),
            platform_admin_password: env::var("PLATFORM_ADMIN_PASSWORD").unwrap_or_default(),
            sync_orders_interval_min: env::var("SYNC_ORDERS_INTERVAL_MIN")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(15),
            sync_products_interval_min: env::var("SYNC_PRODUCTS_INTERVAL_MIN")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(60),
        }
    }
}
