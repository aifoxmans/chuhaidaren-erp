CREATE TABLE trend_providers (
    provider text PRIMARY KEY CHECK (provider IN ('shortvid','tikhub')),
    key_enc text NOT NULL
);
CREATE TABLE trend_budgets (
    tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
    providers text[] NOT NULL DEFAULT '{}',
    daily_calls integer NOT NULL CHECK (daily_calls>=0),
    monthly_micros bigint NOT NULL CHECK (monthly_micros>=0)
);
CREATE TABLE trend_batches (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    market text NOT NULL, keyword text NOT NULL, trigger_name text NOT NULL,
    status text NOT NULL DEFAULT 'running', note text NOT NULL DEFAULT '',
    received integer NOT NULL DEFAULT 0, inserted integer NOT NULL DEFAULT 0,
    cache_hits integer NOT NULL DEFAULT 0, started_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz
);
CREATE INDEX trend_batch_queries ON trend_batches(tenant_id,market,keyword,started_at DESC);
CREATE TABLE trend_calls (
    id bigserial PRIMARY KEY, batch_id uuid NOT NULL REFERENCES trend_batches(id) ON DELETE CASCADE,
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    provider text NOT NULL, endpoint text NOT NULL, cost_micros bigint NOT NULL,
    status text NOT NULL DEFAULT 'reserved', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX trend_call_limits ON trend_calls(tenant_id,created_at);
CREATE TABLE trend_works (
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE, video_id text NOT NULL,
    title text NOT NULL, author text NOT NULL, region text, duration integer, posted_at timestamptz,
    cover text, commerce text NOT NULL, first_seen timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id,video_id)
);
CREATE TABLE trend_observations (
    tenant_id uuid NOT NULL, video_id text NOT NULL, batch_id uuid NOT NULL REFERENCES trend_batches(id) ON DELETE CASCADE,
    market text NOT NULL, provider text NOT NULL, observed_at timestamptz NOT NULL DEFAULT now(),
    views bigint, likes bigint, shares bigint, collects bigint, comments bigint, author_multiple double precision,
    PRIMARY KEY(batch_id,video_id), FOREIGN KEY(tenant_id,video_id) REFERENCES trend_works ON DELETE CASCADE
);
CREATE INDEX trend_obs_work ON trend_observations(tenant_id,market,video_id,observed_at DESC);
CREATE TABLE trend_author_baselines (
    tenant_id uuid NOT NULL REFERENCES tenants ON DELETE CASCADE, author text NOT NULL,
    posts jsonb NOT NULL, checked_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,author)
);
CREATE TABLE trend_saved (
    tenant_id uuid NOT NULL REFERENCES tenants ON DELETE CASCADE, user_id uuid NOT NULL,
    filter jsonb NOT NULL, recent_at timestamptz NOT NULL DEFAULT now(), saved boolean NOT NULL DEFAULT false,
    subscribed boolean NOT NULL DEFAULT false, due_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(tenant_id,user_id,filter)
);
CREATE TABLE trend_briefs (
    tenant_id uuid NOT NULL REFERENCES tenants ON DELETE CASCADE, account text NOT NULL,
    brief text NOT NULL, PRIMARY KEY(tenant_id,account)
);
CREATE TABLE trend_decisions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, video_id text NOT NULL,
    user_id uuid NOT NULL, action text NOT NULL, reason text NOT NULL, evidence jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), FOREIGN KEY(tenant_id,video_id) REFERENCES trend_works ON DELETE CASCADE
);
CREATE INDEX trend_decision_lookup ON trend_decisions(tenant_id,video_id,created_at DESC);
CREATE TABLE trend_probes (
    batch_id uuid NOT NULL REFERENCES trend_batches ON DELETE CASCADE, video_id text NOT NULL,
    evidence jsonb NOT NULL, arms text[] NOT NULL, hours integer NOT NULL,
    due_at timestamptz NOT NULL, state text NOT NULL DEFAULT 'waiting', attempts integer NOT NULL DEFAULT 0,
    observed_at timestamptz, final_views bigint, PRIMARY KEY(batch_id,video_id,hours)
);
CREATE INDEX trend_probes_due ON trend_probes(due_at) WHERE state='waiting';
CREATE TABLE trend_outcomes (
    post_id uuid NOT NULL REFERENCES content_posts ON DELETE CASCADE, item_id text NOT NULL, hours integer NOT NULL,
    metrics jsonb NOT NULL, observed_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(post_id,item_id,hours)
);
CREATE TABLE trend_reviews (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants ON DELETE CASCADE,
    user_id uuid NOT NULL, review jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE content_posts ADD COLUMN trend_public_at timestamptz;
CREATE FUNCTION mark_trend_publication() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status IN ('success','published','PUBLISHED') AND NEW.trend_public_at IS NULL AND
       EXISTS(SELECT 1 FROM trend_decisions d WHERE d.tenant_id=NEW.tenant_id AND d.action='adopt') AND
       NOT EXISTS(SELECT 1 FROM business_posts b WHERE b.studio_post_id=NEW.id AND b.status='SEND_TO_USER_INBOX') THEN
        NEW.trend_public_at=now();
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER mark_trend_publication BEFORE INSERT OR UPDATE OF status ON content_posts
FOR EACH ROW EXECUTE FUNCTION mark_trend_publication();
CREATE INDEX trend_published ON content_posts(trend_public_at) WHERE trend_public_at IS NOT NULL;
