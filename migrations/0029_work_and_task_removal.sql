-- An archived work and its publishing task can share one content_posts row.
ALTER TABLE content_posts ADD COLUMN work_deleted_at timestamptz, ADD COLUMN task_deleted_at timestamptz;
ALTER TABLE ai_tasks ADD COLUMN work_deleted_at timestamptz;
ALTER TABLE library_uploads ADD COLUMN work_deleted_at timestamptz;
