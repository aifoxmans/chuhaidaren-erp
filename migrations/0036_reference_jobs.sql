CREATE TABLE reference_jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants ON DELETE CASCADE,
    cache_key text NOT NULL,
    input jsonb NOT NULL,
    upload bytea,
    source_object uuid REFERENCES media_objects,
    result_object uuid REFERENCES studio_reference_videos(object_id),
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','succeeded','failed')),
    stage text NOT NULL DEFAULT 'queued',
    progress integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
    downloaded bigint NOT NULL DEFAULT 0,
    total_bytes bigint,
    error text,
    lease uuid,
    lease_until timestamptz,
    attempts integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(tenant_id, cache_key)
);
CREATE INDEX reference_jobs_pending ON reference_jobs(created_at) WHERE status IN ('queued','running');
CREATE INDEX reference_jobs_tenant ON reference_jobs(tenant_id, updated_at DESC);
