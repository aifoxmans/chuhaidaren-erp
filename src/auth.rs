use crate::{error::ApiError, AppState};
use argon2::{
    password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Argon2,
};
use axum::{async_trait, extract::FromRequestParts, http::request::Parts};
use jsonwebtoken::{decode, encode, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Claims {
    pub sub: String, // user id
    pub tenant_id: String,
    pub email: String,
    pub role: String,
    /// platform super admin (sees all tenants)
    #[serde(default)]
    pub padm: bool,
    pub exp: usize,
}

pub fn hash_password(password: &str) -> Result<String, ApiError> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| ApiError::internal(e.to_string()))
}

pub fn verify_password(password: &str, hash: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(hash) else { return false };
    Argon2::default().verify_password(password.as_bytes(), &parsed).is_ok()
}

pub fn make_jwt(
    state: &AppState,
    user_id: Uuid,
    tenant_id: Uuid,
    email: &str,
    role: &str,
    is_platform_admin: bool,
) -> Result<String, ApiError> {
    let exp = (chrono::Utc::now() + chrono::Duration::days(7)).timestamp() as usize;
    let claims = Claims {
        sub: user_id.to_string(),
        tenant_id: tenant_id.to_string(),
        email: email.to_string(),
        role: role.to_string(),
        padm: is_platform_admin,
        exp,
    };
    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret(state.config.jwt_secret.as_bytes()),
    )
    .map_err(|e| ApiError::internal(e.to_string()))
}

pub fn sha256_hex(input: &str) -> String {
    let mut h = Sha256::new();
    h.update(input.as_bytes());
    hex::encode(h.finalize())
}

/// Random tenant plugin API key, shown once to the user.
pub fn new_plugin_api_key() -> String {
    format!("kxx_{}", Uuid::new_v4().simple().to_string() + &Uuid::new_v4().simple().to_string()[..8])
}

#[derive(Debug, Clone)]
pub struct AuthUser {
    pub user_id: Uuid,
    /// Effective tenant for this request. For a platform admin sending an
    /// `x-view-tenant` header this is the viewed tenant, so every
    /// tenant-scoped handler transparently serves that tenant's data.
    pub tenant_id: Uuid,
    /// The tenant the user actually belongs to (never rewritten).
    pub home_tenant_id: Uuid,
    pub email: String,
    pub role: String,
    pub is_platform_admin: bool,
}

impl AuthUser {
    pub fn require_platform_admin(&self) -> Result<(), ApiError> {
        if self.is_platform_admin {
            Ok(())
        } else {
            Err(ApiError::forbidden("platform admin only"))
        }
    }
}

#[async_trait]
impl FromRequestParts<AppState> for AuthUser {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Self::Rejection> {
        let header = parts
            .headers
            .get(axum::http::header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .ok_or_else(|| ApiError::unauthorized("missing Authorization header"))?;
        let token = header.strip_prefix("Bearer ").ok_or_else(|| ApiError::unauthorized("bad Authorization header"))?;
        let data = decode::<Claims>(
            token,
            &DecodingKey::from_secret(state.config.jwt_secret.as_bytes()),
            &Validation::default(),
        )
        .map_err(|_| ApiError::unauthorized("invalid or expired token"))?;
        let home_tenant_id: Uuid = data.claims.tenant_id.parse().map_err(|_| ApiError::unauthorized("bad token"))?;
        // Platform admins may view any tenant's data by naming it in the
        // x-view-tenant header; the header is ignored for everyone else.
        let mut tenant_id = home_tenant_id;
        if data.claims.padm {
            if let Some(v) = parts
                .headers
                .get("x-view-tenant")
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.parse::<Uuid>().ok())
            {
                tenant_id = v;
            }
        }
        Ok(AuthUser {
            user_id: data.claims.sub.parse().map_err(|_| ApiError::unauthorized("bad token"))?,
            tenant_id,
            home_tenant_id,
            email: data.claims.email,
            role: data.claims.role,
            is_platform_admin: data.claims.padm,
        })
    }
}

/// Plugin authentication: resolve tenant from X-Tenant-Api-Key header.
pub async fn tenant_from_plugin_key(state: &AppState, parts: &Parts) -> Result<Uuid, ApiError> {
    let key = parts
        .headers
        .get("x-tenant-api-key")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| ApiError::unauthorized("missing X-Tenant-Api-Key"))?;
    let hash = sha256_hex(key);
    let row: Option<(Uuid,)> = sqlx::query_as("SELECT id FROM tenants WHERE plugin_api_key_hash = $1 AND status = 'active'")
        .bind(&hash)
        .fetch_optional(&state.pool)
        .await?;
    row.map(|r| r.0).ok_or_else(|| ApiError::unauthorized("invalid plugin api key"))
}
