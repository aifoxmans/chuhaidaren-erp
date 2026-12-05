CREATE TABLE studio_video_assets (
    token TEXT PRIMARY KEY,
    task_id UUID NOT NULL REFERENCES ai_tasks(id) ON DELETE CASCADE,
    mime TEXT NOT NULL,
    media BYTEA NOT NULL
);
CREATE INDEX studio_video_assets_task ON studio_video_assets(task_id);
