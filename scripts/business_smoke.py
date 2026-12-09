"""Exercise account-holder OAuth and tenant operations against a loopback-only provider in CI."""
import http.client
import json
import os
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlencode, urlsplit
from uuid import uuid4


def run(first, other, request, sql):
    if os.getenv('ERP_BUSINESS_SMOKE') != '1':
        return
    scope = 'user.info.basic,user.info.username,user.info.stats,user.insights,video.list,video.insights,comment.list,comment.list.manage,video.publish,video.upload'
    calls = []
    proxied = []
    local_proxy = {'mode':'custom','url':'http://127.0.0.1:18129'}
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
            if url.scheme:
                assert url.hostname=='127.0.0.1' and url.port==18129
                proxied.append(name)
            if url.path in ('/api/v2/token/get','/authorization/202309/shops'):
                if url.path.endswith('token/get'):
                    assert params['app_secret']==['ci-shop-secret']
                    data=dict(access_token='allowed-shop-token',refresh_token='fixture-refresh',
                              access_token_expire_in=int(time.time())+86400,refresh_token_expire_in=int(time.time())+172800)
                else:
                    data={'shops':[{'id':'allow','name':'Allowed','cipher':'test-a'},{'id':'deny','name':'Excluded','cipher':'test-b'}]}
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps({'code':0,'data':data}).encode())
                return
            if url.path == '/affiliate_seller/202508/open_collaborations/creator_content_details':
                assert params['product_id']==['987'] and params['page_size']==['20'] and params['shop_cipher']==['test-a']
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'{"code":0,"data":{"creator_content_details":[{"video_count":7}]}}')
                return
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
            elif name.startswith(('discovery/', 'gmv_max/', 'open_api/v2.0/symphony/')):
                assert self.command == 'GET'
                if name.startswith('discovery/cml/'):
                    assert self.headers['Access-Token']=='account-token' and params['business_id']==['account-one']
                    if name.endswith('video_list'):
                        assert params['commercial_music_id']==['6789'] and 'date_range' not in params
                elif name.startswith('open_api/v2.0/'):
                    assert name=='open_api/v2.0/symphony/trend/top_ad/get' and params['tto_id']==['123']
                    assert self.headers['Access-Token']=='test-tto'
                else:
                    assert self.headers['Access-Token']=='test-advertiser' and params['advertiser_id']==['123']
                    if name=='discovery/video_list':
                        assert json.loads(params['hashtag_ids'][0])==['6789'] and params['discovery_type']==['HASHTAG']
                    if name=='gmv_max/video/get':
                        assert params['store_id']==['100'] and params['store_authorized_bc_id']==['200']
                        assert params.get('need_auth_code_video')==['true'] or 'identity_list' in params
                data={'reached':name}
            else:
                assert self.headers['Access-Token'] == 'account-token'
                assert payload.get('business_id') == 'account-one' or params.get('business_id') == ['account-one']
                if name == 'business/get':
                    data = {'username':'demo', 'display_name':'Demo'} if 'start_date' not in params else {'metrics':[{'date':'2026-01-01','video_views':12}]}
                elif name == 'business/video/list':
                    data = {'videos':[{'item_id':'987','caption':'organic','thumbnail_url':'https://p16-common-sign.tiktokcdn-us.com/cover.jpg'}],'has_more':True,'cursor':9007199254740997}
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
        status, failure = request(path+'/test','POST',{'mode':'custom'},admin)
        assert status == 502 and '连接被拒绝' in failure['msg'] and 'fixture-' not in str(failure)
        assert request(path,'PUT',direct,admin)[1]['data']['mode'] == 'direct'
        assert request(path,'PUT',{'mode':'custom'},admin)[0] == 400
        assert request(path,'PUT',{'mode':'default'},admin)[1]['data']['mode'] == 'default'
        assert request('/api/business/app','PUT',app,token)[0] == 403
        subprocess.run(['target/debug/chuhaidaren-erp','--seed-business-app'],input=json.dumps(app),text=True,check=True)
        tenant, other_tenant = first['tenant']['id'], other['tenant']['id']
        registry=request('/api/business/accounts',token=token)[1]['data']
        assert registry['configured'] and registry['accounts']==[] and registry['apps'][0]['app_id']=='12345'
        second_app={**app,'app_id':'54321','name':'Restricted','allowed_tenants':[other_tenant]}
        assert request('/api/business/app','POST',second_app,admin)[0]==200
        assert request('/api/business/app','POST',second_app,admin)[0]==400
        assert request('/api/business/app','GET',token=token)[0]==403
        assert len(request('/api/business/accounts',token=second)[1]['data']['apps'])==2
        assert request('/api/business/authorize?app_id=54321','POST',token=token)[0]==403
        assert request('/api/business/authorize','POST',token=second)[0]==400
        assert request('/api/business/authorize?app_id=54321','POST',token=second)[0]==200
        assert request('/api/business/app','PUT',{**second_app,'enabled':False,'secret':''},admin)[0]==200
        assert request('/api/business/authorize?app_id=54321','POST',token=second)[0]==403
        shop_config=dict(platform_code='tiktok_shop',name='Private shop',region='US',app_key='ci-shop',app_secret='ci-shop-secret',
            service_id='123',api_base_url='https://open-api.tiktokglobalshop.com',auth_base_url='https://auth.tiktok-shops.com',
            redirect_url='https://erp.kuaxixing.com/auth/tiktok/callback',allowed_shops=[{'tenant_id':tenant,'shop_id':'allow'}])
        assert request('/api/platform-apps','POST',shop_config,token)[0]==403
        status, created=request('/api/platform-apps','POST',shop_config,admin)
        assert status==200,created
        shop_app=created['data']['id']
        assert request('/api/platform-apps/'+shop_app,'PUT',{**shop_config,'app_secret':'','proxy':local_proxy},admin)[0]==200
        assert 'ci-shop-secret' not in str(request('/api/platform-apps',token=admin)[1])
        def options(t,kind='seller'):
            return [a['id'] for a in request('/api/shops/tiktok/apps?kind='+kind,token=t)[1]['data']]
        assert shop_app in options(token) and shop_app not in options(second) and shop_app not in options(token,'creator')
        pick={'platform_app_id':shop_app}
        assert request('/api/shops/tiktok/authorize-url','POST',pick,second)[0]==403
        assert request('/api/creators/tiktok/authorize-url','POST',pick,token)[0]==403
        # Use the local provider to return both an allowed and an unrelated shop in one grant.
        sql(f"UPDATE platform_apps SET api_base_url='http://127.0.0.1:18129',auth_base_url='http://127.0.0.1:18129' WHERE id='{shop_app}'")
        seller_url=request('/api/shops/tiktok/authorize-url','POST',pick,token)[1]['data']['url']
        seller_state=parse_qs(urlsplit(seller_url).query)['state'][0]
        seller=http.client.HTTPConnection('127.0.0.1',8080,timeout=7)
        def seller_callback():
            seller.request('GET','/auth/tiktok/callback?'+urlencode({'state':seller_state,'code':'fixture-seller-code'}))
            response=seller.getresponse()
            response.read()
            return response.getheader('Location')
        assert seller_callback()=='/shops?authorized=1'
        assert 'api/v2/token/get' in proxied and 'authorization/202309/shops' in proxied
        assert seller_callback()=='/shops?authorized=0'
        seller.close()
        assert sql(f"SELECT shop_id_external FROM shops WHERE platform_app_id='{shop_app}'")=='allow'
        assert sql(f"SELECT count(*) FROM eligible_app_shops WHERE platform_app_id='{shop_app}'")=='1'
        allowed_id=sql(f"SELECT id FROM shops WHERE platform_app_id='{shop_app}'")
        affiliate='/api/references/collaborations?'+urlencode(dict(shop_id=allowed_id,product_id='987'))
        assert request(affiliate,token=second)[0]==404
        assert request(affiliate,token=token)[1]['data']['creator_content_details'][0]['video_count']==7
        assert request('/api/platform-apps/'+shop_app,'PUT',{**shop_config,'app_secret':'','allowed_shops':[],'allowed_tenants':[other_tenant]},admin)[0]==200
        assert shop_app not in options(token) and shop_app in options(second)
        assert sql(f"SELECT count(*) FROM eligible_app_shops WHERE platform_app_id='{shop_app}'")=='0'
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
        restricted={**app,'secret':'','allowed_tenants':[other_tenant],'proxy':local_proxy}
        assert request('/api/business/app','PUT',restricted,admin)[0]==200
        assert visit(state,cookie)['reason']==['app_config']
        assert request('/api/business/app','PUT',{**restricted,'allowed_tenants':[tenant]},admin)[0]==200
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
        resolver='/api/references/resolve-video'
        player={'url':'https://www.tiktok.com/player/v1/7713404436013518093'}
        settings='/api/references/resolver/accounts/'+tenant
        assert request(resolver,'POST',player)[0]==401
        assert request(resolver,'POST',{'url':'https://example.com/video'},token)[0]==400
        assert request(settings,token=token)[0]==403
        login={'mobile':'12345678901','password':'ci-only'}
        assert request(settings,'PUT',login,token)[0]==403
        assert request(settings,'PUT',login,admin)[0]==200
        assert request(settings,token=admin)[1]['data']=={'configured':True}
        assert request(resolver,'POST',player,second)[1]['data']=={'url':None}
        assert request(settings,'DELETE',token=admin)[0]==200
        assert request(resolver,'POST',player,token)[1]['data']=={'url':None}
        refs='/api/references/connections'
        for kind in ('advertiser','tto'):
            credential=dict(tenant_id=tenant,app_id='12345',kind=kind,external_id='123',token='test-'+kind)
            assert request(refs,'PUT',credential,token)[0]==403
            assert request(refs,'PUT',credential,admin)[0]==200
        saved=request(refs,token=token)[1]['data']
        assert len(saved)==2 and 'test-advertiser' not in str(saved) and request(refs,token=second)[1]['data']==[]
        assert request(refs+'?tenant_id='+tenant,token=second)[0]==403
        grants={r['kind']:r['id'] for r in saved}
        for src,args in [
            ('hashtags',{}),('hashtags',{'topic':'6789'}),('music',{}),('music',{'topic':'6789'}),
            ('gmv-stores',{}),('gmv-identities',{'store':'100','bc':'200'}),
            ('gmv',{'store':'100','bc':'200'}),('gmv',{'store':'100','bc':'200','identity':json.dumps({'identity_type':'TT_USER','identity_id':'456'})}),('ads',{})]:
            params={'account':id} if src=='music' else {'connection':grants['tto' if src=='ads' else 'advertiser']}
            route='/api/references/business/'+src+'?'+urlencode({**params,**args})
            assert request(route,token=second)[0] in (403,404)
            status,res=request(route,token=token)
            assert status==200 and res['data']['reached'],(src,res)
        assert request('/api/references/business/ads?connection='+grants['advertiser'],token=token)[0]==403
        assert not request('/api/business/accounts',token=second)[1]['data']['accounts']
        for endpoint in ('videos','comments?video_id=987','privacy','insights'):
            assert request(base+'/'+endpoint,token=second)[0]==404
        sql(f"UPDATE business_accounts SET expires_at=now() WHERE id='{id}'")
        listed=request(base+'/videos',token=token)[1]['data']
        assert listed['cursor']=='9007199254740997'
        cover_path=listed['videos'][0]['poster_url']
        assert cover_path.startswith('/api/business/video-cover/') and 'tiktokcdn' not in cover_path
        assert calls.count('tt_user/oauth2/refresh_token')==1
        assert {'tt_user/oauth2/token','tt_user/oauth2/refresh_token','business/video/list'}<=set(proxied)
        assert request('/api/business/app','PUT',restricted,admin)[0]==200
        assert request(refs,token=token)[1]['data']==[]
        assert request('/api/references/business/ads?connection='+grants['tto'],token=token)[0]==403
        assert not request('/api/business/accounts',token=token)[1]['data']['accounts'][0]['ready']
        assert request(base+'/videos',token=token)[0]==404
        assert request(cover_path)[0]==404
        assert request(base+'/avatar',token=token)[0]==404
        assert request('/api/business/app','PUT',{**restricted,'allowed_tenants':[tenant],'proxy':{'mode':'direct'}},admin)[0]==200
        used=len(proxied)
        assert request(base+'/insights?days=7',token=token)[1]['data']['metrics'][0]['video_views']==12
        assert len(proxied)==used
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
        removal=base+'/record'
        assert request(removal,'DELETE',token=token)[0]==409
        assert request(removal,'DELETE',token=second)[0]==404
        assert request(base,'DELETE',token=second)[0]==404
        assert request(base,'DELETE',token=token)[0]==200
        assert not request('/api/business/accounts',token=token)[1]['data']['accounts'][0]['ready']
        assert request(base+'/videos',token=token)[0]==400
        assert request('/api/business/accounts',token=token)[1]['data']['accounts'][0]['disconnected']
        for _ in range(2):
            assert request(removal,'DELETE',token=token)[0]==200
        assert not request('/api/business/accounts',token=token)[1]['data']['accounts']
        assert request(base+'/videos',token=token)[0]==404
        assert sql(f"SELECT count(*) FROM business_posts WHERE account_id='{id}'")=='2'
        state,cookie=start_flow()
        assert visit(state,cookie)=={'business':['authorized']}
        restored=request('/api/business/accounts',token=token)[1]['data']['accounts'][0]
        assert restored['id']==id and restored['ready'] and not restored['disconnected']
        assert len(request(base+'/posts',token=token)[1]['data'])==2

        # An archived photo can be queued and later published without a Shop association.
        photo_id=str(uuid4())
        sql(f"""INSERT INTO content_posts(id,tenant_id,kind,status,payload) VALUES
            ('{photo_id}','{tenant}','photo','draft','{{"image_urls":["https://example.test/organic.jpg"]}}')""")
        plan={'request_id':str(uuid4()),'intent':'queue','source':'post','material_id':photo_id,'flow':'traffic',
              'caption':'Traffic library fixture','options':{'privacy_level':'SELF_ONLY','title':'Fixture'}}
        prior=calls.count('business/photo/publish')
        assert request('/api/content/plans','POST',plan,second)[0]==404
        assert request('/api/content/plans','POST',{**plan,'flow':'shoppable'},token)[0]==400
        assert request('/api/content/plans','POST',plan,token)[1]['data']['status']=='pending_publish'
        assert calls.count('business/photo/publish')==prior
        assert any(w['id']==photo_id for w in request('/api/assets/works?usage=used',token=token)[1]['data']['items'])
        action='/api/content/studio/'+plan['request_id']+'/action'
        assert request(action,'POST',{'action':'precheck','business_account_id':id},token)[0]==400
        assert request(action,'POST',{'action':'publish','business_account_id':id},token)[0]==200
        assert request(action,'POST',{'action':'publish','business_account_id':id},token)[0]==400
        assert request(base+'/posts/'+plan['request_id']+'/status','POST',token=token)[1]['data']['status']=='PUBLISH_COMPLETE'
        assert sql(f"SELECT status FROM content_posts WHERE id='{plan['request_id']}'")=='success'
        direct={**plan,'request_id':str(uuid4()),'intent':'publish','business_account_id':id}
        for _ in range(2):
            assert request('/api/content/plans','POST',direct,token)[1]['data']['status']=='processing'
        assert calls.count('business/photo/publish')==prior+2

    finally:
        server.shutdown()
        server.server_close()
