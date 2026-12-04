"""Exercise creation, precheck, manual release and AI contracts with local providers."""
import json
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit
from uuid import uuid4


def run(base, request, sql, tenant, token, other_token, product):
    calls = []
    video = b'\x00\x00\x00\x18ftypisomCI-video'

    class Platform(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            path = urlsplit(self.path).path
            body = self.rfile.read(int(self.headers.get('Content-Length', 0)))
            calls.append((path, body))
            replies = {
                '/affiliate_creator/202505/videos/video_files': {'video_file': {'id': 'ci-file'}},
                '/affiliate_creator/202511/videos/precheck_task': {'precheck': {'task_id': '123'}},
                '/affiliate_creator/202603/videos': {'video': {'id': 'ci-video'}},
            }
            self.reply({'id': 'ai-123'} if path == '/v1/videos' else {'code': 0, 'data': replies[path]})

        def do_GET(self):
            path = urlsplit(self.path).path
            if path == '/v1/videos/ai-123/content':
                self.send_response(200)
                self.end_headers()
                self.wfile.write(video)
            elif path == '/v1/videos/ai-123':
                self.reply({'status': 'completed'})
            else:
                self.reply({'code': 0, 'data': {'precheck_task': {'result': 'SUCCESS'}}})

        def reply(self, data):
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(json.dumps(data).encode())

    server = ThreadingHTTPServer(('127.0.0.1', 0), Platform)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    gateway = 'http://127.0.0.1:' + str(server.server_port)
    app, creator = str(uuid4()), str(uuid4())
    sql(f"""INSERT INTO platform_apps (id,platform_id,app_key,app_secret,api_base_url)
        SELECT '{app}',id,'{app}','ci-only','{gateway}' FROM platforms WHERE code='tiktok_shop';
        INSERT INTO creators (id,tenant_id,platform_app_id,creator_open_id) VALUES ('{creator}','{tenant}','{app}','ci-open-id');
        INSERT INTO creator_tokens (creator_id,access_token,access_token_expires_at,refresh_token,refresh_token_expires_at)
        VALUES ('{creator}','ci-only',now()+interval '1 day','ci-only',now()+interval '2 days');""")
    upload = '/affiliate_creator/202505/videos/video_files'
    check = '/affiliate_creator/202511/videos/precheck_task'
    publish = '/affiliate_creator/202603/videos'

    def submit(meta, auth=token):
        cmd = ['curl', '-sS', '-H', 'Authorization: Bearer ' + auth, '--form-string', 'metadata=' + json.dumps(meta)]
        if meta['mode'] != 'photo':
            cmd.extend(['-F', 'file=@-;filename=clip.mp4;type=video/mp4'])
        return json.loads(subprocess.check_output(cmd + [base + '/api/content/studio'], input=video))

    try:
        settings = {'base_url': gateway, 'api_key': 'ci-only', 'video_model': 'ci-video', 'image_model': 'ci-image', 'text_model': 'ci-text'}
        assert request('/api/ai/settings', 'PUT', settings, token)[0] == 200
        job = str(uuid4())
        generation = {'request_id': job, 'product_id': product, 'prompt': 'Product demo', 'ratio': '9:16', 'duration': 5, 'resolution': '720p'}
        assert request('/api/ai/videos', 'POST', generation, token)[1]['data']['id'] == job
        assert request('/api/ai/videos', 'POST', generation, token)[0] == 200
        assert len([p for p, _ in calls if p == '/v1/videos']) == 1
        assert request('/api/ai/videos', 'POST', {**generation, 'duration': 0}, token)[0] == 400
        sql(f"UPDATE ai_tasks SET status='completed' WHERE id='{job}'")
        assert request(f'/api/ai/videos/{job}/media', token=other_token)[0] == 404
        assert request(f'/api/ai/videos/{job}/media', token=token)[1].encode() == video
        meta = {'request_id': str(uuid4()), 'product_id': product, 'creator_id': creator, 'mode': 'ai', 'ai_task_id': job,
                'title': 'CI video', 'anchor': 'CI anchor', 'precheck': True}
        assert submit(meta, other_token)['code'] == 404
        assert submit(meta)['data']['status'] == 'pending_publish'
        assert submit(meta)['data']['id'] == meta['request_id']
        assert [p for p, _ in calls if p.startswith('/affiliate_creator')] == [upload, check]
        assert json.loads(calls[-1][1])['product_link_info']['title'] == 'CI anchor'
        path = '/api/content/studio/' + meta['request_id']
        assert request(path + '/media', token=token)[1].encode() == video
        assert request(path + '/media', token=other_token)[0] == 404
        assert request(path + '/action', 'POST', {'action': 'publish'}, token)[0] == 400
        assert request(path + '/action', 'POST', {'action': 'precheck'}, token)[0] == 200
        assert request(path + '/action', 'POST', {'action': 'publish'}, token)[0] == 200
        assert request(path + '/action', 'POST', {'action': 'publish'}, token)[0] == 400
        published = [json.loads(b) for p, b in calls if p == publish]
        assert len(published) == 1 and published[0]['video_info']['is_ai_generated']
        manual = {**meta, 'request_id': str(uuid4()), 'mode': 'upload', 'creator_id': None, 'precheck': False}
        assert submit(manual)['data']['status'] == 'pending_publish'
        assert len([p for p, _ in calls if p == check]) == 1
        assert submit({**manual,'request_id': str(uuid4()),'mode':'photo','images':['https://example.test/p.jpg']})['code'] == 0
        posts = request('/api/content/posts', token=token)[1]['data']
        assert any(p['id'] == manual['request_id'] and p['creator_id'] is None for p in posts)
        assert request(f'/api/content/posts?product_id={product}', token=token)[1]['data']
        assert not request(f'/api/content/posts?product_id={uuid4()}', token=token)[1]['data']
        assert request(f'/api/ai/tasks?product_id={product}&studio=true', token=token)[1]['data']['items'][0]['id'] == job
        assert not request('/api/ai/tasks?offset=100&studio=true', token=token)[1]['data']['items']
    finally:
        server.shutdown()
        server.server_close()
