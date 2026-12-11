ALTER TABLE trend_works
    ADD COLUMN cover_object_id uuid REFERENCES media_objects(id) ON DELETE SET NULL,
    ADD COLUMN cover_retry_at timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN cover_failures smallint NOT NULL DEFAULT 0;

CREATE INDEX trend_works_cover_queue ON trend_works(cover_retry_at, first_seen)
    WHERE cover_object_id IS NULL AND cover IS NOT NULL;
CREATE INDEX trend_works_cover_object ON trend_works(cover_object_id)
    WHERE cover_object_id IS NOT NULL;
