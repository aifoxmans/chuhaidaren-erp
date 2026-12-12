WITH latest AS (
 SELECT DISTINCT ON (o.video_id) o.*
 FROM trend_observations o WHERE o.tenant_id=$1 AND o.market=$2 AND ($12='' OR o.provider=$12)
 ORDER BY o.video_id,o.observed_at DESC,o.batch_id DESC
), metrics AS (
 SELECT l.*,w.title,w.sound,w.author,w.region,w.duration,w.posted_at,w.cover,w.cover_object_id,w.commerce,
   CASE WHEN w.posted_at>now()-interval '24 hours' THEN 1 WHEN w.posted_at>now()-interval '72 hours' THEN 3 ELSE 7 END AS age,
   CASE WHEN l.views>=500 AND l.views>=old.views THEN (l.views-old.views)*3600.0/NULLIF(extract(epoch FROM l.observed_at-old.observed_at),0) END AS velocity,
   old.observed_at AS previous_at,old.views AS previous_views,
   l.shares::float8/NULLIF(l.views,0) AS share_rate,l.collects::float8/NULLIF(l.views,0) AS save_rate,
   l.comments::float8/NULLIF(l.views,0) AS comment_rate
 FROM latest l JOIN trend_works w USING(tenant_id,video_id)
 LEFT JOIN LATERAL (
    SELECT views,observed_at FROM trend_observations p WHERE p.tenant_id=l.tenant_id AND p.video_id=l.video_id
      AND p.market=l.market AND p.provider=l.provider AND p.observed_at<=l.observed_at-interval '30 minutes'
      AND p.views IS NOT NULL ORDER BY abs(extract(epoch FROM l.observed_at-p.observed_at)-21600) LIMIT 1
 ) old ON true
 WHERE w.posted_at IS NULL OR w.posted_at>=now()-interval '30 days' OR w.video_id=$9
), cohorts AS (
 SELECT m.*,count(*) OVER(PARTITION BY age) AS age_n FROM metrics m
), signals AS (
 SELECT c.video_id,k.metric,k.val,k.weight,g.age_group
 FROM cohorts c CROSS JOIN LATERAL (VALUES ('growth',velocity::float8,35),('author',author_multiple,25),
 ('shares',share_rate,25),('saves',save_rate,10),('comments',comment_rate,5)) k(metric,val,weight)
 CROSS JOIN LATERAL (VALUES(0),(c.age)) g(age_group) WHERE k.val IS NOT NULL
), ranks AS (
 SELECT *,cume_dist() OVER(PARTITION BY age_group,metric ORDER BY val) AS pct FROM signals
), scores AS (
 SELECT r.video_id,round((100*sum(r.pct*r.weight)/sum(r.weight))::numeric,1) AS score,sum(r.weight) AS coverage
 FROM ranks r JOIN cohorts c USING(video_id) WHERE r.age_group=CASE WHEN c.age_n>=30 THEN c.age ELSE 0 END GROUP BY r.video_id
), cards AS (
 SELECT c.video_id,c.title,c.sound,c.author,c.region,c.market,c.duration,c.posted_at,c.cover,c.cover_object_id,c.commerce,c.provider,
 c.observed_at,c.previous_at,c.previous_views,c.views,c.shares,c.collects,c.comments,c.likes,c.velocity,c.share_rate,c.save_rate,c.comment_rate,
 c.author_multiple,c.age_n,s.score,COALESCE(s.coverage,0) AS coverage,1 AS version,
 (SELECT d.action FROM trend_decisions d WHERE d.tenant_id=$1 AND d.video_id=c.video_id ORDER BY d.created_at DESC LIMIT 1) AS decision,
 EXISTS(SELECT 1 FROM opportunity_favorites f WHERE f.tenant_id=$1 AND f.kind='trend_videos' AND f.item_key=c.video_id) AS templated, matches.terms AS matched_terms
 FROM cohorts c LEFT JOIN scores s USING(video_id)
 CROSS JOIN LATERAL (SELECT ARRAY(SELECT word FROM unnest($14::text[]) term(word)
   WHERE NOT EXISTS (SELECT FROM regexp_split_to_table(word,'[[:space:]]+') tok
     WHERE strpos(lower(concat_ws(' ',c.title,c.sound)),tok)=0)
   OR EXISTS(SELECT FROM trend_observations o JOIN trend_batches b ON b.id=o.batch_id
     WHERE o.tenant_id=$1 AND o.market=$2 AND o.video_id=c.video_id AND lower(b.keyword)=word)) AS terms) matches
 WHERE ($9<>'' AND c.video_id=$9 OR $9='' AND
  (c.posted_at>=now()-make_interval(days=>$4) OR c.posted_at IS NULL) AND
  (cardinality($14::text[])=0 OR cardinality(matches.terms)>0) AND
  ($3='' OR strpos(lower(c.title),$3)>0 OR EXISTS(SELECT 1 FROM trend_observations o JOIN trend_batches b ON b.id=o.batch_id
     WHERE o.tenant_id=$1 AND o.market=$2 AND o.video_id=c.video_id AND b.keyword=$3)) AND
  ($5::bigint=0 OR c.views >= $5) AND ($6=0 OR c.duration >= $6) AND ($7=0 OR c.duration <= $7) AND
  ($8='all' OR ($8='default' AND c.commerce<>'ad') OR c.commerce=$8))
)
SELECT to_jsonb(cards) FROM cards
WHERE ($13='' OR strpos(lower(author),$13)>0) AND ($11::uuid IS NULL OR EXISTS(SELECT 1 FROM trend_observations o WHERE o.batch_id=$11 AND o.tenant_id=$1 AND o.video_id=cards.video_id))
ORDER BY CASE $10 WHEN 'views' THEN views::float8 WHEN 'growth' THEN velocity::float8 WHEN 'shares' THEN share_rate
 WHEN 'new' THEN extract(epoch FROM posted_at)::float8 ELSE score::float8 END DESC NULLS LAST,video_id
LIMIT 200
