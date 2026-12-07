"""S3 Center index and signed upstream fixtures for the isolated ERP test database."""
import json
import subprocess
import threading
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from uuid import uuid4


@contextmanager
def storage(request, sql, user, tenant_token):
    sessions, objects, bodies = {}, {}, {}
    sign_reads = []
    key = 'test-erp-scope'
    class Handler(BaseHTTPRequestHandler):
        def log_message(self,*_):
            pass

        def reply(self, status, result=None):
            self.send_response(status)
            self.end_headers()
            if result is not None:
                self.wfile.write(result if isinstance(result,bytes) else json.dumps(result).encode())

        def signed(self, method, sid):
            return dict(method=method,url=base+'/upstream/'+sid,expires_at='2099-01-01T00:00:00Z',
                        headers={'X-Test-Signature':['isolated']})

        def do_POST(self):
            assert self.headers['Authorization']=='Bearer '+key
            raw=self.rfile.read(int(self.headers.get('Content-Length',0)))
            body=json.loads(raw) if raw else {}
            if self.path=='/v1/uploads':
                idem=self.headers['Idempotency-Key']
                assert idem and body['bucket']=='assets' and body['key'].startswith('erp-ci/')
                obj=sessions.setdefault(idem,{**body,'id':'du_'+uuid4().hex,'status':'url_issued'})
                if obj['status']!='url_issued':return self.reply(409,{})
                return self.reply(201,dict(id=obj['id'],status=obj['status'],declared_bytes=obj['size'],upload=self.signed('PUT',obj['id'])))
            if self.path.endswith('/complete'):
                sid=self.path.split('/')[3]
                obj=next(o for o in sessions.values() if o['id']==sid)
                assert len(bodies[sid])==obj['size']
                obj['status']='committed'
                objects[obj['key']]=obj
                if not obj.get('retried'):
                    obj['retried']=True
                    return self.reply(503,{})  # Commit succeeded, but the first acknowledgement was lost.
                return self.reply(200,dict(status='committed',logical_key=obj['bucket']+'/'+obj['key'],declared_bytes=obj['size']))
            if self.path=='/v1/objects/presign':
                obj=objects.get(body['key'])
                if not obj:return self.reply(404,{})
                sign_reads.append(body['key'])
                return self.reply(200,dict(bucket=obj['bucket'],key=obj['key'],size_bytes=obj['size'],request=self.signed(body['method'],obj['id'])))
            if self.path=='/v1/objects/delete':
                del bodies[objects.pop(body['key'])['id']]
                return self.reply(204)
            self.reply(404,{})

        def assert_upstream(self):
            assert self.path.startswith('/upstream/') and self.headers['X-Test-Signature']=='isolated'
            assert 'Authorization' not in self.headers
            return self.path.rsplit('/',1)[1]

        def do_PUT(self):
            bodies[self.assert_upstream()]=self.rfile.read(int(self.headers['Content-Length']))
            self.reply(200)

        def do_GET(self):
            body=bodies[self.assert_upstream()]
            if self.headers.get('Range')=='bytes=4-7':
                self.send_response(206)
                self.send_header('Content-Range',f'bytes 4-7/{len(body)}')
                self.send_header('Content-Length','4')
                self.end_headers()
                self.wfile.write(body[4:8])
            else: self.reply(200,body)

        def do_HEAD(self):
            self.reply(200 if self.assert_upstream() in bodies else 404)

    server=ThreadingHTTPServer(('127.0.0.1',0),Handler)
    base='http://127.0.0.1:'+str(server.server_port)
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try:
        sql(f"UPDATE users SET is_platform_admin=true WHERE id='{user['id']}'")
        admin=request('/api/auth/login','POST',{'email':user['email'],'password':'ci-only-password'})[1]['data']['token']
        sql(f"UPDATE users SET is_platform_admin=false WHERE id='{user['id']}'")
        path='/api/platform-storage'
        config=dict(api_base=base,bucket='assets',prefix='erp-ci/',token=key)
        for suffix,method,body in [('', 'GET', None),('', 'PUT',config),('/test','POST',config),('/migration','GET',None)]:
            assert request(path+suffix,method,body,tenant_token)[0]==403
        assert request(path+'/test','POST',config,admin)[0]==200 and not bodies
        assert not request(path,token=admin)[1]['data']['configured']
        status,result=request(path,'PUT',config,admin)
        assert status==200 and key not in str(result) and key not in sql('SELECT token_enc FROM media_store_settings')
        assert request(path,'PUT',{**config,'token':''},admin)[0]==200
        assert request(path,'PUT',{**config,'token':'','api_base':'https://other.example'},admin)[0]==400
        yield
        assert sql("SELECT count(*) FROM content_video_media WHERE media IS NOT NULL OR object_id IS NULL")=='0'
        assert sql("SELECT count(*) FROM studio_video_assets WHERE media IS NOT NULL OR object_id IS NULL")=='0'
        assert sql("SELECT count(*) FROM media_objects WHERE committed")!='0' and sign_reads
        # Model a record from before migration, preserving its original URL and content.
        row=sql("SELECT post_id,m.object_key FROM content_video_media v JOIN media_objects m ON m.id=v.object_id LIMIT 1").split('|')
        blob=bodies[objects[row[1]]['id']]
        sql(f"UPDATE content_video_media SET object_id=NULL,media=decode('{blob.hex()}','hex') WHERE post_id='{row[0]}'")
        assert request(path+'/migration',token=admin)[1]['data']['videos']==1
        sid=objects[row[1]]['id']
        bodies[sid]=bytes([blob[0]^1])+blob[1:]
        assert subprocess.run(['target/debug/chuhaidaren-erp','--migrate-s3-media']).returncode!=0
        assert sql(f"SELECT (media IS NOT NULL AND object_id IS NULL) FROM content_video_media WHERE post_id='{row[0]}'")=='t'
        bodies[sid]=blob
        sql(f"UPDATE content_video_media SET retry_after=NULL WHERE post_id='{row[0]}'")
        subprocess.run(['target/debug/chuhaidaren-erp','--migrate-s3-media'],check=True)
        assert sql(f"SELECT (media IS NULL AND object_id IS NOT NULL) FROM content_video_media WHERE post_id='{row[0]}'")=='t'
    finally:
        server.shutdown()
        server.server_close()
