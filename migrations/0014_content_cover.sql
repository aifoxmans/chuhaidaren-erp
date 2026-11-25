-- Cover image for published shoppable videos, harvested from the video
-- status response when the platform returns one (cover fields were
-- previously discarded by the status sync).
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS cover_url TEXT;
