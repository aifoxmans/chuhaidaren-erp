CREATE TABLE studio_people (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants ON DELETE CASCADE,
    name text NOT NULL,
    description text NOT NULL,
    portrait uuid NOT NULL REFERENCES media_objects,
    voice uuid REFERENCES media_objects,
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(tenant_id, id)
);

CREATE TABLE studio_cast (
    tenant_id uuid NOT NULL,
    person_id uuid NOT NULL,
    creator_id uuid REFERENCES creators ON DELETE CASCADE,
    business_id uuid REFERENCES business_accounts ON DELETE CASCADE,
    is_default boolean NOT NULL,
    FOREIGN KEY(tenant_id, person_id) REFERENCES studio_people(tenant_id, id) ON DELETE CASCADE,
    CHECK (num_nonnulls(creator_id, business_id) = 1),
    UNIQUE (person_id, creator_id),
    UNIQUE (person_id, business_id)
);
CREATE UNIQUE INDEX studio_default_creator ON studio_cast(creator_id) WHERE is_default;
CREATE UNIQUE INDEX studio_default_business ON studio_cast(business_id) WHERE is_default;
CREATE INDEX studio_daily_counts ON content_posts(tenant_id,created_at) WHERE task_deleted_at IS NULL;

-- The same ranking video can be saved from either feed. Adoption does not unsave a template.
INSERT INTO opportunity_favorites(tenant_id,kind,item_key,payload,created_at)
SELECT tenant_id,'trend_videos',video_id,jsonb_build_object('title',evidence->>'title','image',evidence->>'cover','raw',evidence),created_at
FROM (SELECT DISTINCT ON (tenant_id,video_id) * FROM trend_decisions
      WHERE action IN ('save','clear') ORDER BY tenant_id,video_id,created_at DESC,id DESC) latest
WHERE action='save' ON CONFLICT DO NOTHING;

CREATE TABLE studio_boards (
    tenant_id uuid NOT NULL REFERENCES tenants ON DELETE CASCADE,
    source_id uuid NOT NULL REFERENCES studio_reference_videos(object_id) ON DELETE CASCADE,
    sheet uuid REFERENCES media_objects,
    duration double precision NOT NULL,
    script text,
    PRIMARY KEY(tenant_id,source_id)
);
ALTER TABLE ai_tasks ADD COLUMN remix_stage text, ADD COLUMN remix_due timestamptz,
    ADD COLUMN remix_error text, ADD COLUMN remix_previous_id text;
CREATE INDEX ai_remix_due ON ai_tasks(remix_due) WHERE remix_due IS NOT NULL;
CREATE INDEX studio_video_key ON ai_tasks(tenant_id, (studio_input#>>'{remix,video_id}'));

CREATE OR REPLACE FUNCTION mark_trend_publication() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status IN ('success','published','PUBLISHED') AND NEW.trend_public_at IS NULL AND
       (EXISTS(SELECT 1 FROM trend_decisions d WHERE d.tenant_id=NEW.tenant_id AND d.action='adopt')
        OR EXISTS(SELECT 1 FROM ai_tasks a WHERE a.tenant_id=NEW.tenant_id
          AND a.id::text=COALESCE(NEW.payload->>'ai_task_id', NEW.payload->>'material_id') AND a.studio_input ? 'remix')) AND
       NOT EXISTS(SELECT 1 FROM business_posts b WHERE b.studio_post_id=NEW.id AND b.status='SEND_TO_USER_INBOX') THEN
        NEW.trend_public_at=now();
    END IF;
    RETURN NEW;
END $$;
