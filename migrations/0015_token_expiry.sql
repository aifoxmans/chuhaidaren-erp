-- Earlier code added a Unix expiry timestamp to now(), producing dates such
-- as 2083. Invalidate only those impossible access expiries. Keep credentials
-- intact: the normal on-demand / scheduled refresh obtains authoritative
-- access AND refresh expiries, without guessing either from old audit times.
UPDATE shop_tokens SET access_token_expires_at = now()
WHERE access_token_expires_at > now() + interval '10 years';

UPDATE creator_tokens SET access_token_expires_at = now()
WHERE access_token_expires_at > now() + interval '10 years';

UPDATE oauth_callbacks SET access_token_expires_at = now()
WHERE access_token_expires_at > now() + interval '10 years';
