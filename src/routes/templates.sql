WITH uses AS (
    SELECT id,tenant_id,studio_input#>>'{remix,video_id}' AS video_id,
           studio_input#>>'{remix,source_id}' AS source_id,status,created_at
    FROM ai_tasks WHERE tenant_id=$1 AND work_deleted_at IS NULL AND studio_input ? 'remix'
), results AS (
    SELECT DISTINCT ON (p.id,o.item_id) a.video_id,p.id,p.status,o.metrics,o.hours,p.caption
    FROM uses a JOIN content_posts p ON p.tenant_id=a.tenant_id
        AND coalesce(p.payload->>'ai_task_id',p.payload->>'material_id')=a.id::text
    LEFT JOIN trend_outcomes o ON o.post_id=p.id AND NOT o.metrics ? 'pending'
    WHERE p.task_deleted_at IS NULL ORDER BY p.id,o.item_id,o.hours DESC
)
SELECT jsonb_build_object(
    'video_id',f.item_key,'title',coalesce(nullif(f.payload->>'title',''),w.title,f.item_key),
    'cover',coalesce(nullif(f.payload->>'image',''),w.cover),'cover_object_id',w.cover_object_id,
    'market',f.payload#>>'{raw,market}','views',coalesce(f.payload#>>'{raw,views}',f.payload#>>'{raw,play_count}'),
    'created_at',f.created_at,'stats',f.payload->'stats',
    'count',(SELECT count(*) FROM uses a WHERE a.video_id=f.item_key AND a.status IN ('completed','succeeded')),
    'results',coalesce((SELECT jsonb_agg(to_jsonb(r)) FROM results r WHERE r.video_id=f.item_key),'[]'),
    'board',(SELECT jsonb_build_object('id',b.source_id,'script',b.script)
        FROM studio_boards b JOIN uses a ON b.source_id::text=a.source_id AND b.tenant_id=a.tenant_id
        WHERE a.video_id=f.item_key ORDER BY (b.script IS NOT NULL) DESC,a.created_at DESC LIMIT 1)
)
FROM opportunity_favorites f LEFT JOIN trend_works w ON w.video_id=f.item_key AND w.tenant_id=f.tenant_id
WHERE f.tenant_id=$1 AND f.kind='trend_videos' ORDER BY f.created_at DESC
