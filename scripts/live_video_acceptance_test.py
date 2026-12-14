"""No-network checks for the single live acceptance's spending boundary."""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('acceptance', Path(__file__).resolve().parents[1] / 'deploy/live_video_acceptance.py')
acceptance = importlib.util.module_from_spec(spec)
spec.loader.exec_module(acceptance)
TEST_ID = '11111111-1111-4111-8111-111111111111'
SOURCE_ID = '22222222-2222-4222-8222-222222222222'
TENANT_ID = '33333333-3333-4333-8333-333333333333'


class AcceptanceTest(unittest.TestCase):
    def setUp(self):
        self.previous = os.getcwd()
        self.temp = tempfile.TemporaryDirectory()
        self.current = None
        self.posts = 0
        self.lose_ack = False
        self.source = dict(id=SOURCE_ID, tenant_id=TENANT_ID, model='fixture', studio_input=dict(
            request_id=SOURCE_ID, model='fixture', resolution='720p', duration=15,
            product_id=SOURCE_ID, person_id=SOURCE_ID, remix={'smart': False},
            prompt='private-prompt', assets=[{'url': 'https://private.invalid/?secret=value'}]))
        self.stack = contextlib.ExitStack()
        self.stack.enter_context(patch.dict(os.environ, ACCEPTANCE_ROOT=self.temp.name, ACCEPTANCE_ID=TEST_ID))
        self.stack.enter_context(patch.object(acceptance, 'sql', side_effect=self.sql))
        self.stack.enter_context(patch.object(acceptance.subprocess, 'run', return_value=SimpleNamespace(returncode=0, stdout=b'private-email\0private-password')))
        self.stack.enter_context(patch.object(acceptance.urllib.request, 'build_opener', return_value=self))

    def tearDown(self):
        self.stack.close()
        os.chdir(self.previous)
        self.temp.cleanup()

    def sql(self, query):
        if 'count(DISTINCT' in query:
            return '1'
        if 'row_to_json' in query:
            return json.dumps(self.source)
        return json.dumps(self.current) if self.current else ''

    def open(self, request, timeout):
        if request.full_url.endswith('/auth/login'):
            result = dict(token='private-token', user=dict(tenant_id=TENANT_ID, is_platform_admin=True))
        elif 'video-models?' in request.full_url:
            result = dict(source='gateway', models=[dict(id='fixture', variants=[dict(model='fixture', resolution='720p', durations=[5,15])])])
        else:
            assert request.full_url.endswith('/ai/videos')
            self.posts += 1
            body = json.loads(request.data)
            assert body['request_id'] == TEST_ID and body['duration'] == 5
            assert body['product_id'] == self.source['studio_input']['product_id']
            assert body['person_id'] == self.source['studio_input']['person_id']
            assert body['assets'] == self.source['studio_input']['assets']
            if self.lose_ack:
                raise TimeoutError()
            self.current = dict(status='queued', has_upstream_id=False)
            result = dict(id=TEST_ID)
        return io.BytesIO(json.dumps(dict(code=0, data=result)).encode())

    def run_mode(self, mode):
        with patch.dict(os.environ, ACCEPTANCE_MODE=mode), contextlib.redirect_stdout(io.StringIO()) as output:
            acceptance.main()
        for secret in ['private-email', 'private-password', 'private-token', 'private-prompt', 'secret=value']:
            self.assertNotIn(secret, output.getvalue())

    def test_inspection_never_spends_and_repeated_submit_reuses_one_task(self):
        self.run_mode('inspect')
        self.assertEqual(self.posts, 0)
        self.run_mode('submit')
        self.run_mode('submit')
        self.run_mode('poll')
        self.assertEqual(self.posts, 1)

    def test_lost_acknowledgement_never_posts_again(self):
        self.lose_ack = True
        with self.assertRaisesRegex(RuntimeError, 'acknowledgement_unavailable'):
            self.run_mode('submit')
        with self.assertRaisesRegex(RuntimeError, 'already_attempted_poll_only'):
            self.run_mode('submit')
        self.assertEqual(self.posts, 1)

    def test_optional_person_binding_is_preserved_without_invention(self):
        self.source['studio_input']['person_id'] = None
        self.run_mode('inspect')
        self.run_mode('submit')
        self.assertEqual(self.posts, 1)


if __name__ == '__main__':
    unittest.main()
