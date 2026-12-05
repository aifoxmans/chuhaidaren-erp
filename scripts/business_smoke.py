"""Exercise account-holder OAuth and tenant operations against a loopback-only provider in CI."""
import http.client
import json
import os
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlencode, urlsplit
from uuid import uuid4


def run(first, other, request, sql):
    if os.getenv('ERP_BUSINESS_SMOKE') != '1':
        return
    scope = 'user.info.basic,user.info.username,user.info.stats,user.insights,video.list,video.insights,comment.list,comment.list.manage,video.publish,video.upload'
    calls = []
    callback = 'https://erp.kuaxixing.com/auth/tiktok-business/callback/'
    authorize = 'https://www.tiktok.com/v2/auth/authorize?' + urlencode(dict(client_key='public', response_type='code', scope=scope, redirect_uri=callback))

    class Provider(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def dispatch(self):
            url = urlsplit(self.path)
            name = url.path.removeprefix('/open_api/v1.3/').strip('/')
            payload = json.loads(self.rfile.read(int(self.headers['Content-Length']))) if self.command == 'POST' else {}
            params = parse_qs(url.query)
            calls.append(name)
            if self.command == 'GET' and name == 'tt_user/oauth2/token':
                assert not self.headers.get('Access-Token')
                self.send_response(405)
                self.end_headers()
                return
            if name.startswith('tt_user/oauth2/'):
                assert payload['client_id'] == '12345' and payload['client_secret'] == 'ci-mock-secret'
                if name.endswith('refresh_token'):
                    assert payload['refresh_token'] == 'refresh-fixture'
                else:
                    if payload['auth_code'] == 'fixture-network':
                        self.close_connection=True
                        return
                    if payload['auth_code'] == 'fixture-rejected':
                        self.send_response(200)
                        self.end_headers()
                        self.wfile.write(b'{"code":40131,"message":"invalid code","request_id":"abc123"}')
                        return
                    assert payload['auth_code'] == 'fixture-code' and payload['redirect_uri'] == callback
                data = dict(open_id='account-one', access_token='account-token', refresh_token='refresh-fixture', expires_in=86400, refresh_token_expires_in=31536000, scope=scope)
            else:
                assert self.headers['Access-Token'] == 'account-token'
                assert payload.get('business_id') == 'account-one' or params.get('business_id') == ['account-one']
                if name == 'business/get':
                    data = {'username':'demo', 'display_name':'Demo'} if 'start_date' not in params else {'metrics':[{'date':'2026-01-01','video_views':12}]}
                elif name == 'business/video/list':
                    data = {'videos':[{'item_id':'987','caption':'organic'}],'has_more':True,'cursor':9007199254740997}
                elif name == 'business/comment/list':
                    data = {'comments':[{'comment_id':'321','text':'hello'}]}
                elif name == 'business/video/settings':
                    data = {'privacy_level_options':['PUBLIC_TO_EVERYONE','SELF_ONLY'],'comment_disabled':True}
                elif name in ('business/video/publish','business/photo/publish'):
                    assert payload['post_info']['disable_comment']
                    data = {'share_id':'fixture-task'}
                elif name == 'business/publish/status':
                    data = {'status':'PUBLISH_COMPLETE','post_ids':['987']}
                else:
                    assert name in ['business/comment/create','business/comment/reply/list','business/comment/reply/create','business/comment/like','business/comment/hide','business/comment/delete'],name
                    data = {'comments':[]} if name.endswith('list') else {}
            reply=json.dumps({'code':0,'data':data}).encode()
            self.send_response(200)
            self.send_header('Content-Type','application/json')
            self.send_header('Content-Length',str(len(reply)))
            self.end_headers()
            self.wfile.write(reply)
        do_GET = do_POST = dispatch

    server = ThreadingHTTPServer(('127.0.0.1',18129),Provider)
    threading.Thread(target=server.serve_forever,daemon=True).start()
    token, second = first['token'], other['token']
    app = {'app_id':'12345','secret':'ci-mock-secret','authorize_url':authorize}
    try:
        path = '/api/business/proxy'
        direct = {'mode':'direct'}
        for method, suffix, body in [('GET','',None),('PUT','',direct),('POST','/test',direct)]:
            assert request(path+suffix,method,body,token)[0] == 403
        sql(f"UPDATE users SET is_platform_admin=true WHERE id='{other['user']['id']}'")
        admin = request('/api/auth/login','POST',{'email':other['user']['email'],'password':'ci-only-password'})[1]['data']['token']
        sql(f"UPDATE users SET is_platform_admin=false WHERE id='{other['user']['id']}'")
        assert request(path,token=admin)[1]['data']['mode'] == 'default'
        assert request(path+'/test','POST',direct,admin)[0] == 200
        assert request(path,token=admin)[1]['data']['mode'] == 'default'
        assert request(path,'PUT',{'mode':'custom','url':'file:///invalid'},admin)[0] == 400
        custom = {'mode':'custom','url':'http://fixture-user:fixture-password@127.0.0.1:1234'}
        status, body = request(path,'PUT',custom,admin)
        assert status == 200 and body['data']['endpoint'] == 'http://127.0.0.1:1234' and 'fixture-' not in str(body)
        encrypted = sql("SELECT url_enc FROM business_proxy")
        assert len(encrypted) > 96 and 'fixture' not in encrypted
        assert request(path,'PUT',{'mode':'custom'},admin)[1]['data'] == body['data']
        assert request(path,'PUT',direct,admin)[1]['data']['mode'] == 'direct'
        assert request(path,'PUT',{'mode':'custom'},admin)[0] == 400
        assert request(path,'PUT',{'mode':'default'},admin)[1]['data']['mode'] == 'default'
        assert request('/api/business/app','PUT',app,token)[0] == 403
        subprocess.run(['target/debug/chuhaidaren-erp','--seed-business-app'],input=json.dumps(app),text=True,check=True)
        assert request('/api/business/accounts',token=token)[1]['data'] == {'configured':True,'accounts':[]}
        browser = http.client.HTTPConnection('127.0.0.1',8080,timeout=7)
        def start_flow():
            browser.request('POST','/api/business/authorize',headers={'Authorization':'Bearer '+token})
            response=browser.getresponse()
            cookie=response.getheader('Set-Cookie').split(';',1)[0]
            state=parse_qs(urlsplit(json.load(response)['data']['url']).query)['state'][0]
            return state,cookie
        def visit(state,cookie_header,code='fixture-code'):
            url='/auth/tiktok-business/callback/?'+urlencode({'state':state,'code':code})
            browser.request('GET',url,headers={'Cookie':cookie_header})
            response=browser.getresponse()
            response.read()
            return parse_qs(urlsplit(response.getheader('Location')).query)
        state,cookie=start_flow()
        second_state,second_cookie=start_flow()
        assert cookie.split('=')[0]!=second_cookie.split('=')[0]
        assert visit('bad',cookie)['reason']==['missing_state']
        assert visit(state,'')['reason']==['missing_browser']
        assert visit(state,second_cookie)['reason']==['missing_browser']
        wrong_binding=cookie.split('=')[0]+'='+second_cookie.split('=')[1]
        assert visit(state,wrong_binding)['reason']==['invalid_session']
        jar=cookie+'; '+second_cookie
        assert visit(state,jar)=={'business':['authorized']}
        assert visit(state,jar)['reason']==['invalid_session']
        expired,expired_cookie=start_flow()
        sql(f"UPDATE business_oauth_states SET expires_at=now()-interval '1 second' WHERE nonce='{expired}'")
        assert visit(expired,expired_cookie)['reason']==['invalid_session']
        assert visit(second_state,jar,'fixture-rejected')=={
            'business':['failed'],'reason':['provider_rejected'],'provider_code':['40131']}
        state,cookie=start_flow()
        assert visit(state,cookie,'fixture-network')['reason']==['provider_network']
        state,cookie=start_flow()
        assert visit(state,'__Host-erp_business='+cookie.split('=')[1])=={'business':['authorized']}
        browser.close()
        authorized=request('/api/business/accounts',token=token)[1]['data']['accounts']
        assert len(authorized)==1 and authorized[0]['profile']['username']=='demo' and 'account-token' not in str(authorized)
        id=authorized[0]['id']
        base='/api/business/accounts/'+id
        assert not request('/api/business/accounts',token=second)[1]['data']['accounts']
        for endpoint in ('videos','comments?video_id=987','privacy','insights'):
            assert request(base+'/'+endpoint,token=second)[0]==404
        sql(f"UPDATE business_accounts SET expires_at=now() WHERE id='{id}'")
        assert request(base+'/videos',token=token)[1]['data']['cursor']=='9007199254740997'
        assert calls.count('tt_user/oauth2/refresh_token')==1
        assert request(base+'/insights?days=7',token=token)[1]['data']['metrics'][0]['video_views']==12
        assert request(base+'/comments?video_id=987',token=token)[1]['data']['comments'][0]['comment_id']=='321'
        assert request(base+'/comments?video_id=987&comment_id=321',token=token)[0]==200
        for action in ('create','reply','like','unlike','hide','unhide','delete'):
            assert request(base+'/comments','POST',dict(video_id='987',comment_id='321',action=action,text='hello'),token)[0]==200
        for kind in ('photo','video'):
            job=str(uuid4())
            data=dict(id=job,kind=kind,urls=['https://example.test/asset'],caption='sample',draft=False,privacy_level='SELF_ONLY',brand=False,branded=False,ai=True,allow_comment=True)
            for _ in range(2):
                status,body=request(base+'/posts','POST',data,token)
                assert status==200 and body['data']['status']=='PROCESSING',body
            assert calls.count('business/'+kind+'/publish')==1
            assert request(base+'/posts/'+job+'/status','POST',token=token)[1]['data']['status']=='PUBLISH_COMPLETE'
        assert request('/api/business/originals/987',token=token)[1]['data']['url']=='https://example.test/asset'
        assert request('/api/business/originals/987',token=second)[1]['data']['url'] is None
        sql(f"UPDATE business_accounts SET scopes=ARRAY['video.list'] WHERE id='{id}'")
        assert request(base+'/comments','POST',dict(video_id='987',comment_id='321',action='like'),token)[0]==403
        assert request(base+'/posts','POST',data,token)[0]==403
        assert request(base,'DELETE',token=second)[0]==404
        assert request(base,'DELETE',token=token)[0]==200
        assert not request('/api/business/accounts',token=token)[1]['data']['accounts'][0]['ready']
        assert request(base+'/videos',token=token)[0]==400
    finally:
        server.shutdown()
        server.server_close()
