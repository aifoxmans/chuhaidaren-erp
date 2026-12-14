"""One explicitly authorized live video, through normal login and task APIs.

Runs using the deployment host's Python standard library. Credentials and inputs
stay in memory; persisted intent contains only IDs, duration and a payload hash.
Never resets passwords, signs tokens, replays old work or publishes a video.
"""
import copy
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import traceback
import urllib.error
import urllib.request
from pathlib import Path
from uuid import UUID


def fail(code):
    raise RuntimeError(code)


def sql(query):
    result = subprocess.run(
        ['docker', 'compose', 'exec', '-T', '-e',
         'PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=3000',
         'postgres', 'psql', '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-U', 'erp', '-d', 'erp', '-c', query],
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=10,
    )
    if result.returncode:
        fail('metadata_read_failed')
    return result.stdout.decode().strip()


def main():
    task_id = str(UUID(os.environ['ACCEPTANCE_ID']))
    mode = os.environ['ACCEPTANCE_MODE']
    if mode not in ('inspect', 'submit', 'poll'):
        fail('invalid_mode')
    root = Path(os.environ['ACCEPTANCE_ROOT']).resolve()
    os.chdir(root)
    state_dir = root / '.deploy' / 'video-acceptance'
    state_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    state_file = state_dir / (task_id + '.json')
    state = json.loads(state_file.read_text()) if state_file.exists() else None
    if mode == 'poll' and state is None:
        fail('test_intent_missing')

    # Use the configured account's ordinary login. Never mint or forge tokens.
    credentials = subprocess.run(
        ['docker', 'compose', 'exec', '-T', 'api', 'sh', '-c',
         'printf "%s\\000%s" "$PLATFORM_ADMIN_EMAIL" "$PLATFORM_ADMIN_PASSWORD"'],
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=10,
    )
    if credentials.returncode or credentials.stdout.count(b'\0') != 1:
        fail('configured_login_unavailable')
    email, password = credentials.stdout.decode().split('\0')
    if not email or not password:
        fail('configured_login_unavailable')
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    headers = {'Content-Type': 'application/json'}

    def api(path, body=None, timeout=30):
        req = urllib.request.Request('http://127.0.0.1:8999'+path, headers=headers,
                                     data=json.dumps(body).encode() if body is not None else None)
        try:
            with client.open(req, timeout=timeout) as response:
                result = json.load(response)
        except urllib.error.HTTPError as error:
            fail('api_http_'+str(error.code))
        except Exception:
            fail('api_acknowledgement_unavailable')
        if result.get('code') != 0:
            fail('api_request_rejected')
        return result['data']

    login = api('/api/auth/login', {'email': email, 'password': password})
    print('Normal application login succeeded', flush=True)
    del email, password, credentials
    headers['Authorization'] = 'Bearer '+login['token']

    if state:
        source_id = str(UUID(state['source_id']))
        query = f"SELECT row_to_json(t) FROM (SELECT id,tenant_id,model,studio_input FROM ai_tasks WHERE id='{source_id}' AND studio_input IS NOT NULL) t"
    else:
        condition = f"studio_input IS NOT NULL AND remix_stage='original' AND work_deleted_at IS NULL AND id<>'{task_id}' AND created_at>now()-interval '24 hours'"
        if sql(f'SELECT count(DISTINCT tenant_id) FROM ai_tasks WHERE {condition}') != '1':
            fail('source_tenant_is_ambiguous')
        query = f'SELECT row_to_json(t) FROM (SELECT id,tenant_id,model,studio_input FROM ai_tasks WHERE {condition} ORDER BY created_at DESC LIMIT 1) t'
    raw = sql(query)
    if not raw:
        fail('source_task_missing')
    source = json.loads(raw)
    tenant = str(UUID(source['tenant_id']))
    if login['user']['tenant_id'] != tenant and not login['user']['is_platform_admin']:
        fail('login_cannot_access_source_tenant')
    headers['x-view-tenant'] = tenant
    payload = copy.deepcopy(source['studio_input'])
    if payload.get('remix', {}).get('smart') is not False:
        fail('source_is_not_original_replication')
    # Missing optional bindings are part of the source input too. Preserve them
    # rather than inventing a product/person for the user's existing content.

    if state is None:
        catalog = api('/api/ai/video-models?cached_only=true')
        if catalog['source'] != 'gateway':
            fail('verified_model_catalog_missing')
        model = payload.get('model') or source['model']
        base = re.sub(r'(?i)[-_](\d{3,4}p|[1248]k)$', '', model)
        variants = [v for p in catalog['models'] if p['id']==base for v in p['variants']
                    if v['resolution']==payload['resolution'] and (model==base or model==v['model'])]
        if len(variants) != 1 or not variants[0]['durations']:
            fail('matching_model_variant_missing')
        state = dict(task_id=task_id, source_id=source['id'], tenant_id=tenant,
                     duration=min(variants[0]['durations']), phase='prepared')
    payload['request_id'] = task_id
    payload['duration'] = state['duration']
    digest = hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()
    if state.get('payload_hash', digest) != digest:
        fail('test_input_changed')
    state['payload_hash'] = digest

    def save():
        temporary = state_file.with_suffix('.tmp')
        with os.fdopen(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'w') as output:
            json.dump(state, output)
        os.replace(temporary, state_file)

    save()
    print(json.dumps(dict(test_id=task_id, model=source['model'], duration=state['duration'],
                         same_source=True, same_product=True, same_person=True,
                         product_bound=bool(payload.get('product_id')),
                         person_bound=bool(payload.get('person_id')))), flush=True)

    def status():
        raw = sql(f"SELECT json_build_object('status',status,'has_upstream_id',gateway_task_id IS NOT NULL,'remix_stage',remix_stage,'result_available',result_url IS NOT NULL,'has_error',error IS NOT NULL,'elapsed_seconds',round(extract(epoch FROM updated_at-created_at)),'upstream_http_code',substring(error from 'HTTP ([0-9]{{3}})'),'unconfirmed',coalesce(position(chr(26410)||chr(30830)||chr(35748) in error)>0,false)) FROM ai_tasks WHERE id='{task_id}' AND tenant_id='{tenant}'")
        return json.loads(raw) if raw else None

    current = status()
    if mode == 'submit' and current is None:
        if state['phase'] != 'prepared':
            fail('submission_already_attempted_poll_only')
        # Persist before the HTTP request; a lost response cannot spend twice.
        state['phase'] = 'submission_attempted'
        save()
        started = time.monotonic()
        result = api('/api/ai/videos', payload)
        if result.get('id') != task_id:
            fail('unexpected_task_id')
        print(json.dumps(dict(accepted=True, acknowledgement_seconds=round(time.monotonic()-started, 3))), flush=True)
        state['phase'] = 'accepted'
        save()
        current = status()
    if mode != 'inspect':
        print(json.dumps(dict(task=current)), flush=True)
    if current and current['status'] in ('completed', 'succeeded'):
        req = urllib.request.Request('http://127.0.0.1:8999/api/ai/videos/'+task_id+'/media', headers=headers)
        with client.open(req, timeout=60) as response:
            content_type = response.headers.get('Content-Type', '')
            prefix = response.read(32)
        valid = prefix[4:8] == b'ftyp' or prefix.startswith(b'\x1aE\xdf\xa3')
        print(json.dumps(dict(result_http_ok=True, content_type=content_type, video_header_valid=valid)), flush=True)
        if not valid:
            fail('generated_video_header_invalid')


if __name__ == '__main__':
    try:
        main()
    except RuntimeError as error:
        print('Acceptance stopped: '+str(error), flush=True)
        sys.exit(1)
    except Exception as error:
        # Class and source line are safe; exception text may contain private data.
        line = traceback.extract_tb(error.__traceback__)[-1].lineno
        print(f'Acceptance stopped: {type(error).__name__} at helper line {line}', flush=True)
        sys.exit(1)
