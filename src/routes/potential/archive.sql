WITH matching AS (
    SELECT DISTINCT ON (w.video_id)
        w.video_id,w.title,w.author,w.posted_at,w.cover,w.cover_object_id,o.market,o.provider,o.observed_at,
        b.keyword,o.views,o.shares
    FROM trend_works w
    JOIN trend_observations o USING (tenant_id,video_id)
    JOIN trend_batches b ON b.id=o.batch_id
    WHERE w.tenant_id=$1 AND ($2='' OR o.market=$2) AND ($3='' OR o.provider=$3)
      AND ($4='' OR strpos(lower(w.title),$4)>0 OR strpos(b.keyword,$4)>0 OR strpos(lower(w.author),$4)>0 OR w.video_id=$4)
      AND ($5::uuid IS NULL OR o.batch_id=$5)
      AND ($6::date IS NULL OR o.observed_at>=($6::timestamp AT TIME ZONE 'UTC'))
      AND ($7::date IS NULL OR o.observed_at<(($7+1)::timestamp AT TIME ZONE 'UTC'))
    ORDER BY w.video_id,o.observed_at DESC,o.batch_id DESC
), page AS (
    SELECT * FROM matching ORDER BY observed_at DESC,video_id LIMIT 40 OFFSET $8
)
SELECT jsonb_build_object('total',(SELECT count(*) FROM matching),
    'items',COALESCE((SELECT jsonb_agg(to_jsonb(page) ORDER BY observed_at DESC,video_id) FROM page),'[]'))
