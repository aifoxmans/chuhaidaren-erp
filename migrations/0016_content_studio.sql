-- Operators can assign the publishing account after a creation is submitted.
ALTER TABLE content_posts ALTER COLUMN creator_id DROP NOT NULL;
CREATE TABLE content_video_media (
    post_id UUID PRIMARY KEY REFERENCES content_posts(id) ON DELETE CASCADE,
    mime TEXT NOT NULL,
    media BYTEA NOT NULL
);
ALTER TABLE ai_tasks ADD COLUMN studio_input JSONB;
