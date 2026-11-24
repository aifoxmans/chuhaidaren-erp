-- 内容任务附加数据：图文任务的图片 URL 列表、链接发布的来源 URL 等
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS payload JSONB;
