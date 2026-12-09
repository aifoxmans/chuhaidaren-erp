ALTER TABLE business_posts ADD COLUMN studio_post_id uuid UNIQUE REFERENCES content_posts(id);
CREATE INDEX content_posts_library_source ON content_posts(tenant_id,(payload->>'material_source'),(payload->>'material_id')) WHERE payload ? 'material_id';

CREATE FUNCTION reflect_business_task() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE content_posts SET status=CASE NEW.status
        WHEN 'PUBLISH_COMPLETE' THEN 'success' WHEN 'FAILED' THEN 'failed' WHEN 'UNKNOWN' THEN 'unknown'
        WHEN 'SUBMITTING' THEN 'posting' WHEN 'SEND_TO_USER_INBOX' THEN 'success' ELSE 'processing' END,
        error=NULLIF(NEW.reason,''), updated_at=now(),
        payload=jsonb_set(payload,'{business_account_id}',to_jsonb(NEW.account_id))
    WHERE id=NEW.studio_post_id;
    RETURN NEW;
END $$;
CREATE TRIGGER reflect_business_task AFTER INSERT OR UPDATE OF status,reason ON business_posts
    FOR EACH ROW WHEN (NEW.studio_post_id IS NOT NULL) EXECUTE FUNCTION reflect_business_task();
