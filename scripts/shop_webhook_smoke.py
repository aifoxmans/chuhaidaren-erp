"""Real HTTP + PostgreSQL regressions; fake upstream, isolated CI database only."""
import hashlib
import hmac
import json
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit, parse_qs
from uuid import uuid4


def run(first, other, request, sql):
    app, shop = str(uuid4()), str(uuid4())
    tenant = first['tenant']['id']
    state = {'status': 'AWAITING_SHIPMENT', 'version': 200, 'fail': False, 'calls': [], 'subscriptions': [
        {'event_type': 'RETURN_STATUS_CHANGE', 'address': 'https://existing.example.test/hook'}]}
    class Upstream(BaseHTTPRequestHandler):
        def log_message(self, *_): pass
        def do_GET(self): self.handle_api()
        def do_POST(self): self.handle_api()
        def do_PUT(self): self.handle_api()
        def handle_api(self):
            url = urlsplit(self.path)
            q = parse_qs(url.query)
            body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))) or b'{}')
            state['calls'].append((self.command, url.path, q, body))
            if state['fail']:
                result = {'code': 500, 'message': 'fixture temporary failure'}
            elif url.path == '/event/202309/webhooks':
                if self.command == 'PUT': state['subscriptions'].append(body)
                result = {'code': 0, 'data': {'webhooks': state['subscriptions']}}
            elif url.path == '/order/202309/orders':
                assert q.get('ids') == ['101']
                result = {'code': 0, 'data': {'orders': [{'id': '101', 'status': state['status'],
                    'update_time': state['version'], 'create_time': 50,
                    'payment': {'total_amount': '12.5', 'currency': 'USD'},
                    'line_items': [{'product_id': '201', 'sku_id': '301', 'product_name': 'current'}]}]}}
            elif url.path == '/product/202309/products/201':
                result = {'code': 0, 'data': {'id': '201', 'status': 'SELLER_DEACTIVATED',
                    'title': 'Latest product', 'update_time': 300, 'skus': [
                        {'id': '301', 'inventory': [{'quantity': 7}], 'price': {'currency': 'USD', 'tax_exclusive_price': '12.5'}}]}}
            elif url.path == '/order/202309/orders/search':
                assert 'update_time_ge' in body and 'create_time_from' not in body
                assert q.get('sort_field') == ['update_time'] and q.get('sort_order') == ['ASC']
                result = {'code': 0, 'data': {'orders': []}}
            elif url.path.endswith('/products/search'):
                result = {'code': 0, 'data': {'products': []}}
            elif url.path.endswith('/activities/search'):
                result = {'code': 0, 'data': {'activities': []}}
            else:
                result = {'code': 400, 'message': 'unexpected path'}
            data = json.dumps(result).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    server = ThreadingHTTPServer(('127.0.0.1', 18133), Upstream)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    sql(f"""INSERT INTO platform_apps(id,platform_id,region,app_key,app_secret,service_id,api_base_url)
        SELECT '{app}',id,'US','ci-webhook','ci-webhook-secret','ci','http://127.0.0.1:18133'
        FROM platforms WHERE code='tiktok_shop';
        INSERT INTO shops(id,tenant_id,platform_id,platform_app_id,shop_id_external,shop_cipher,status,last_order_sync_at,last_product_sync_at)
        SELECT '{shop}','{tenant}',platform_id,id,'901','ci-cipher','authorized',now(),now() FROM platform_apps WHERE id='{app}';
        INSERT INTO shop_tokens(shop_id,access_token,refresh_token,access_token_expires_at,refresh_token_expires_at)
        VALUES('{shop}','fixture-access','fixture-refresh',now()+interval '2 days',now()+interval '30 days');""")

    def send(notification, kind='orders', version=100, signature=True, external_shop='901'):
        payload = {'type': 1 if kind == 'orders' else 16, 'tts_notification_id': str(notification),
                   'shop_id': external_shop, 'data': {'order_id' if kind == 'orders' else 'product_id': '101' if kind == 'orders' else '201', 'update_time': version}}
        raw = json.dumps(payload).encode()
        digest = hmac.new(b'ci-webhook-secret', b'ci-webhook' + raw, hashlib.sha256).hexdigest()
        req = urllib.request.Request('http://127.0.0.1:8080/webhooks/tiktok', data=raw,
            headers={'Content-Type': 'application/json', 'Authorization': digest if signature else 'invalid'})
        try: response = urllib.request.urlopen(req, timeout=5)
        except urllib.error.HTTPError as error: response = error
        response.read()
        return response.status

    def wait_for(check, seconds=20):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            if check(): return
            time.sleep(.25)
        raise AssertionError('webhook condition not met')

    def job_status(notification):
        return sql(f"SELECT j.status FROM sync_jobs j JOIN webhook_events w ON w.sync_job_id=j.id WHERE w.shop_id='{shop}' AND w.delivery_key='notification:{notification}'")

    try:
        assert send(1, signature=False) == 401
        assert sql(f"SELECT count(*) FROM sync_jobs WHERE shop_id='{shop}'") == '0'
        started = time.monotonic()
        assert send(1) == 200
        assert time.monotonic() - started < 3
        assert send(1) == 200
        wait_for(lambda: job_status(1) == 'succeeded')
        assert sql(f"SELECT count(*) FROM sync_jobs WHERE shop_id='{shop}' AND target_id='101'") == '1'
        assert sql(f"SELECT status FROM orders WHERE shop_id='{shop}'") == 'AWAITING_SHIPMENT'
        assert sql(f"SELECT last_order_sync_at<synced_at FROM shops s JOIN orders o ON o.shop_id=s.id WHERE s.id='{shop}'") == 't'
        # Out-of-order upstream snapshots cannot regress either the header or items.
        state.update(status='UNPAID', version=150)
        assert send(2, version=100) == 200
        wait_for(lambda: job_status(2) == 'succeeded')
        assert sql(f"SELECT status FROM orders WHERE shop_id='{shop}'") == 'AWAITING_SHIPMENT'
        assert sql(f"SELECT count(*) FROM order_items i JOIN orders o ON o.id=i.order_id WHERE o.shop_id='{shop}'") == '1'
        assert send(3, kind='products') == 200
        wait_for(lambda: job_status(3) == 'succeeded')
        assert sql(f"SELECT raw_payload->>'status' FROM products WHERE shop_id='{shop}'") == 'SELLER_DEACTIVATED'
        assert sql(f"SELECT stock_total FROM products WHERE shop_id='{shop}'") == '7'
        assert not any(c[1].endswith('/search') for c in state['calls'])
        # Known app but another shop cannot update this tenant's records.
        assert send(4, external_shop='999') == 200
        assert sql("SELECT count(*) FROM webhook_events WHERE delivery_key='notification:4' AND shop_id IS NOT NULL") == '0'
        assert request('/api/orders', token=other['token'])[1]['data']['items'] == []
        # Failed GET stays pending/unprocessed and recovers without a new webhook.
        state['fail'] = True
        assert send(5) == 200
        wait_for(lambda: sql(f"SELECT attempts FROM sync_jobs WHERE shop_id='{shop}' AND target_id='101' ORDER BY created_at DESC LIMIT 1") == '1')
        wait_for(lambda: job_status(5) == 'pending')
        assert sql("SELECT processed FROM webhook_events WHERE delivery_key='notification:5'") == 'f'
        state.update(fail=False, status='CANCELLED', version=400)
        sql(f"UPDATE sync_jobs SET next_attempt_at=now() WHERE shop_id='{shop}' AND status='pending'")
        wait_for(lambda: job_status(5) == 'succeeded')
        assert sql(f"SELECT status FROM orders WHERE shop_id='{shop}'") == 'CANCELLED'
        assert sql("SELECT processed FROM webhook_events WHERE delivery_key='notification:5'") == 't'
        # Exhaustion is visible and does not spin forever.
        state['fail'] = True
        assert send(7) == 200
        wait_for(lambda: sql("SELECT j.attempts FROM sync_jobs j JOIN webhook_events w ON w.sync_job_id=j.id WHERE w.delivery_key='notification:7'") == '1')
        wait_for(lambda: job_status(7) == 'pending')
        sql("UPDATE sync_jobs SET attempts=4,next_attempt_at=now() WHERE id=(SELECT sync_job_id FROM webhook_events WHERE delivery_key='notification:7')")
        wait_for(lambda: job_status(7) == 'failed')
        assert sql("SELECT processed FROM webhook_events WHERE delivery_key='notification:7'") == 'f'
        state['fail'] = False
        # Simulate a worker restart while a GET was in progress: lease is reclaimed.
        assert send(8) == 200
        sql("UPDATE sync_jobs SET status='running',started_at=now()-interval '4 minutes',attempts=1 WHERE id=(SELECT sync_job_id FROM webhook_events WHERE delivery_key='notification:8')")
        wait_for(lambda: job_status(8) == 'succeeded')
        # Queue persistence failure must reject the delivery; redelivery then works.
        sql("CREATE FUNCTION ci_reject_webhook() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture queue unavailable'; END $$; CREATE TRIGGER ci_reject_webhook BEFORE INSERT ON sync_jobs FOR EACH ROW EXECUTE FUNCTION ci_reject_webhook();")
        try: assert send(6) == 500
        finally: sql('DROP TRIGGER ci_reject_webhook ON sync_jobs; DROP FUNCTION ci_reject_webhook();')
        assert sql("SELECT count(*) FROM webhook_events WHERE delivery_key='notification:6'") == '0'
        assert send(6) == 200
        wait_for(lambda: job_status(6) == 'succeeded')
        # Subscription checker adds only missing topics; preserves another app's callback.
        wait_for(lambda: sql(f"SELECT webhook_status FROM shops WHERE id='{shop}'") == 'conflict', seconds=70)
        assert next(s for s in state['subscriptions'] if s['event_type']=='RETURN_STATUS_CHANGE')['address']=='https://existing.example.test/hook'
        assert any(s['event_type']=='PRODUCT_STATUS_CHANGE' for s in state['subscriptions'])
        # Production incident: abandoned full scans blocked the scheduler for weeks.
        abandoned = [str(uuid4()), str(uuid4())]
        for job, kind in zip(abandoned, ('products', 'orders')):
            sql(f"INSERT INTO sync_jobs(id,tenant_id,shop_id,kind,status,started_at) VALUES('{job}','{tenant}','{shop}','{kind}','running',now()-interval '2 days')")
        wait_for(lambda: all(sql(f"SELECT status FROM sync_jobs WHERE id='{job}'") == 'failed' for job in abandoned), seconds=25)
        result = request(f'/api/shops/{shop}/sync/orders', 'POST', {}, first['token'])
        assert result[0] == 200
        full_job = result[1]['data']['job_id']
        sql(f"INSERT INTO webhook_events(platform_app_id,tenant_id,shop_id,sync_job_id,payload,signature_valid) VALUES('{app}','{tenant}','{shop}','{full_job}','{{}}',true)")
        wait_for(lambda: sql(f"SELECT status FROM sync_jobs WHERE id='{full_job}'") == 'succeeded', seconds=25)
        assert sql(f"SELECT processed FROM webhook_events WHERE sync_job_id='{full_job}'") == 't'
        assert any(c[1].endswith('/orders/search') for c in state['calls'])
        print('Shop webhook checks passed: targeted detail, signature, duplicate, tenant, stale snapshot, retry/exhaustion, restart, durable ACK, subscriptions, incremental cursor')
    finally:
        sql(f"UPDATE platform_apps SET status='disabled' WHERE id='{app}'")
        server.shutdown()
