"""Download an immutable Actions artifact using the deployment host's routes.

Runs with the host's existing Python standard library. No packages are installed.
Credentials and signed URLs must never appear in output.
"""
import hashlib
import json
import os
import re
import subprocess
import tarfile
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

directory = Path(os.environ['IMAGE_STAGE'])
sha = os.environ['IMAGE_SHA']
artifact = os.environ['IMAGE_ARTIFACT']
digest = os.environ['IMAGE_DIGEST'].split(':')[-1]
token = os.environ.pop('IMAGE_TOKEN')
assert re.fullmatch(r'[0-9a-f]{40}', sha)
assert artifact.isdigit() and re.fullmatch(r'[0-9a-f]{64}', digest)
api = 'https://api.github.com/repos/aifoxmans/chuhaidaren-erp/actions/artifacts/' + artifact + '/zip'
directory.mkdir(parents=True, exist_ok=True)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def client(proxy, redirects=True):
    handlers = [urllib.request.ProxyHandler({'http': proxy, 'https': proxy} if proxy else {})]
    if not redirects:
        handlers.append(NoRedirect())
    return urllib.request.build_opener(*handlers)


def signed_url(proxy):
    req = urllib.request.Request(api, headers={'Authorization': 'Bearer ' + token})
    try:
        client(proxy, False).open(req, timeout=15).close()
    except urllib.error.HTTPError as error:
        if error.code == 302:
            url = error.headers['Location']
            if url.startswith('https://'):
                return url
    raise RuntimeError('Artifact authorization unavailable')


routes = [('direct', None), ('proxy', os.environ.get('HTTPS_PROXY') or os.environ.get('https_proxy') or 'http://127.0.0.1:10809')]
measured = []
for name, proxy in routes:
    try:
        url = signed_url(proxy)
        start = time.monotonic()
        req = urllib.request.Request(url, headers={'Range': 'bytes=0-1048575'})
        with client(proxy).open(req, timeout=15) as response:
            size = len(response.read(1048576))
        if not size:
            raise RuntimeError('Empty probe')
        rate = size / max(.001, time.monotonic() - start)
        measured.append((rate, name, proxy))
        print(f'{name} probe {rate / 1048576:.2f} MiB/s', flush=True)
    except Exception:
        measured.append((0, name, proxy))
        print(f'{name} probe unavailable', flush=True)

archive = directory / ('artifact-' + sha + '-' + artifact + '.zip')
complete = False
ordered = sorted(measured, key=lambda row: row[0], reverse=True)
for _, name, proxy in ordered + ordered[:1]:
    try:
        url = signed_url(proxy)
        offset = archive.stat().st_size if archive.exists() else 0
        print(f'{name} starting at {offset / 1048576:.1f} MiB', flush=True)
        req = urllib.request.Request(url, headers={'Range': f'bytes={offset}-'} if offset else {})
        start = time.monotonic()
        with client(proxy).open(req, timeout=20) as response:
            if offset and (response.status != 206 or not response.headers.get('Content-Range', '').startswith(f'bytes {offset}-')):
                offset = 0
            received = 0
            reported = 0
            with archive.open('ab' if offset else 'wb') as target:
                while True:
                    chunk = response.read1(64 * 1024)
                    if not chunk:
                        break
                    target.write(chunk)
                    received += len(chunk)
                    if received - reported >= 10 * 1024 * 1024:
                        print(f'{name} downloaded {(offset + received) / 1048576:.1f} MiB', flush=True)
                        reported = received
                    elapsed = time.monotonic() - start
                    if offset + received > 2 * 1024**3 or elapsed > 180 or (elapsed > 30 and received / elapsed < 64 * 1024):
                        raise RuntimeError('Transfer limit reached')
        actual = hashlib.sha256()
        with archive.open('rb') as source:
            for chunk in iter(lambda: source.read(1024 * 1024), b''):
                actual.update(chunk)
        if actual.hexdigest() != digest:
            archive.unlink()
            raise RuntimeError('Artifact checksum mismatch')
        print(f'{name} transfer and artifact checksum verified', flush=True)
        complete = True
        break
    except Exception as error:
        print(f'{name} transfer incomplete ({type(error).__name__}); trying the next route', flush=True)
if not complete:
    raise SystemExit('Both artifact download routes failed')

names = [f'image-{sha}.tar.gz', f'image-{sha}.sha256', f'image-{sha}.id']
with zipfile.ZipFile(archive) as zipped:
    for name in names:
        with zipped.open(name) as source, (directory / name).open('wb') as target:
            while True:
                chunk = source.read(1024 * 1024)
                if not chunk:
                    break
                target.write(chunk)
subprocess.run(['sha256sum', '-c', names[1]], cwd=directory, check=True)
subprocess.run(['docker', 'load', '-i', str(directory / names[0])], check=True)
image = 'ghcr.io/aifoxmans/chuhaidaren-erp:' + sha
identity = subprocess.check_output(['docker', 'image', 'inspect', '--format', '{{.Id}}', image], universal_newlines=True).strip()
if identity != (directory / names[2]).read_text().strip():
    # Containerd reports the manifest/index ID; classic Docker reports the
    # config ID. Derive the latter from the already authenticated archive.
    with tarfile.open(directory / names[0], 'r:gz') as saved:
        manifests = json.load(saved.extractfile('manifest.json'))
        matching = [entry for entry in manifests if image in (entry.get('RepoTags') or [])]
        assert len(matching) == 1, 'Expected exactly one tagged image in archive'
        config = saved.extractfile(matching[0]['Config']).read()
    assert identity == 'sha256:' + hashlib.sha256(config).hexdigest(), 'Loaded image identity mismatch'
for name in names:
    (directory / name).unlink()
archive.unlink()
print('Prebuilt image verified and loaded', flush=True)
