"""Check stale remix recovery against the running CI worker without AI requests."""
import time
from uuid import uuid4


def run(tenant, sql):
    recent, waiting, grace, expired, scheduled = [str(uuid4()) for _ in range(5)]
    ids = ','.join(f"'{value}'" for value in (recent, waiting, grace, expired, scheduled))
    try:
        for task, minutes in [(recent, 10), (waiting, 119), (grace, 121), (expired, 123)]:
            sql(f"INSERT INTO ai_tasks(id,tenant_id,kind,model,status,remix_stage,studio_input,updated_at) "
                f"VALUES('{task}','{tenant}','video','ci-only','running','smart','{{}}'::jsonb,now()-interval '{minutes} minutes')")
        sql(f"INSERT INTO ai_tasks(id,tenant_id,kind,model,status,remix_stage,studio_input,remix_due,updated_at) "
            f"VALUES('{scheduled}','{tenant}','video','ci-only','queued','smart','{{}}'::jsonb,now()+interval '1 day',now()-interval '3 hours')")
        for _ in range(40):
            if sql(f"SELECT status FROM ai_tasks WHERE id='{expired}'") == 'failed':
                break
            time.sleep(.25)
        else:
            raise AssertionError('Expired unconfirmed remix was not recovered')
        assert sql(f"SELECT count(*) FROM ai_tasks WHERE id IN ('{recent}','{waiting}','{grace}') AND status='running'") == '3'
        assert sql(f"SELECT status FROM ai_tasks WHERE id='{scheduled}'") == 'queued'
        assert sql(f"SELECT error FROM ai_tasks WHERE id='{expired}'") == '提交结果未确认，请先核对上游任务'
        print('PASS: remix waits two hours, allows completion grace and preserves scheduled work')
    finally:
        sql(f"DELETE FROM ai_tasks WHERE id IN ({ids})")
