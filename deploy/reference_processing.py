"""Toggle the isolated worker using the host's existing image and Python only."""
import json
import os
import re
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path


def updated_environment(original, enabled):
    text = original.decode('utf-8')
    matches = re.findall(r'(?m)^(?:export\s+)?COMPOSE_PROFILES=(.*)$', text)
    profiles = matches[-1].split('#')[0].strip().strip('\"\'').split(',') if matches else []
    profiles = [item.strip() for item in profiles if item.strip() and item.strip() != 'reference-processing']
    if any(not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.-]*', item) for item in profiles):
        raise RuntimeError('Unsupported existing Compose profile syntax')
    if enabled:
        profiles.append('reference-processing')
    for key, value in [('REFERENCE_PROCESSING_ENABLED', str(enabled).lower()), ('COMPOSE_PROFILES', ','.join(profiles))]:
        pattern = r'(?m)^(?:export\s+)?' + key + r'=.*$'
        text = re.sub(pattern, key + '=' + value, text) if re.search(pattern, text) else text.rstrip('\r\n') + '\n' + key + '=' + value + '\n'
    return text.encode('utf-8')


def write_atomic(path, data):
    mode = path.stat().st_mode & 0o777
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as output:
        output.write(data)
        output.flush()
        os.fsync(output.fileno())
        temp = Path(output.name)
    temp.chmod(mode)
    temp.replace(path)


def main():
    directory = Path(os.environ['REFERENCE_DEPLOY_PATH']).resolve(strict=True)
    action = os.environ['REFERENCE_ACTION']
    assert action in ('enable', 'disable')
    enabled = action == 'enable'
    expected = os.environ['REFERENCE_EXPECTED_IMAGE']
    image = subprocess.check_output(['docker', 'inspect', '--format', '{{.Config.Image}}', 'chuhaidaren-erp'], universal_newlines=True).strip()
    assert image == expected, 'Deployed version changed during validation'
    registry, namespace, named = image.split('/', 2)
    name, tag = named.rsplit(':', 1)
    assert name == 'chuhaidaren-erp' and re.fullmatch(r'(?:chuhaidaren-erp-)?[0-9a-f]{40}', tag), 'Expected an immutable application image'
    env = {**os.environ, 'IMAGE_REGISTRY': registry, 'IMAGE_NAMESPACE': namespace, 'IMAGE_NAME': name, 'IMAGE_TAG': tag}
    # Compose must read the persisted application switches, without shell overrides.
    env.pop('REFERENCE_PROCESSING_ENABLED', None)
    env.pop('COMPOSE_PROFILES', None)
    compose = ['docker', 'compose', '--profile', 'reference-processing']

    def run(args):
        subprocess.run(args, cwd=directory, env=env, check=True, timeout=90)

    def output(args):
        return subprocess.check_output(args, cwd=directory, env=env, universal_newlines=True, timeout=20).strip()

    def healthy():
        for _ in range(30):
            try:
                with urllib.request.urlopen('http://127.0.0.1:8999/health', timeout=2) as response:
                    if response.status == 200:
                        return
            except Exception:
                pass
            time.sleep(1)
        raise RuntimeError('API health check failed')

    config_file = directory / '.env'
    original = config_file.read_bytes()
    # Keep a private, complete rollback copy without printing configuration.
    with tempfile.NamedTemporaryFile(prefix='.env.reference-backup-', dir=directory, delete=False) as backup:
        backup.write(original)
    try:
        write_atomic(config_file, updated_environment(original, enabled))
        run(compose + ['config', '--quiet'])
        run(compose + ['stop', '-t', '3', 'reference-worker'])
        services = ['api', 'reference-worker'] if enabled else ['api']
        run(compose + ['up', '--no-start', '--no-deps', '--no-build', '--pull', 'never'] + services)
        worker = output(compose + ['ps', '-aq', 'reference-worker']) if enabled else ''
        for container, memory, cpus, pids in [('chuhaidaren-erp', 768 * 1024**2, 1000000000, 128)] + ([(worker, 512 * 1024**2, 500000000, 32)] if enabled else []):
            assert container and '\n' not in container, 'Expected one isolated worker'
            host = json.loads(output(['docker', 'inspect', '--format', '{{json .HostConfig}}', container]))
            assert (host['Memory'], host['MemorySwap'], host['NanoCpus'], host['PidsLimit']) == (memory, memory, cpus, pids), 'Resource limits differ from verified configuration'
        run(['docker', 'start', 'chuhaidaren-erp'])
        healthy()
        if enabled:
            run(['docker', 'start', worker])
            time.sleep(5)
            assert output(['docker', 'inspect', '--format', '{{.State.Running}}', worker]) == 'true', 'Reference worker exited'
        healthy()
        print('Reference processing ' + ('enabled; isolated worker healthy with verified limits' if enabled else 'disabled; API healthy'), flush=True)
    except Exception:
        write_atomic(config_file, original)
        run(compose + ['stop', '-t', '3', 'reference-worker'])
        run(compose + ['up', '-d', '--no-deps', '--no-build', '--pull', 'never', 'api'])
        healthy()
        raise


if __name__ == '__main__':
    main()
