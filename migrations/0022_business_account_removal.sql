-- Keep the identity used by publishing history when a tenant removes its authorization.
ALTER TABLE business_accounts ADD COLUMN removed_at timestamptz;
