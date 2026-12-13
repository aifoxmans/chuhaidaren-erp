import hashlib
import io
import json
import os
from pathlib import Path
import runpy
import tarfile
import tempfile
import unittest
import urllib.error
import zipfile
from unittest.mock import patch


class ImageDownloadTests(unittest.TestCase):
    def exercise(self, corrupt=False, classic=False, wrong_identity=False):
        sha = 'a' * 40
        loaded = []
        ranges = []
        archive = io.BytesIO()
        config = b'{"rootfs":{"diff_ids":["sha256:fixture-layer"]}}'
        image = io.BytesIO()
        manifest = json.dumps([{'RepoTags': ['ghcr.io/aifoxmans/chuhaidaren-erp:' + sha], 'Config': 'config.json'}]).encode()
        with tarfile.open(fileobj=image, mode='w:gz') as saved:
            for name, content in [('manifest.json', manifest), ('config.json', config)]:
                info = tarfile.TarInfo(name)
                info.size = len(content)
                saved.addfile(info, io.BytesIO(content))
        with zipfile.ZipFile(archive, 'w') as zipped:
            zipped.writestr(f'image-{sha}.id', 'sha256:verified')
            zipped.writestr(f'image-{sha}.tar.gz', image.getvalue())
            zipped.writestr(f'image-{sha}.sha256', 'fixture')
        body = archive.getvalue()

        class Opener:
            def __init__(self, proxy): self.proxy = proxy
            def open(self, request, timeout):
                if not self.proxy:
                    raise OSError('direct route unavailable')
                if request.full_url.startswith('https://api.github.com/'):
                    assert request.get_header('Authorization') == 'Bearer test-only'
                    raise urllib.error.HTTPError(request.full_url, 302, '', {'Location': 'https://artifact.example/file'}, None)
                assert request.get_header('Authorization') is None
                value = request.get_header('Range') or 'bytes=0-'
                start = int(value.split('=')[1].split('-')[0])
                ranges.append(start)
                result = io.BytesIO(body[start:])
                result.status = 206
                result.headers = {'Content-Range': f'bytes {start}-{len(body)-1}/{len(body)}'}
                return result

        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / f'artifact-{sha}-123.zip'
            target.write_bytes(body[:20])
            environment = dict(IMAGE_STAGE=tmp, IMAGE_SHA=sha, IMAGE_ARTIFACT='123',
                               IMAGE_DIGEST='0' * 64 if corrupt else hashlib.sha256(body).hexdigest(), IMAGE_TOKEN='test-only')
            with patch.dict(os.environ, environment), \
                 patch('urllib.request.build_opener', side_effect=lambda *args: Opener(args[0].proxies)), \
                 patch('subprocess.run', side_effect=lambda *args, **kwargs: loaded.append(args[0])), \
                 patch('subprocess.check_output', return_value=('sha256:wrong' if wrong_identity else
                       'sha256:' + hashlib.sha256(config).hexdigest() if classic else 'sha256:verified') + '\n'):
                if corrupt:
                    with self.assertRaises(SystemExit):
                        runpy.run_path('deploy/download_image.py')
                    self.assertFalse(loaded)
                elif wrong_identity:
                    with self.assertRaisesRegex(AssertionError, 'identity mismatch'):
                        runpy.run_path('deploy/download_image.py')
                    self.assertTrue(target.exists())
                else:
                    runpy.run_path('deploy/download_image.py')
                    self.assertIn(20, ranges)
                    self.assertTrue(any(cmd[:2] == ['docker', 'load'] for cmd in loaded))
                    self.assertFalse(target.exists())

    def test_proxy_resume_and_credential_isolation(self): self.exercise()
    def test_invalid_artifact_never_loads(self): self.exercise(True)
    def test_classic_docker_config_identity(self): self.exercise(classic=True)
    def test_unrelated_loaded_identity_is_rejected(self): self.exercise(wrong_identity=True)
