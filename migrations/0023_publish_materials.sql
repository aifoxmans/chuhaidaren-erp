ALTER TABLE ai_tasks ADD COLUMN media_object_id uuid REFERENCES media_objects(id),
    ADD COLUMN archive_retry_at timestamptz;
CREATE INDEX studio_video_archive_queue ON ai_tasks(created_at DESC)
    WHERE media_object_id IS NULL AND studio_input IS NOT NULL AND gateway_task_id IS NOT NULL
      AND kind='video' AND status IN ('succeeded','completed');

CREATE TABLE library_uploads (
    object_id uuid PRIMARY KEY REFERENCES media_objects(id),
    title text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
