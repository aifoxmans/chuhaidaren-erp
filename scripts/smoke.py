"""CI-only HTTP/workflow checks against the isolated erp_test database."""
import json
import os
import subprocess
import time
import urllib.error
import urllib.request
from urllib.parse import urlparse
from uuid import uuid4

BASE = "http://127.0.0.1:8080"
database = os.environ["DATABASE_URL"]
parsed = urlparse(database)
assert parsed.hostname in ("localhost", "127.0.0.1") and parsed.path == "/erp_test", "Use an isolated erp_test database"


def request(path, method="GET", data=None, token=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(BASE + path, method=method, headers=headers,
                                 data=json.dumps(data).encode() if data is not None else None)
    try:
        response = urllib.request.urlopen(req, timeout=10)
    except urllib.error.HTTPError as error:
        response = error
    body = response.read().decode()
    try:
        body = json.loads(body)
    except ValueError:
        pass
    return response.status, body


for attempt in range(40):
    try:
        if request("/health")[0] == 200:
            break
    except OSError:
        pass
    time.sleep(0.5)
else:
    raise AssertionError("API did not become healthy")

with urllib.request.urlopen(BASE + '/trending', timeout=5) as document:
    assert document.headers.get('Cache-Control') == 'no-cache' and b'/assets/' in document.read()

for path in ("/shops", "/creators", "/products", "/optimizer", "/opportunities", "/orders", "/trending", "/content-ops", "/assets"):
    status, body = request(path)
    assert status == 200 and 'id="root"' in body, (path, status)
assert request("/api/shops")[0] == 401

accounts = []
for index in range(2):
    suffix = uuid4().hex
    status, body = request("/api/auth/register", "POST", {
        "tenant_name": f"CI-{index}-{suffix}", "email": f"{suffix}@example.test", "password": "ci-only-password"
    })
    assert status == 200 and body["code"] == 0
    accounts.append(body["data"])

first, other = accounts
product, sku = str(uuid4()), str(uuid4())
tenant = str(first["tenant"]["id"])


def sql(statement):
    return subprocess.run(["psql", database, "-v", "ON_ERROR_STOP=1", "-Atc", statement],
                          check=True, capture_output=True, text=True).stdout.strip()


from remix_smoke import run as run_remix_checks
run_remix_checks(tenant, sql)

from shop_webhook_smoke import run as run_shop_webhook_checks
run_shop_webhook_checks(first, other, request, sql)


sql(f"INSERT INTO products (id, tenant_id, title) VALUES ('{product}', '{tenant}', 'CI product');"
    f"INSERT INTO product_skus (id, product_id, price_sale, stock) VALUES ('{sku}', '{product}', 10, 5);")
token = first["token"]
manual_id=str(uuid4())
sql(f"INSERT INTO products(id,tenant_id,title,desc_html) VALUES('{manual_id}','{tenant}','Manual','<h2>Old</h2>')")
manual_path=f'/api/products/{manual_id}/optimize/records'
manual_body={'title':'Manual review','description':'<h2>New</h2><ul><li>Detail</li></ul>','original_title':'Manual','original_description':'<h2>Old</h2>'}
assert request(manual_path,'POST',manual_body,other['token'])[0]==404
assert request(manual_path,'POST',{**manual_body,'original_title':'Outdated'},token)[0]==400
manual_record=request(manual_path,'POST',manual_body,token)[1]['data']['id']
assert request(f'/api/products/{manual_id}',token=token)[1]['data']['desc_html']=='<h2>Old</h2>'
saved=next(r for r in request(manual_path,token=token)[1]['data']['items'] if r['id']==manual_record)
assert saved['after']['description']==manual_body['description']
from potential_smoke import run as run_potential_checks
run_potential_checks(first, other, request, sql)
from business_smoke import run as run_business_checks
run_business_checks(first, other, request, sql)
assert request(f"/api/products/{product}", token=other["token"])[0] == 404
assert request(f"/api/products/{product}/status", "PATCH", {"status": "pending_publish"}, token)[0] == 200
assert request(f"/api/products/{product}/status", "PATCH", {"status": "site_product"}, token)[0] == 400
assert request(f"/api/products/{product}/publish", "POST", {}, token)[0] == 400
assert request(f"/api/products/{product}", token=token)[1]["data"]["status"] == "pending_publish"
assert request(f"/api/products/{product}/edit", "POST", {"skus": [{"sku_id": sku, "stock": -1}]}, token)[0] == 400
assert request(f"/api/products/{product}/edit", "POST", {"skus": [{"sku_id": sku, "stock": 0, "price": 0}]}, token)[0] == 200
assert request(f"/api/products/{product}", token=token)[1]["data"]["stock_total"] == 0
assert request(f"/api/products/{product}/edit", "POST", {"title": " "}, token)[0] == 400
assert request(f"/api/products/{product}/edit", "POST", {"package": {"weight_value": "-1"}}, token)[0] == 400
assert request(f"/api/products/{product}/edit", "POST", {"attributes": [{"id": "color", "name": "Color", "values": [{"name": "blue"}]}]}, token)[0] == 200
assert request(f"/api/products/{product}/edit", "POST", {"package": {"weight_value": "12", "weight_unit": "GRAM"}}, token)[0] == 200
assert request(f"/api/products/{product}/edit", "POST", {"compliance": {"is_dangerous_good": False}}, token)[0] == 200
raw = request(f"/api/products/{product}", token=token)[1]["data"]["raw_payload"]
assert raw['product_attributes'][0]['values'][0]['name'] == 'blue'
assert raw['package_weight']['unit'] == 'GRAM'
assert raw['compliance']['is_dangerous_good'] is False
published = str(uuid4())
sql(f"INSERT INTO products (id, tenant_id, title, status, source, tiktok_product_id) "
    f"VALUES ('{published}', '{tenant}', 'CI published plugin product', 'site_product', 'plugin', 'ci-platform-id');")
site_items = request('/api/products?tab=all', token=token)[1]['data']['items']
assert any(item['id'] == published for item in site_items), 'Published plugin products must appear in site lists'
assert request(f"/api/products/{published}/edit", "POST", {"title": "must reach platform"}, token)[0] == 400
assert request(f"/api/products/{published}", token=token)[1]['data']['title'] == 'CI published plugin product'
for path in ("/api/shops", "/api/creators", "/api/content/posts", "/api/menu-config"):
    assert request(path, token=token)[0] == 200, path

knowledge_path = f"/api/assets/knowledge/{product}"
assert request(knowledge_path, "PUT", {"selling_points": "CI knowledge"}, token)[0] == 200
assert request(knowledge_path, token=token)[1]["data"]["selling_points"] == "CI knowledge"
assert request(knowledge_path, token=other["token"])[0] == 404
assert request(knowledge_path, "PUT", {"selling_points": "wrong tenant"}, other["token"])[0] == 404
assert request("/api/assets/brands", "POST", {"name": " "}, token)[0] == 400
assert request("/api/assets/brands", "POST", {"name": "CI", "shop_id": str(uuid4())}, token)[0] == 404
status, body = request("/api/assets/brands", "POST", {"name": "CI brand"}, token)
assert status == 200
brand_path = "/api/assets/brands/" + body["data"]["id"]
assert request(brand_path, "PUT", {"name": "forbidden"}, other["token"])[0] == 404
assert request(brand_path, "PUT", {"name": "CI updated"}, token)[0] == 200
assert request(brand_path, "DELETE", token=other["token"])[1]["data"]["removed"] == 0
assert request(brand_path, "DELETE", token=token)[1]["data"]["removed"] == 1
favorite = {"kind": "submission", "item_key": "ci-item", "status": "已登记（本地）", "payload": {"own_product_id": product}}
assert request("/api/opportunities/favorites", "POST", favorite, token)[0] == 200
assert request("/api/opportunities/favorites", "POST", favorite, token)[0] == 200
assert len(request("/api/opportunities/favorites", token=token)[1]["data"]["items"]) == 1
assert not request("/api/opportunities/favorites", token=other["token"])[1]["data"]["items"]
assert request("/api/opportunities/favorites?kind=submission&item_key=ci-item", "DELETE", token=token)[1]["data"]["removed"] == 1

# Real synced payloads can have an empty local description. Detail, optimizer
# and quality filters must all evaluate the platform text, not HTML byte size.
raw_description = '<p>' + ('Useful product material and sizing. ' * 6) + '</p>'
synced = str(uuid4())
raw_product = json.dumps({'description': raw_description, 'category_chains': [{'id': 'leaf', 'name': 'Accessories'}]})
sql(f"INSERT INTO products (id, tenant_id, title, source, status, tiktok_product_id, images, raw_payload) "
    f"VALUES ('{synced}', '{tenant}', 'A detailed product title with enough meaningful information', 'tiktok_sync', 'site_product', 'ci-synced', "
    f"'[\"https://example.test/a.jpg\",\"https://example.test/b.jpg\",\"https://example.test/c.jpg\"]', '{raw_product}');")
detail = request(f'/api/products/{synced}', token=token)[1]['data']
assert detail['desc_html'] == raw_description and detail['description'] == raw_description
assert detail['updated_at'] and detail['tiktok_product_id'] == 'ci-synced'
optimized_items = request('/api/optimizer/products?quality=' + '%E4%BC%98%E8%B4%A8', token=token)[1]['data']['items']
assert any(item['id'] == synced and not item['issues'] for item in optimized_items)

record = str(uuid4())
before = json.dumps({'title': 'CI product', 'description': ''})
after = json.dumps({'title': 'Generated title', 'description': '<p>Generated description</p>', 'used_words': ['material']})
sql(f"INSERT INTO optimization_records (id, tenant_id, product_id, scope, status, before_json, after_json) "
    f"VALUES ('{record}', '{tenant}', '{product}', 'draft', 'draft', '{before}', '{after}');")
draft_path = f'/api/optimize/records/{record}/draft'
edited = {'title': 'Reviewed title', 'description': '<p>Reviewed description</p>'}
assert request(draft_path, 'POST', edited, other['token'])[0] == 400
assert request(draft_path, 'POST', {**edited, 'title': 'x' * 256}, token)[0] == 400
assert request(draft_path, 'POST', edited, token)[0] == 200
records = request(f'/api/products/{product}/optimize/records', token=token)[1]['data']['items']
assert records[0]['after']['title'] == edited['title'] and records[0]['after']['used_words'] == ['material']
assert request(f'/api/optimize/records/{record}/apply', 'POST', edited, token)[0] == 200
assert request(f'/api/products/{product}', token=token)[1]['data']['desc_html'] == edited['description']
assert request(draft_path, 'POST', edited, token)[0] == 400
sql(f"UPDATE products SET title = 'Newer product edit' WHERE id = '{product}';")
assert request(f'/api/optimize/records/{record}/rollback', 'POST', {}, token)[0] == 400
sql(f"UPDATE products SET title = 'Reviewed title' WHERE id = '{product}';")
assert request(f'/api/optimize/records/{record}/rollback', 'POST', {}, token)[0] == 200
assert request(f'/api/products/{product}', token=token)[1]['data']['desc_html'] == ''
sql(f"UPDATE optimization_records SET status = 'draft' WHERE id = '{record}';")
sql(f"UPDATE products SET title = 'Newer product edit' WHERE id = '{product}';")
assert request(f'/api/optimize/records/{record}/apply', 'POST', edited, token)[0] == 400
assert request('/api/analytics/creator-media?shop_id=' + str(uuid4()) + '&name=alpha', token=token)[0] == 404

from studio_smoke import run as run_studio_checks
from storage_smoke import storage
with storage(request, sql, other["user"], token):
    run_studio_checks(BASE, request, sql, tenant, token, other["token"], published)
    from reference_jobs_smoke import run as run_reference_checks
    run_reference_checks(BASE, request, sql, tenant, token, other["token"])
print("PASS: SPA routes, tenant isolation, catalog, optimization, media, assets and content studio workflows")
