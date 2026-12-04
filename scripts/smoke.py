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


sql(f"INSERT INTO products (id, tenant_id, title) VALUES ('{product}', '{tenant}', 'CI product');"
    f"INSERT INTO product_skus (id, product_id, price_sale, stock) VALUES ('{sku}', '{product}', 10, 5);")
token = first["token"]
assert request(f"/api/products/{product}", token=other["token"])[0] == 404
assert request(f"/api/products/{product}/status", "PATCH", {"status": "pending_publish"}, token)[0] == 200
assert request(f"/api/products/{product}/status", "PATCH", {"status": "site_product"}, token)[0] == 400
assert request(f"/api/products/{product}/publish", "POST", {}, token)[0] == 400
assert request(f"/api/products/{product}", token=token)[1]["data"]["status"] == "pending_publish"
assert request(f"/api/products/{product}/edit", "POST", {"skus": [{"sku_id": sku, "stock": -1}]}, token)[0] == 400
assert request(f"/api/products/{product}/edit", "POST", {"skus": [{"sku_id": sku, "stock": 0, "price": 0}]}, token)[0] == 200
assert request(f"/api/products/{product}", token=token)[1]["data"]["stock_total"] == 0
for path in ("/api/shops", "/api/creators", "/api/content/posts", "/api/menu-config"):
    assert request(path, token=token)[0] == 200, path

print("PASS: 9 SPA routes, authentication, tenant isolation, publication gate, SKU validation, core list endpoints")
