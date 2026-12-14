"""Exercise creation, precheck, manual release and AI contracts with local providers."""
import json
import os
from pathlib import Path
import sys
import time
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import Request, urlopen
from urllib.error import HTTPError
from uuid import uuid4


def run(base, request, sql, tenant, token, other_token, product):
    raw_request = request

    def wait_submission(task_id):
        for _ in range(200):
            row = json.loads(sql(f"SELECT json_build_object('status',status,'remote',gateway_task_id,'error',error)::text FROM ai_tasks WHERE id='{task_id}'"))
            if row['remote'] or row['status']=='failed':
                return row
            time.sleep(.05)
        raise AssertionError('Submission worker did not save its outcome')

    def request(path, method='GET', data=None, token=None):
        result = raw_request(path, method, data, token)
        if path == '/api/ai/videos' and method == 'POST' and result[0] == 200:
            wait_submission(result[1]['data']['id'])
        return result

    submission_gate = threading.Event()
    submission_started = threading.Event()
    submission_gate.set()
    calls = []
    catalog_gate = threading.Event()
    catalog_gate.set()
    fail_catalog = threading.Event()
    catalog_reads = []
    video = b'\x00\x00\x00\x18ftypisomCI-video'
    allow_tail = threading.Event()
    use_result_url = threading.Event()
    showcase_token = 'next+/='

    class Platform(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            path = urlsplit(self.path).path
            body = self.rfile.read(int(self.headers.get('Content-Length', 0)))
            calls.append((path, body))
            if path == '/v1/chat/completions':
                data=json.loads(body)
                assert data['model']=='ci-text' and self.headers.get('Authorization')=='Bearer ci-only'
                parts=data['messages'][1]['content']
                if data['messages'][0]['content']=='CI listing instructions':
                    assert json.loads(parts)=={'商品标题':'Reviewed listing','语气':'简洁'}
                    return self.reply({'choices':[{'message':{'content':json.dumps({'title':'Reviewed listing','description':'<p>Reviewed copy</p>'})}}]})
                if data['messages'][0]['content'].startswith('Improve this TikTok Shop'):
                    segments=json.loads(json.loads(parts)['description'])['parts']
                    reply={'title':'Retouched product','parts':['Improved '+text for text in segments]}
                    return self.reply({'choices':[{'message':{'content':json.dumps(reply)}}]})
                if parts=='Check your product details':
                    assert '简体中文' in data['messages'][0]['content']
                    return self.reply({'choices':[{'message':{'content':'查看商品详情'}}]})
                if isinstance(parts, str):
                    copy = json.loads(parts)
                    if data['messages'][0]['content']=='CI prompt override':
                        assert copy['context']=={'语气':'简洁'}
                    else:
                        assert copy['field'] == '商品标题' and copy['context'] == {'商品': 'CI product'}
                    reply = json.dumps({'parts': ['New text' for _ in copy['parts']]})
                    return self.reply({'choices': [{'message': {'content': reply}}]})
                assert data['messages'][0]['content']=='CI visual instructions'
                assert parts[0]['type']=='text' and json.loads(parts[0]['text'])=={'原文':'CI','其他输入':{'风格':'简洁'}}
                assert [p['type'] for p in parts[1:]]==['image_url']
                assert parts[1]['image_url']['url'].startswith('data:image/jpeg;base64,/9j/')
                return self.reply({'choices':[{'message':{'content':'CI extracted caption'}}]})
            if path=='/v1/responses':
                image=json.loads(body)
                assert image['model']=='ci-image' and image['input'][0]['content'][1]['image_url'].startswith('data:image/jpeg;base64,')
                assert self.headers['Idempotency-Key']
                return self.reply({'id':'ci-copy-picture','status':'queued'})
            if path == '/v1/videos':
                video_request = json.loads(body)
                if video_request['prompt'].endswith('CI delayed acknowledgement'):
                    submission_started.set()
                    submission_gate.wait(timeout=10)
                if video_request['prompt'].endswith('CI ambiguous 504'):
                    return self.reply({'message':'fixture upstream timeout'},504)
                if not all(isinstance(url, str) for url in video_request.get('images', [])):
                    return self.reply({'code': 'invalid_json', 'message': 'images must contain URL strings'}, 400)
                if video_request['prompt'].endswith('CI gateway rejection'):
                    return self.reply({'code': 'invalid_request', 'message': 'Unsupported video parameter'}, 400)
                if video_request['prompt'].endswith('CI nested Muse rejection'):
                    nested = {'error': {'message': json.dumps({'detail': 'muse-video accepts at most three image references'}), 'code':'400'}}
                    return self.reply({'message': json.dumps(nested)}, 400)
                return self.reply({'id': 'ai-123'})
            replies = {
                '/affiliate_creator/202505/videos/video_files': {'video_file': {'id': 'ci-file'}},
                '/affiliate_creator/202511/videos/precheck_task': {'precheck': {'task_id': '123'}},
                '/affiliate_creator/202603/videos': {'video': {'id': 'ci-video'}},
            }
            self.reply({'code': 0, 'data': replies[path]})

        def do_GET(self):
            path = urlsplit(self.path).path
            if path=='/v1/responses/ci-copy-picture':
                import base64
                return self.reply({'status':'completed','output':[{'type':'image_generation_call','result':base64.b64encode(bytes.fromhex('ffd8ffdb00044944ffd9')).decode()}]})
            if path == '/v1/models':
                catalog_reads.append(path)
                catalog_gate.wait(timeout=5)
                if fail_catalog.is_set(): return self.reply({'error':'temporary'},503)
                self.reply({'data': [{'id': id} for id in ['muse-video', 'sora-2', 'sd-2-5', 'sd-2-5-1080p', 'doubao-seedance-2-0-260128-1080p', 'minimax-h3', 'minimax-h3-768p', 'gemini-omni', 'ci-text']]})
            elif path == '/api/pricing':
                self.reply({'data': [
                    {'model_name':'muse-video','description':'仅支持 3 张参考图片，支持生成 5、8 或 10 秒视频。'},
                    {'model_name':'sd-2-5-1080p','description':'参考音频 2～30 秒；支持生成 4～18 秒视频。最多 3 张图片、1 段视频和 1 段音频，共 4 份素材。','vendor_id':1,'icon':'Doubao.Color'},
                    {'model_name':'sd-2-5','description':'支持生成 4~30 秒','vendor_id':1,'icon':'Doubao.Color'},
                    {'model_name':'minimax-h3','description':'支持 5~15 秒生成','tags':'视频','vendor_id':2},
                    {'model_name':'minimax-h3-768p','description':'支持 5~15 秒生成','tags':'视频','vendor_id':2},
                    {'model_name':'sd-2-0-1080p','description':'生成 4～15 秒','vendor_id':1,'icon':'Doubao.Color'},
                    {'model_name':'public-only-video','tags':'视频'}],
                    'vendors':[{'id':1,'name':'字节跳动','icon':'Doubao.Color'},{'id':2,'name':'MiniMax','icon':'Minimax.Color'}]})
            elif path in ('/affiliate_creator/202405/showcases/products', '/affiliate_creator/202509/shop_products'):
                query = parse_qs(urlsplit(self.path).query, keep_blank_values=True)
                assert query['page_size'] == ['20']
                if path.endswith('/shop_products'):
                    assert query['title_keyword'] == ['CI product'] and 'origin' not in query
                else:
                    assert query['origin'] == ['SHOWCASE']
                if 'page_token' in query:
                    assert query['page_token'] == [showcase_token]
                    data = {'products': [{'id': '21'}]}
                else:
                    data = {'products': [{'id': str(i)} for i in range(1, 21)], 'next_page_token': showcase_token}
                self.reply({'code': 0, 'data': data})
            elif path.startswith('/affiliate_creator/202509/videos/') and path.endswith('/status'):
                self.reply({'code':0,'data':{'video':{'id':path.split('/')[-2],'post_status':'SUCCESS'}}})
            elif path == '/v1/videos/ai-123/content':
                if use_result_url.is_set():
                    return self.reply({'detail':'task not found'})
                if self.headers.get('Range') == 'bytes=0-':
                    assert self.headers.get('Authorization') == 'Bearer ci-only'
                    self.send_response(206)
                    self.send_header('Content-Type', 'video/mp4')
                    self.send_header('Content-Length', str(len(video)))
                    self.send_header('Content-Range', f'bytes 0-{len(video)-1}/{len(video)}')
                    self.end_headers()
                    self.wfile.write(video[:8])
                    self.wfile.flush()
                    if allow_tail.wait(timeout=8): self.wfile.write(video[8:])
                    return
                self.send_response(200)
                self.end_headers()
                self.wfile.write(video)
            elif path == '/v1/videos/ai-123':
                self.reply({'status':'completed','output':{'video_url':gateway+'/fixture-original'}})
            elif path == '/fixture-original':
                assert 'Authorization' not in self.headers
                self.send_response(200)
                self.end_headers()
                self.wfile.write(video)
            else:
                self.reply({'code': 0, 'data': {'precheck_task': {'result': 'SUCCESS'}}})

        def reply(self, data, status=200):
            self.send_response(status)
            if status == 400:
                self.send_header('X-Request-Id', 'fixture-request')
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
        for endpoint, filters in [('showcase', {}), ('shop-products', {'q': 'CI product'})]:
            path = f'/api/creators/{creator}/{endpoint}?'
            assert request(path + urlencode(filters), token=other_token)[0] == 404
            first = request(path + urlencode(filters), token=token)[1]['data']
            assert len(first['products']) == 20
            page = urlencode({**filters, 'page_token': first['next_page_token']})
            assert request(path + page, token=token)[1]['data'] == {'products': [{'id': '21'}]}
        settings = {'base_url': gateway, 'api_key': 'ci-only', 'video_model': 'ci-video', 'image_model': 'ci-image', 'text_model': 'ci-text'}
        assert request('/api/ai/settings', 'PUT', settings, token)[0] == 200
        copy = {'field': '商品标题', 'parts': ['Old text'], 'context': {'商品': 'CI product'}, 'limit': 30}
        copy_path = '/api/ai/copy/rewrite'
        assert request(copy_path, 'POST', copy)[0] == 401
        before_review=len(calls)
        legacy_caption={'kind':'video','context':'Old context','frames':['data:image/jpeg;base64,/9j/2Q==']}
        for path, payload in [(copy_path,copy),('/api/content/caption',legacy_caption),(f'/api/products/{product}/optimize/generate',{})]:
            for flag in [{},{'confirmed':False}]:
                assert request(path,'POST',{**payload,**flag},token)[0]==428
        assert len(calls)==before_review
        copy.update(confirmed=True,system_prompt='CI text instructions')
        assert request(copy_path, 'POST', copy, token)[1]['data']['parts'] == ['New text']
        assert request(copy_path, 'POST', {**copy, 'limit': 3}, token)[0] == 400
        assert request(copy_path, 'POST', {**copy, 'context': {}, 'parts':['']}, token)[0] == 400
        pref_path='/api/ai/copy/preferences'
        key='/products/:id/edit|商品名称'
        pref_query=pref_path+'?'+urlencode({'key':key})
        assert request(pref_query,token=token)[1]['data']['default_prompt']
        pref={'key':key,'system_prompt':'CI prompt override','changes':{'商品':None,'语气':'简洁'}}
        assert request(pref_path,'PUT',pref,token)[0]==200
        assert request(pref_query,token=token)[1]['data']['changes']==pref['changes']
        assert request(pref_query,token=other_token)[1]['data']['changes']=={}
        assert request(copy_path,'POST',{**copy,'system_prompt':pref['system_prompt'],'context':{'语气':'简洁'}},token)[1]['data']['parts']==['New text']
        assert request(copy_path,'POST',{**copy,'system_prompt':' '},token)[0]==400
        listing_pref=request(pref_path+'?key=product%7Clisting',token=token)[1]['data']
        assert 'TikTok Shop' in listing_pref['system_prompt'] and listing_pref['system_prompt']==listing_pref['default_prompt']
        listing={'confirmed':True,'system_prompt':'CI listing instructions','reference_inputs':{'商品标题':'Reviewed listing','语气':'简洁'}}
        assert request(f'/api/products/{product}/optimize/generate','POST',listing,token)[1]['data']['after']['title']=='Reviewed listing'
        tr={'text':'Check your product details','target':'zh'}
        assert request('/api/ai/translate','POST',tr)[0]==401
        assert request('/api/ai/translate','POST',tr,token)[1]['data']['translation']=='查看商品详情'
        assert request('/api/ai/translate','POST',{**tr,'target':'unknown'},token)[0]==400
        from pathlib import Path
        for proof in Path('web/public/tiktok-verification').glob('*.txt'):
            with urlopen(base+'/api/assets/files/'+proof.name,timeout=5) as res:
                assert res.status==200 and res.read()==proof.read_bytes()
        caption_pref=request(pref_path+'?'+urlencode({'key':'caption|video|作品文案'}),token=token)[1]['data']
        assert '画面' in caption_pref['default_prompt'] and caption_pref['default_prompt']==caption_pref['system_prompt']
        caption={'confirmed':True,'system_prompt':'CI visual instructions','kind':'video','inputs':{'原文':'CI','其他输入':{'风格':'简洁'}},'frames':['data:image/jpeg;base64,/9j/2Q==']}
        assert request('/api/content/caption','POST',caption)[0]==401
        for kind in ['video','photo']:
            assert request('/api/content/caption','POST',{**caption,'kind':kind},token)[1]['data']['caption']=='CI extracted caption'
        for frames in [[],['https://example.test/file'],caption['frames']*7]:
            assert request('/api/content/caption','POST',{**caption,'frames':frames},token)[0]==400
        event_headers={'Accept':'text/event-stream','Content-Type':'application/json','Authorization':'Bearer '+token}
        for frames,expected_code in [(caption['frames'],0),([],400)]:
            req=Request(base+'/api/content/caption',headers=event_headers,data=json.dumps({**caption,'frames':frames}).encode())
            with urlopen(req,timeout=15) as res:
                assert res.headers['Content-Type'].startswith('text/event-stream') and res.headers['x-accel-buffering']=='no'
                data=next(line[5:] for line in res.read().decode().splitlines() if line.startswith('data:'))
                assert json.loads(data)['code']==expected_code
        catalog = request('/api/ai/video-models', token=token)[1]['data']
        for _ in range(80):
            if not catalog['syncing']: break
            time.sleep(.1)
            catalog = request('/api/ai/video-models?cached_only=true',token=token)[1]['data']
        assert catalog['source'] == 'gateway' and catalog['synced_at'] and catalog['duration_ms'] is not None
        profiles = {m['id']: m for m in catalog['models']}
        assert 'ci-text' not in profiles and profiles['sora-2']['durations'] == [4, 8, 12]
        assert 'public-only-video' not in profiles and 'sd-2-5-1080p' not in profiles
        sd = profiles['sd-2-5']
        assert sd['images'] == 30 and sd['vendor'] == '字节跳动' and sd['icon'] == sd['vendor_icon'] == 'Doubao.Color'
        alias = profiles['doubao-seedance-2-0-260128']
        assert alias['vendor'] == sd['vendor'] and alias['variants'][0]['model'] == 'doubao-seedance-2-0-260128-1080p' and alias['variants'][0]['durations'] == list(range(4,16))
        assert sd['resolutions'] == ['720p','1080p'] and sd['variants'][1]['durations'] == list(range(4,19))
        assert profiles['minimax-h3']['resolutions'] == ['768p','2k']
        if Path('target/debug/chuhaidaren-erp').is_file():
            output = subprocess.check_output([sys.executable, 'scripts/sync_video_models.py', gateway],
                env={**os.environ,'ERP_BINARY':str(Path('target/debug/chuhaidaren-erp').resolve()),'VIDEO_CATALOG_API_KEY':'ci-only'})
            assert json.loads(output) == catalog['models']
        hd_caps = sd['variants'][1]['capabilities']
        assert (hd_caps['images'],hd_caps['videos'],hd_caps['audio'],hd_caps['total']) == (3,1,1,4)
        catalog_gate.clear()
        fail_catalog.set()
        previous = len(catalog_reads)
        try:
            for _ in range(2):
                pending_catalog = request('/api/ai/video-models',token=token)[1]['data']
                assert pending_catalog['models'] == catalog['models'] and pending_catalog['syncing']
        finally:
            catalog_gate.set()
        for _ in range(80):
            cached = request('/api/ai/video-models?cached_only=true',token=token)[1]['data']
            if not cached['syncing']: break
            time.sleep(.1)
        assert len(catalog_reads)==previous+1 and cached['error'] and cached['models']==catalog['models']
        assert cached['synced_at']==catalog['synced_at']
        fail_catalog.clear()
        assert sd['ratios'] == ['9:16','16:9','1:1','3:4','4:3','21:9']
        omni=profiles['gemini-omni']
        assert omni['videos']==1 and omni['video_edit']=={'min_images':1,'max_images':5}
        profile = profiles['muse-video']
        assert (profile['images'], profile['videos'], profile['audio'], profile['total']) == (3, 1, 0, 4)
        assert profile['durations'] == list(range(5, 31))
        job = str(uuid4())
        generation = {'request_id': job, 'product_id': product, 'prompt': 'Product demo', 'ratio': '9:16', 'duration': 5, 'resolution': '720p'}
        delayed = {**generation,'request_id':str(uuid4()),'prompt':'CI delayed acknowledgement'}
        submission_gate.clear()
        try:
            started = time.monotonic()
            accepted = raw_request('/api/ai/videos','POST',delayed,token)
            assert accepted[0] == 200 and time.monotonic()-started < 3, accepted
            assert submission_started.wait(5), 'Worker never claimed queued submission'
            assert raw_request('/api/ai/videos','POST',delayed,token)[1]['data']['id'] == delayed['request_id']
            rows = raw_request('/api/ai/tasks?studio=true',token=token)[1]['data']['items']
            current = next(row for row in rows if row['id']==delayed['request_id'])
            assert current['status']=='running' and not current['gateway_task_id']
            assert not any(row['id']==delayed['request_id'] for row in raw_request('/api/ai/tasks?studio=true',token=other_token)[1]['data']['items'])
            assert raw_request('/health')[0] == 200
        finally:
            submission_gate.set()
        assert wait_submission(delayed['request_id'])['remote']=='ai-123'
        assert len([body for path,body in calls if path=='/v1/videos' and json.loads(body)['prompt'].endswith('CI delayed acknowledgement')]) == 1
        ambiguous = {**generation,'request_id':str(uuid4()),'prompt':'CI ambiguous 504'}
        assert request('/api/ai/videos','POST',ambiguous,token)[0] == 200
        assert request('/api/ai/videos','POST',ambiguous,token)[0] == 200
        rows = request('/api/ai/tasks?studio=true',token=token)[1]['data']['items']
        current = next(row for row in rows if row['id']==ambiguous['request_id'])
        assert current['submission_uncertain'] and not current['gateway_task_id'] and '504' in current['error']
        assert len([body for path,body in calls if path=='/v1/videos' and json.loads(body)['prompt'].endswith('CI ambiguous 504')]) == 1
        # Keep subsequent catalog/history fixtures independent of these two tasks.
        sql(f"DELETE FROM ai_tasks WHERE id IN ('{delayed['request_id']}','{ambiguous['request_id']}')")
        calls[:] = [(path,body) for path,body in calls if path!='/v1/videos']
        print('PASS: early submission acknowledgement, tenant isolation, eventual upstream ID and no replay after 504')
        assert request('/api/ai/videos', 'POST', generation, token)[1]['data']['id'] == job
        assert request('/api/ai/videos', 'POST', generation, token)[0] == 200
        assert len([p for p, _ in calls if p == '/v1/videos']) == 1
        assert json.loads(calls[-1][1])['model'] == 'ci-video'
        assert request('/api/ai/videos', 'POST', {**generation, 'duration': 0}, token)[0] == 400
        sql(f"UPDATE ai_tasks SET status='completed', archive_retry_at=now()+interval '1 hour' WHERE id='{job}'")
        assert request(f'/api/ai/videos/{job}/media', token=other_token)[0] == 404
        assert request(f'/api/ai/videos/{job}/media', token=token)[1].encode() == video
        def preview_access(kind, item):
            path = '/api/studio/play/' + kind + '/' + item
            assert request(path,'POST',{},other_token)[0] == 404
            assert request(path)[0] == 401
            with urlopen(Request(base+path, data=b'', headers={'Authorization':'Bearer '+token}), timeout=5) as resp:
                cookie = resp.headers['Set-Cookie']
                assert 'Path='+path+';' in cookie and 'HttpOnly' in cookie and token not in cookie
                assert json.load(resp)['data']['url'] == path
            return base+path, cookie.split(';',1)[0]
        target, cookie = preview_access('generation', job)
        try:
            with urlopen(Request(target,headers={'Cookie':cookie,'Range':'bytes=0-'}),timeout=4) as resp:
                assert resp.status == 206 and resp.headers['Content-Range'].endswith('/'+str(len(video)))
                assert resp.read(8) == video[:8], 'Preview buffered the entire upstream video'
                allow_tail.set()
                assert resp.read() == video[8:]
        finally: allow_tail.set()
        try:
            urlopen(Request(target.replace(job,str(uuid4())),headers={'Cookie':cookie}), timeout=5)
        except HTTPError as e: assert e.code==401
        else: raise AssertionError('A preview cookie authorized a different video')
        traffic_input={**generation,'request_id':str(uuid4()),'flow':'traffic','product_id':None,'prompt':'Moonrise'}
        assert request('/api/ai/videos','POST',{**traffic_input,'product_id':product},token)[0]==400
        assert request('/api/ai/videos','POST',traffic_input,token)[0]==200
        assert json.loads(calls[-1][1])['prompt']=='Moonrise'
        traffic_job=traffic_input['request_id']
        sql(f"UPDATE ai_tasks SET status='completed' WHERE id='{traffic_job}'")
        assert any(t['id']==traffic_job for t in request('/api/ai/tasks?flow=traffic&studio=true',token=token)[1]['data']['items'])
        traffic_meta={'request_id':str(uuid4()),'flow':'traffic','mode':'ai','ai_task_id':traffic_job,
                      'title':'Organic caption','anchor':'','precheck':False}
        assert submit({**traffic_meta,'ai_task_id':job})['code']==400
        assert submit(traffic_meta)['data']['status']=='pending_publish'
        assert request('/api/content/posts?flow=traffic',token=token)[1]['data'][0]['id']==traffic_meta['request_id']
        # A completed studio video is selectable before submission, even without a gateway result URL.
        works = lambda: request('/api/assets/works',token=token)[1]['data']['items']
        assert any(w['id']==job and w['publishable'] for w in works())
        material_path='/api/assets/materials/ai_task/'+job
        assert request(material_path,'POST',{},other_token)[0]==404
        # HTTP 200 can be a JSON error. Obtain a fresh binary URL from the same job, without resubmitting.
        use_result_url.set()
        sql(f"UPDATE ai_tasks SET result_url='{gateway}/expired' WHERE id='{job}'")
        product_image='https://example.test/catalog-image.jpg'
        sql(f"UPDATE products SET main_image_url='{product_image}' WHERE id='{product}'")
        selection=request(material_path,token=token)[1]['data']
        assert selection['id']==job and selection['display_title']==generation['prompt']
        assert selection['product']['main_image_url']==product_image and selection['product']['title']
        assert request(material_path,token=other_token)[0]==404
        material=request(material_path,'POST',{},token)[1]['data']
        use_result_url.clear()
        assert material['ai_generated'] and material['expires_at'] and len(material['urls'])==1
        direct=base+urlsplit(material['urls'][0]).path
        stored_only = str(uuid4())
        sql(f"""INSERT INTO ai_tasks(id,tenant_id,kind,model,status,media_object_id)
                SELECT '{stored_only}',tenant_id,kind,model,status,media_object_id FROM ai_tasks WHERE id='{job}'""")
        stored_url, stored_cookie = preview_access('generation', stored_only)
        with urlopen(Request(stored_url, headers={'Cookie':stored_cookie,'Range':'bytes=4-7'}), timeout=5) as resp:
            assert resp.status == 206 and resp.read() == video[4:8]
        with urlopen(Request(direct,method='HEAD'),timeout=5) as resp:
            assert resp.status==200 and resp.headers['Content-Type']=='video/mp4'
            assert int(resp.headers['Content-Length'])==len(video)
        with urlopen(Request(direct,headers={'Range':'bytes=4-7'}),timeout=5) as resp:
            assert resp.status==206 and resp.read()==video[4:8]
        assert not [p for p,_ in calls if p.startswith('/affiliate_creator')]
        jpg=bytes.fromhex('ffd8ffe000104a4649460001ffd9')
        def upload_material(body):
            args=['curl','-sS','-H','Authorization: Bearer '+token,'-F','file=@-;filename=photo.jpg;type=image/jpeg',base+'/api/assets/upload']
            return json.loads(subprocess.check_output(args,input=body))
        photo=upload_material(jpg)['data']
        assert photo['kind']=='photo' and photo['id']==upload_material(jpg)['data']['id']
        def check_product_copy():
            source,key,public_key=uuid4(),uuid4(),uuid4()
            object_id=urlsplit(photo['urls'][0]).path.split('/')[-2].split('.')[0]
            source_image=photo['urls'][0].split('/api/assets/')[0]+'/api/products/copy-images/'+str(public_key)
            sql(f"""INSERT INTO product_copy_images(public_id,tenant_id,object_id) VALUES('{public_key}','{tenant}','{object_id}');
                INSERT INTO products(id,tenant_id,title,desc_html,main_image_url,images) VALUES('{source}','{tenant}','Original','<h2>One</h2><p>Two</p>','{source_image}',jsonb_build_array('{source_image}'::text));
                INSERT INTO product_skus(product_id,sku_code,image_url,price_sale,stock) VALUES('{source}','sku','{source_image}',16,3);""")
            clone=f'/api/products/{source}/clone'
            assert request(clone,'POST',{},other_token)[0]==404
            job=request(clone,'POST',{'request_id':str(key)},token)[1]['data']['id']
            assert request(clone,'POST',{'request_id':str(key)},token)[1]['data']['id']==job
            deadline=time.monotonic()+55
            while time.monotonic()<deadline:
                task=next(j for j in request('/api/products/copy-jobs',token=token)[1]['data'] if j['id']==job)
                if task['status'] in ('completed','failed'):break
                time.sleep(.5)
            assert task['status']=='completed' and task['done']==task['total']==1,task
            draft=request('/api/products/'+task['draft_id'],token=token)[1]['data']
            assert draft['title']=='Retouched product' and draft['desc_html']=='<h2>Improved One</h2><p>Improved Two</p>'
            assert draft['status']=='draft' and draft['main_image_url']==draft['images'][0]==draft['skus'][0]['image_url']!=source_image
            assert draft['skus'][0]['stock']==3 and draft['skus'][0]['price_sale']==16
            assert request('/api/products/'+str(source),token=token)[1]['data']['title']=='Original'
            assert all(row['id']!=job for row in request('/api/products/copy-jobs',token=other_token)[1]['data'])
            with urlopen(base+urlsplit(draft['main_image_url']).path,timeout=5) as res:
                assert res.headers['Content-Type']=='image/jpeg' and res.read()==bytes.fromhex('ffd8ffdb00044944ffd9')
        check_product_copy()
        unused=lambda:request('/api/assets/works?usage=unused&kind=photo',token=token)[1]['data']['items']
        assert any(w['id']==photo['id'] for w in unused())
        photo_plan={'intent':'queue','request_id':str(uuid4()),'source':'upload','material_id':photo['id'],'flow':'traffic','caption':'Library image'}
        assert request('/api/content/plans','POST',photo_plan,token)[1]['data']['status']=='pending_publish'
        assert not any(w['id']==photo['id'] for w in unused())
        assert request('/api/content/plans','POST',{**photo_plan,'caption':'changed'},token)[0]==400
        assert request('/api/assets/materials/post/'+photo_plan['request_id'],'POST',{},token)[1]['data']['expires_at']
        assert upload_material(b'<html></html>')['code']==400
        assert request('/api/assets/materials/upload/'+photo['id'],'POST',{},other_token)[0]==404
        with urlopen(base+urlsplit(photo['urls'][0]).path,timeout=5) as resp:
            assert resp.headers['Content-Type']=='image/jpeg' and resp.read()==jpg
        assert sum(w['id']==photo['id'] for w in works())==1
        meta = {'request_id': str(uuid4()), 'product_id': product, 'creator_id': creator, 'mode': 'ai', 'ai_task_id': job,
                'title': 'CI video', 'anchor': 'CI anchor', 'precheck': True}
        assert submit(meta, other_token)['code'] == 404
        assert submit(meta)['data']['status'] == 'pending_publish'
        assert submit(meta)['data']['id'] == meta['request_id']
        assert [p for p, _ in calls if p.startswith('/affiliate_creator')] == [upload, check]
        assert json.loads(calls[-1][1])['product_link_info']['title'] == 'CI anchor'
        post_material=request('/api/assets/materials/post/'+meta['request_id'],'POST',{},token)[1]['data']
        assert post_material['caption']=='CI video' and post_material['anchor']=='CI anchor' and post_material['ai_generated']
        info=request('/api/assets/materials/post/'+meta['request_id'],token=token)[1]['data']
        assert info['cover_url']==product_image and info['product']==selection['product']
        assert request('/api/assets/materials/upload/'+photo['id'],token=token)[1]['data']['product'] is None
        assert not any(w['id']==job for w in works())
        assert any(w['id']==meta['request_id'] and w['publishable'] for w in works())
        path = '/api/content/studio/' + meta['request_id']
        assert request(path + '/media', token=token)[1].encode() == video
        assert request(path + '/media', token=other_token)[0] == 404
        archive, archived_cookie = preview_access('archive', meta['request_id'])
        with urlopen(Request(archive, headers={'Cookie':archived_cookie,'Range':'bytes=4-7'}),timeout=5) as resp:
            assert resp.status==206 and resp.read()==video[4:8]
            assert resp.headers['Content-Range']==f'bytes 4-7/{len(video)}'
        assert request(path + '/action', 'POST', {'action': 'publish'}, token)[0] == 400
        assert request(path + '/action', 'POST', {'action': 'precheck'}, token)[0] == 200
        assert request(path + '/action', 'POST', {'action': 'publish'}, token)[0] == 200
        assert request(path + '/action', 'POST', {'action': 'publish'}, token)[0] == 400
        refreshed=request('/api/content/posts/'+meta['request_id']+'/refresh-status','POST',{},token)
        assert refreshed[0]==200 and refreshed[1]['data']['status']=='success', refreshed
        stored=next(p for p in request('/api/content/posts',token=token)[1]['data'] if p['id']==meta['request_id'])
        assert stored['status']=='success' and stored['precheck_status']=='passed'
        assert request('/api/content/posts/'+meta['request_id']+'/refresh-status','POST',{},other_token)[0]==400
        published = [json.loads(b) for p, b in calls if p == publish]
        assert len(published) == 1 and published[0]['video_info']['is_ai_generated']
        manual = {**meta, 'request_id': str(uuid4()), 'mode': 'upload', 'creator_id': None, 'precheck': False}
        assert submit(manual)['data']['status'] == 'pending_publish'
        assert len([p for p, _ in calls if p == check]) == 1
        retired = {**manual,'request_id':str(uuid4()),'mode':'photo','images':['https://example.test/p.jpg']}
        assert submit(retired)['code'] == 410
        assert request('/api/content/photo-tasks','POST',{},token)[0] == 410
        assert all(p['id'] != retired['request_id'] for p in request('/api/content/posts?kind=photo',token=token)[1]['data'])
        posts = request('/api/content/posts', token=token)[1]['data']
        assert any(p['id'] == manual['request_id'] and p['creator_id'] is None for p in posts)
        platform_id = '7123456789012345678'
        sql(f"UPDATE content_posts SET tiktok_video_id='{platform_id}' WHERE id='{meta['request_id']}'")
        lookup = '/api/content/posts?kind=video&tiktok_video_id=' + platform_id
        assert [p['id'] for p in request(lookup, token=token)[1]['data']] == [meta['request_id']]
        assert not request(lookup, token=other_token)[1]['data']
        matching=request(f'/api/content/posts?product_id={product}', token=token)[1]['data']
        assert matching and all(row['linked_product']['id']==str(product) for row in matching)
        assert request(f'/api/content/posts?product_id={product}',token=other_token)[1]['data']==[]
        assert not request(f'/api/content/posts?product_id={uuid4()}', token=token)[1]['data']
        assert request(f'/api/ai/tasks?product_id={product}&studio=true', token=token)[1]['data']['items'][0]['id'] == job
        assert not request('/api/ai/tasks?offset=100&studio=true', token=token)[1]['data']['items']
        custom = {**generation, 'request_id': str(uuid4()), 'model': 'sd-2-5', 'duration': 30, 'mode': 'reference',
                  'assets': [{'kind': 'image', 'url': 'https://example.test/item.jpg'}, {'kind':'audio', 'url':'https://example.test/music.mp3'},
                             {'kind': 'video', 'url': 'https://example.test/reference.mp4'}]}
        assert request('/api/ai/videos', 'POST', custom, token)[0] == 200
        sent = json.loads(calls[-1][1])
        assert sent['model'] == 'sd-2-5' and sent['mode'] == 'reference_material' and sent['duration'] == 30
        hd = {**custom,'request_id':str(uuid4()),'resolution':'1080p','duration':18,'ratio':'21:9'}
        assert request('/api/ai/videos','POST',hd,token)[0] == 200
        hd_payload = json.loads(calls[-1][1])
        assert request('/api/ai/videos','POST',{**hd,'request_id':str(uuid4()),'assets':[custom['assets'][0]]*4},token)[0] == 400
        assert hd_payload['model']=='sd-2-5-1080p' and hd_payload['duration']==18 and hd_payload['aspect_ratio']=='21:9'
        assert request('/api/ai/videos','POST',{**hd,'request_id':str(uuid4()),'duration':19},token)[0] == 400
        assert [part.get('role') for part in sent['content'][1:]] == ['reference_image', 'reference_audio', 'reference_video']
        assert request('/api/ai/videos', 'POST', {**custom, 'model':'sora-2'}, token)[0] == 400
        assert request('/api/ai/settings', token=token)[1]['data']['video_model'] == 'ci-video'
        source={'kind':'video','url':'https://media.example/reference.mp4'}
        photo={'kind':'image','url':'https://media.example/product.jpg'}
        omni_job={**generation,'model':'gemini-omni','mode':'reference','duration':6,'request_id':str(uuid4())}
        for invalid in [[source],[photo,source,source],[photo]*6+[source]]:
            assert request('/api/ai/videos','POST',{**omni_job,'assets':invalid},token)[0]==400
        assert request('/api/ai/videos','POST',{**omni_job,'assets':[photo,source]},token)[0]==200
        sent=json.loads(next(body for path,body in reversed(calls) if path=='/v1/videos'))
        assert sent['mode']=='edit' and sent['content'][1:]==[
            {'type':'image_url','image_url':{'url':photo['url']}},{'type':'video_url','video_url':{'url':source['url']}}]
        assert request('/api/ai/videos','POST',{**omni_job,'request_id':str(uuid4()),'assets':[photo]*7},token)[0]==200
        sent=json.loads(next(body for path,body in reversed(calls) if path=='/v1/videos'))
        assert sent['mode']=='r2v' and len(sent['image_urls'])==7
        pictures = [{'kind':'image','url':f'https://example.test/{i}.jpg'} for i in range(4)]
        muse = {**custom, 'model':'muse-video', 'assets':pictures[:3], 'request_id':str(uuid4())}
        assert request('/api/ai/videos', 'POST', muse, token)[0] == 200
        assert json.loads(calls[-1][1])['images'] == [asset['url'] for asset in pictures[:3]]
        for assets in [[source], [*pictures[:3], source]]:
            mixed = {**muse, 'request_id':str(uuid4()), 'duration':15, 'assets':assets}
            assert request('/api/ai/videos', 'POST', mixed, token)[0] == 200
            sent = json.loads(calls[-1][1])
            assert sent['videos'] == [source['url']] and sent.get('images', []) == [a['url'] for a in assets if a['kind']=='image']
        before = len(calls)
        for invalid in [pictures, [custom['assets'][1]], [source, source]]:
            status, error = request('/api/ai/videos', 'POST', {**muse,'request_id':str(uuid4()),'assets':invalid}, token)
            assert status == 400 and '3 张图片和 1 段视频' in error['msg'], error
        assert request('/api/ai/videos','POST',{**muse,'request_id':str(uuid4()),'duration':4},token)[0] == 400
        assert request('/api/ai/videos','POST',{**muse,'request_id':str(uuid4()),'duration':31},token)[0] == 400
        assert len(calls) == before, 'Invalid Muse requests reached the gateway'
        nested = {**muse,'request_id':str(uuid4()),'prompt':'CI nested Muse rejection'}
        assert request('/api/ai/videos','POST',nested,token)[0] == 200
        error = wait_submission(nested['request_id'])['error']
        assert '最多支持 3 张参考图片' in error and 'fixture-request' in error and '{' not in error, error
        rejected = {**muse, 'request_id':str(uuid4()), 'prompt':'CI gateway rejection'}
        assert request('/api/ai/videos', 'POST', rejected, token)[0] == 200
        error = wait_submission(rejected['request_id'])['error']
        assert 'Unsupported video parameter' in error, error
        failed = request('/api/ai/tasks?product_id='+product+'&studio=true', token=token)[1]['data']['items']
        assert any(row['id']==rejected['request_id'] and row['status']=='failed' and row['error']==error and not row['submission_uncertain'] for row in failed)
        photo = bytes.fromhex('89504e470d0a1a0a') + b'ci'
        asset_job = {**custom, 'request_id':str(uuid4()), 'model':'muse-video', 'duration':5, 'assets':[{'kind':'image', 'url':'upload:0'}]}
        def with_file(meta, data):
            raw = subprocess.check_output(['curl','-sS','-H','Authorization: Bearer '+token,'--form-string','metadata='+json.dumps(meta),
                                           '-F','file-0=@-;filename=ci.png;type=image/png',base+'/api/ai/videos/with-files'],input=data)
            return json.loads(raw)
        assert with_file(asset_job,photo)['code'] == 0
        wait_submission(asset_job['request_id'])
        media_url = json.loads(calls[-1][1])['images'][0]
        assert subprocess.check_output(['curl','-fsS',base+urlsplit(media_url).path]) == photo
        before = len(calls)
        assert with_file(asset_job,photo)['code'] == 0 and len(calls) == before
        assert with_file(asset_job,photo+b'changed')['code'] == 400
        task = request('/api/ai/tasks?product_id='+product+'&studio=true',token=token)[1]['data']['items'][0]
        assert task['model'] == 'muse-video' and task['studio_input']['assets'][0]['url'] == media_url
        shop_plan={'intent':'publish','request_id':str(uuid4()),'source':'post','material_id':meta['request_id'],
                   'flow':'shoppable','creator_id':creator,'product_id':'fixture','caption':'Sell from library','anchor':'Fixture'}
        before=len(calls)
        for _ in range(2):
            result=request('/api/content/plans','POST',shop_plan,token)[1]
            assert result['data']['status']=='processing',result
        assert sum(path=='/affiliate_creator/202603/videos' for path,_ in calls[before:])==1
        # Retain compatibility with legacy upload and link API callers.
        raw=subprocess.check_output(['curl','-fsS','-H','Authorization: Bearer '+token,'--form-string','creator_id='+creator,
            '-F','file=@-;filename=operations.mp4;type=video/mp4',base+'/api/content/upload'],input=video)
        file_id=json.loads(raw)['data']['file_id']
        post_meta={'creator_id':creator,'title':'Operations clip','product_id':'fixture','anchor_title':'Anchor'}
        for endpoint,metadata in [('/api/content/posts',{**post_meta,'file_id':file_id}),
                ('/api/content/posts/from-link',{**post_meta,'url':gateway+'/v1/videos/ai-123/content'})]:
            status,result=request(endpoint,'POST',metadata,token)
            assert status==200,result
            media='/api/content/studio/'+result['data']['id']+'/media'
            assert request(media,token=token)[1].encode()==video and request(media,token=other_token)[0]==404
        # Removing a work hides its archive and generation together, while its queued task remains usable.
        archive_id=traffic_meta['request_id']
        work_path='/api/assets/works/post/'+archive_id
        assert request(work_path,'DELETE',token=other_token)[0]==404
        for _ in range(2):
            assert request(work_path,'DELETE',token=token)[0]==200
        history_ids=lambda: {p['id'] for p in request('/api/content/posts?history=true',token=token)[1]['data']}
        task_ids=lambda: {p['id'] for p in request('/api/content/posts',token=token)[1]['data']}
        assert archive_id not in history_ids() and archive_id in task_ids()
        assert not ({traffic_job,archive_id} & {w['id'] for w in works()})
        assert not any(t['id']==traffic_job for t in request('/api/ai/tasks?flow=traffic&studio=true',token=token)[1]['data']['items'])
        # Removing a task leaves the original work intact and blocks subsequent publication attempts.
        task_id=manual['request_id']
        task_path='/api/content/posts/'+task_id
        assert request(task_path,'DELETE',token=other_token)[0]==404
        for _ in range(2):
            assert request(task_path,'DELETE',token=token)[0]==200
        assert task_id not in task_ids() and task_id in history_ids()
        assert request('/api/content/studio/'+task_id+'/action','POST',{'action':'publish'},token)[0]==404
        # Asset deletion blocks new use. The queued copy retains its own material reference.
        upload_id=photo_plan['material_id']
        assert request('/api/assets/works/upload/'+upload_id,'DELETE',token=token)[0]==200
        assert request('/api/assets/materials/upload/'+upload_id,'POST',{},token)[0]==404
        assert request('/api/content/plans','POST',{**photo_plan,'request_id':str(uuid4())},token)[0]==404
        queued_material='/api/content/posts/'+photo_plan['request_id']+'/material'
        assert request(queued_material,token=other_token)[0]==404
        assert request(queued_material,token=token)[1]['data']['urls']
        assert upload_material(jpg)['data']['id']==upload_id
        assert request('/api/assets/materials/upload/'+upload_id,'POST',{},token)[0]==200
    finally:
        server.shutdown()
        server.server_close()
