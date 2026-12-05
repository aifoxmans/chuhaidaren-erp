CREATE TABLE media_store_settings (
    singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
    api_base text NOT NULL,
    bucket text NOT NULL,
    prefix text NOT NULL,
    token_enc text NOT NULL
);

CREATE TABLE media_objects (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    bucket text NOT NULL,
    object_key text NOT NULL,
    mime text NOT NULL,
    byte_size bigint NOT NULL CHECK (byte_size > 0),
    sha256 text NOT NULL,
    upload_key uuid NOT NULL DEFAULT gen_random_uuid(),
    committed boolean NOT NULL DEFAULT false,
    UNIQUE(tenant_id, sha256, mime),
    UNIQUE(bucket,object_key)
);

ALTER TABLE content_video_media ALTER COLUMN media DROP NOT NULL,
    ADD COLUMN retry_after timestamptz,
    ADD COLUMN object_id uuid REFERENCES media_objects(id),
    ADD CHECK ((media IS NULL) <> (object_id IS NULL));
ALTER TABLE studio_video_assets ALTER COLUMN media DROP NOT NULL,
    ADD COLUMN retry_after timestamptz,
    ADD COLUMN object_id uuid REFERENCES media_objects(id),
    ADD CHECK ((media IS NULL) <> (object_id IS NULL));
CREATE INDEX legacy_content_media ON content_video_media(post_id) WHERE media IS NOT NULL;
CREATE INDEX legacy_studio_media ON studio_video_assets(token) WHERE media IS NOT NULL;

CREATE TABLE creator_uploaded_files (
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    creator_id uuid NOT NULL REFERENCES creators(id) ON DELETE CASCADE,
    file_id text NOT NULL,
    object_id uuid NOT NULL REFERENCES media_objects(id),
    PRIMARY KEY(tenant_id,creator_id,file_id)
);
