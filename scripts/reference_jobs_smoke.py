"""Durable reference processing checks using real FFmpeg and isolated storage."""
import json
import time
import urllib.request
import urllib.error
import os
import subprocess
from pathlib import Path
from uuid import uuid4


def run(base, request, sql, tenant, token, other_token):
    # The API must leave jobs queued until a separate worker process starts.
    status, created = request('/api/references/jobs', 'POST', dict(cap=3, url='https://127.0.0.1/private', title='Worker isolation'), token)
    assert status == 200, (status, created)
    job = created['data']['id']
    time.sleep(3)
    assert sql(f"SELECT status FROM reference_jobs WHERE id='{job}'") == 'queued', 'API must not execute video jobs'
    binary = os.environ.get('ERP_TEST_BINARY', 'target/debug/chuhaidaren-erp')
    paused = subprocess.run([binary, '--reference-worker'], env={**os.environ, 'REFERENCE_PROCESSING_ENABLED': 'false'}, capture_output=True, timeout=10)
    assert paused.returncode != 0 and b'processing is paused' in paused.stderr, 'Paused worker must exit without claiming jobs'
    with open('/tmp/erp-reference-worker.log', 'w') as log:
        worker = subprocess.Popen([binary, '--reference-worker'], stdout=log, stderr=log)
        try:
            run_checks(base, request, sql, tenant, token, other_token)
        finally:
            worker.terminate()
            worker.wait(timeout=10)


def run_checks(base, request, sql, tenant, token, other_token):
    def api(path, data=None, method=None, auth=token):
        status, result = request('/api/references/jobs' + path, method or ('POST' if data is not None else 'GET'), data, auth)
        assert status == 200, (status, result)
        return result['data']

    def wait(job):
        for _ in range(120):
            row = api('/' + job['id'])
            if row['status'] == 'failed':
                raise AssertionError((row['stage'], row['error']))
            if row['status'] == 'succeeded':
                return row
            time.sleep(.5)
        raise AssertionError('Reference job timed out')

    blob = Path('web/scripts/fixtures/portrait-audio.mp4').read_bytes()
    upload_id = str(uuid4())
    url = base + '/api/references/jobs/upload?cap=1.5&id=' + upload_id
    def upload():
        req = urllib.request.Request(url, data=blob, headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/octet-stream'})
        with urllib.request.urlopen(req, timeout=30) as response:
            return json.load(response)['data']
    job = upload()
    assert upload()['id'] == job['id'], 'Upload acknowledgement retry must be idempotent'
    assert request('/api/references/jobs/' + job['id'], token=other_token)[0] == 404
    assert request('/api/references/jobs/' + job['id'] + '/retry', 'POST', {}, other_token)[0] == 404
    result = wait(job)['result']
    assert result['duration'] <= 1.5 and result['has_audio'] and result['size'] <= 40 * 1024 * 1024
    assert float(sql(f"SELECT duration FROM studio_boards WHERE source_id='{result['id']}'")) > 1.5, 'Storyboard must cover the full original'
    assert sql(f"SELECT upload IS NULL AND source_object IS NOT NULL FROM reference_jobs WHERE id='{job['id']}'") in ('True', 't')
    restored = api('', dict(cap=3, object_id=result['id'], title='Restore full original'))
    full = wait(restored)['result']
    assert full['duration'] > 1.5, 'Changing duration must reuse the original, not the shortened clip'
    assert request('/api/references/jobs', 'POST', dict(cap=3, object_id=result['id']), other_token)[0] == 404
    assert api('', dict(cap=3, object_id=result['id'], title='same source'))['id'] == restored['id']
    assert job['id'] in [row['id'] for row in api('')], 'Completed jobs remain available after leaving the page'
    assert job['id'] not in [row['id'] for row in api('', auth=other_token)]
    blocked = api('', dict(cap=3, url='https://127.0.0.1/private', title='blocked private source'))
    for _ in range(60):
        row = api('/' + blocked['id'])
        if row['status'] == 'failed': break
        time.sleep(.2)
    assert row['status'] == 'failed' and row['stage'] == 'download'
    assert '127.0.0.1' not in row['error']
    # A crashed attempt must fail, never automatically repeat a resource spike.
    sql(f"UPDATE reference_jobs SET status='running',lease='{uuid4()}',lease_until=now()-interval '1 second',attempts=1,result_object=NULL WHERE id='{job['id']}'")
    for _ in range(30):
        interrupted = api('/' + job['id'])
        if interrupted['status'] == 'failed': break
        time.sleep(.2)
    assert interrupted['status'] == 'failed', interrupted
    recovered = wait(api('/' + job['id'] + '/retry', {}))
    assert recovered['result']['has_audio']
    print('PASS: reference upload, real FFmpeg, full storyboard, durable recovery, reuse and tenant isolation', flush=True)
