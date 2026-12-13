-- Repair only rows with a previously recorded success for the same platform video.
UPDATE content_posts
SET status='success', error=NULL, updated_at=now()
WHERE status='processing'
  AND payload #>> '{status_raw,video,post_status}'='SUCCESS'
  AND payload #>> '{status_raw,video,id}'=tiktok_video_id;
