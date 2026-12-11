"""Exercise tenant isolation, rank evidence and cache behavior without external traffic."""
import time
from uuid import uuid4


def run(first, other, request, sql):
    tenant, token = first["tenant"]["id"], first["token"]
    video, first_batch, next_batch = "7351234567890123456", str(uuid4()), str(uuid4())
    root = "/api/trends"

    def get(path, auth=token):
        status, value = request(root + path, token=auth)
        assert status == 200, (path, status, value)
        return value["data"]

    sql(f"""INSERT INTO trend_batches(id,tenant_id,market,keyword,trigger_name,status,finished_at)
      VALUES ('{first_batch}','{tenant}','US','coffee','search','ok',now()-interval '6 hours'),
      ('{next_batch}','{tenant}','US','coffee','search','ok',now());
      INSERT INTO trend_works(tenant_id,video_id,title,author,posted_at,commerce)
      VALUES ('{tenant}','{video}','Coffee prep','fixture',now()-interval '1 day','unknown');
      INSERT INTO trend_observations(tenant_id,video_id,batch_id,market,provider,observed_at,views,shares) VALUES
      ('{tenant}','{video}','{first_batch}','US','shortvid',now()-interval '6 hours',1000,20),
      ('{tenant}','{video}','{next_batch}','US','shortvid',now(),2200,60)""")
    entry, = get("/potential?market=US&keyword=coffee&min_views=2000")["items"]
    assert [w["video_id"] for w in get("/potential?market=US&product_terms=unmatched%7Ccoffee")["items"]]==[video]
    assert not get("/potential?market=US&product_terms=unmatched%7Cmissing")["items"]
    assert entry["score"] == 100 and entry["coverage"] == 60 and 199 < entry["velocity"] < 201, entry
    assert not get("/potential", other["token"])["items"]
    old = '7351234567890123457'
    sql(f"""INSERT INTO trend_works(tenant_id,video_id,title,author,posted_at,commerce)
        VALUES ('{tenant}','{old}','Archive only','older',now()-interval '2 years','unknown');
        INSERT INTO trend_observations(tenant_id,video_id,batch_id,market,provider,views)
        VALUES ('{tenant}','{old}','{next_batch}','US','shortvid',0)""")
    assert get('/archive?batch='+next_batch)['total'] == 2
    assert get('/archive?keyword=older')['items'][0]['views'] == 0
    assert get('/archive',other['token'])['total'] == 0
    assert get('/works/'+old)['item']['video_id'] == old
    assert len(get("/works/" + video + "?market=US")["observations"]) == 2
    for path in ("/works/" + video, "/batches/" + next_batch):
        assert request(root + path, token=other["token"])[0] == 404
    status, decision = request(root + "/works/" + video, "POST", {"market":"US","action":"adopt","reason":"Opening comparison"}, token)
    assert status == 200, decision
    adoption = "/adoptions/" + decision["data"]["id"]
    assert get(adoption)["item"]["views"] == 2200
    # A decision made before archiving must see the subsequently committed cover.
    cover = "https://p16.tiktokcdn.com/fixture.jpg"
    sql(f"UPDATE trend_works SET cover='{cover}',cover_retry_at=now()+interval '1 hour' WHERE tenant_id='{tenant}' AND video_id='{video}'")
    waiting = get("/works/" + video)["item"]
    assert waiting.get("s3_cover_url") is None and waiting["poster_url"].startswith(root + "/covers/")
    obj = str(uuid4())
    sql(f"""INSERT INTO media_objects(id,tenant_id,bucket,object_key,mime,byte_size,sha256,committed)
        VALUES ('{obj}','{tenant}','fixture','{obj}','image/jpeg',100,'{obj}',true);
        UPDATE trend_works SET cover_object_id='{obj}' WHERE tenant_id='{tenant}' AND video_id='{video}'""")
    for item in (get(adoption)["item"],get("/potential")["items"][0],get("/archive?keyword=prep")["items"][0]):
        assert item["s3_cover_url"].startswith(root + "/stored-covers/") and item["cover"] == cover
    assert request(root + "/stored-covers/invalid", token=token)[0] == 401
    # An expired lease with an unusable source is retried without any paid provider call.
    sql(f"""UPDATE trend_works SET cover='https://example.test/cover',author='',
        cover_retry_at=now()-interval '1 minute' WHERE tenant_id='{tenant}' AND video_id='{old}'""")
    for _ in range(20):
        retried = sql(f"""SELECT cover_failures>0 AND cover_retry_at>now() AND cover_object_id IS NULL
            FROM trend_works WHERE tenant_id='{tenant}' AND video_id='{old}'""")
        if retried == 't':
            break
        time.sleep(0.5)
    assert retried == 't', 'The cover worker did not reschedule the failed historical work'
    assert request(root + adoption, token=other["token"])[0] == 404
    status, result = request(root + "/potential", "POST", {"market":"US","keyword":"coffee"}, token)
    assert status == 200 and result["data"]["cached"], result
    assert get("/saved")[0]["filter"]["keyword"] == "coffee"
    assert get("/report")["decisions"][0]["item"]["video_id"] == video
    assert get("/report", other["token"])["decisions"] == []
    assert request(root + "/analyze", "POST", {"system":"s","input":"i","confirmed":False}, token)[0] == 400

    policy = root + "/admin/auto-probe"
    assert request(policy, "PUT", {"enabled": False}, token)[0] == 403
    sql(f"UPDATE users SET is_platform_admin=true WHERE id='{other['user']['id']}'")
    admin = request("/api/auth/login", "POST", {
        "email": other["user"]["email"], "password": "ci-only-password"
    })[1]["data"]["token"]
    sql(f"UPDATE users SET is_platform_admin=false WHERE id='{other['user']['id']}'")
    assert get("/admin", admin)["auto_probe_enabled"] is True
    sql(f"""INSERT INTO trend_probes(batch_id,video_id,evidence,arms,hours,due_at,state,attempts,final_views)
        VALUES ('{first_batch}','{video}','{{}}',ARRAY['score'],6,now(),'done',1,1200),
               ('{first_batch}','{video}','{{}}',ARRAY['score'],24,now()+interval '1 hour','waiting',1,NULL),
               ('{next_batch}','{video}','{{}}',ARRAY['sample'],6,now()+interval '6 hours','waiting',0,NULL)""")
    for enabled in (False, True):
        status, result = request(policy, "PUT", {"enabled": enabled}, admin)
        assert status == 200 and result["data"] is enabled, result
        assert get("/admin", admin)["auto_probe_enabled"] is enabled
        assert sql(f"SELECT count(*) FROM trend_probes WHERE batch_id IN ('{first_batch}','{next_batch}') AND state='cancelled'") == '2'
        assert sql(f"SELECT final_views FROM trend_probes WHERE batch_id='{first_batch}' AND hours=6") == '1200'
        status, search = request(root + "/potential", "POST", {"market":"US","keyword":"coffee"}, token)
        assert status == 200 and search["data"]["cached"], search
        trial = next(row for row in get("/report")["experiments"] if row["batch"] == first_batch)
        assert trial["cancelled"] == 1 and trial["complete"] == 0
