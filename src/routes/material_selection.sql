WITH work AS (
    SELECT 'video' AS kind, COALESCE(t.studio_input->>'prompt', '') AS title,
           NULL::text AS cover_url, t.input_ref AS catalog_id, NULL::text AS external_id,
           NULL::text AS shop_id, NULL::text AS anchor, NULL::text AS source_url
    FROM ai_tasks t
    WHERE $3 = 'ai_task' AND t.id = $2 AND t.tenant_id = $1 AND t.work_deleted_at IS NULL
      AND t.kind = 'video' AND t.studio_input IS NOT NULL AND t.status IN ('completed', 'succeeded')
    UNION ALL
    SELECT p.kind, p.caption, NULLIF(p.cover_url, ''), p.payload->>'catalog_id', NULLIF(p.product_id_external, ''),
           NULLIF(p.payload->>'shop_id', ''), p.anchor_title, COALESCE(NULLIF(p.tiktok_video_id,''),p.payload->>'source_url')
    FROM content_posts p
    WHERE $3 = 'post' AND p.id = $2 AND p.tenant_id = $1 AND p.work_deleted_at IS NULL
      AND (COALESCE(p.payload->>'mode','') <> 'library' OR p.task_deleted_at IS NULL)
    UNION ALL
    SELECT CASE WHEN o.mime LIKE 'image/%' THEN 'photo' ELSE 'video' END, u.title,
           NULL, NULL, NULL, NULL, NULL, NULL
    FROM library_uploads u JOIN media_objects o ON o.id = u.object_id
    WHERE $3 = 'upload' AND o.id = $2 AND o.tenant_id = $1 AND o.committed AND u.work_deleted_at IS NULL
)
SELECT jsonb_build_object(
    'id', $2::uuid, 'kind', w.kind, 'display_title', w.title, 'cover_url', w.cover_url,
    'caption', CASE WHEN $3 = 'ai_task' THEN COALESCE(NULLIF(p.title, ''), w.title) ELSE w.title END,
    'source_url', w.source_url, 'anchor', w.anchor, 'product_id', COALESCE(NULLIF(p.tiktok_product_id,''), w.external_id),
    'product', CASE WHEN p.id IS NOT NULL THEN jsonb_build_object(
        'id', COALESCE(NULLIF(p.tiktok_product_id,''), w.external_id, ''), 'title', p.title,
        'main_image_url', p.main_image_url, 'images', p.images) END
)
FROM work w LEFT JOIN LATERAL (
    SELECT candidates.* FROM (
        SELECT p.id, p.tiktok_product_id, p.title, p.main_image_url, p.images,
               p.id::text = w.catalog_id AS exact, count(*) OVER () AS matches
        FROM products p WHERE p.tenant_id = $1 AND (p.id::text = w.catalog_id OR
             (p.tiktok_product_id = w.external_id AND (w.shop_id IS NULL OR p.shop_id::text = w.shop_id)))
    ) candidates WHERE exact OR matches = 1
) p ON true
