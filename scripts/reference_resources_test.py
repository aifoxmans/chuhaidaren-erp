"""Validate resolved production isolation/resource limits on the CI runner."""
import json
import os
import subprocess

environment = {**os.environ, 'POSTGRES_PASSWORD': 'ci-only', 'JWT_SECRET': 'ci-only'}
environment.pop('REFERENCE_PROCESSING_ENABLED', None)
config = json.loads(subprocess.check_output(
    ['docker', 'compose', '-f', 'docker-compose.prod.yml', '--profile', 'reference-processing', 'config', '--format', 'json'],
    env=environment,
))['services']
api = config['api']
worker = config['reference-worker']
assert api['environment']['REFERENCE_PROCESSING_ENABLED'] == 'false'
assert worker['environment']['REFERENCE_PROCESSING_ENABLED'] == 'false'
assert worker['command'][-1] == '--reference-worker'
assert worker['profiles'] == ['reference-processing'] and not worker.get('ports')
assert worker['restart'] == 'no'
for service, memory, cpus, pids in [(api, 768 * 1024**2, 1, 128), (worker, 512 * 1024**2, .5, 32)]:
    assert int(service['mem_limit']) == memory and int(service['memswap_limit']) == memory
    assert float(service['cpus']) == cpus and service['pids_limit'] == pids
print('PASS: paused defaults, isolated worker, CPU/memory/swap/PID limits')
