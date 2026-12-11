CREATE TABLE product_copy_jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    source_id uuid NOT NULL,
    request_id uuid NOT NULL,
    snapshot jsonb NOT NULL,
    images jsonb NOT NULL DEFAULT '[]',
    copy jsonb,
    status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','failed','completed')),
    reason text NOT NULL DEFAULT '',
    lease uuid,
    next_at timestamptz NOT NULL DEFAULT now(),
    draft_id uuid REFERENCES products(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(tenant_id,request_id)
);
CREATE UNIQUE INDEX product_copy_active ON product_copy_jobs(tenant_id,source_id) WHERE status IN ('queued','running');
CREATE INDEX product_copy_queue ON product_copy_jobs(next_at) WHERE status IN ('queued','running');

CREATE TABLE product_copy_images (
    public_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    object_id uuid NOT NULL REFERENCES media_objects(id),
    UNIQUE(tenant_id,object_id)
);
