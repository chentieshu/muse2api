"""Offline contract checks using FastAPI TestClient (requires httpx)."""
import os
import sys
import tempfile
import time
from pathlib import Path
from urllib.parse import urlsplit
from unittest.mock import patch

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def run():
    with tempfile.TemporaryDirectory() as tmp:
        os.environ.update(MUSE2API_HOME=tmp, MUSE2API_PROFILE_ROOT=tmp,
                          MUSE2API_KEY="fixture-only", MUSE2API_PUBLIC_BASE="")
        folder = Path(tmp) / "data/media"
        folder.mkdir(parents=True)
        (folder / "legacy.png").write_bytes(b"legacy")
        import app
        import studio

        password = "studio-password"
        auth = {"Authorization": "Bearer fixture-only"}
        web = {"X-Studio": "1"}
        admin, first, second, api = [TestClient(app.app) for _ in range(4)]

        def register(client, name):
            return client.post("/api/auth/register", headers=web, json={"name": name, "password": password})

        def login(client, name, pwd=password):
            return client.post("/api/auth/login", headers=web, json={"name": name, "password": pwd})

        def manage(uid, action, **args):
            res = admin.post("/admin/users/" + uid, headers=web, json={"action": action, **args})
            assert res.status_code == 200, res.text

        assert register(first, "visitor").status_code == 503
        owner_id = app.site.create_user("owner", password, owner=True)
        assert login(admin, "owner").status_code == 200
        assert admin.get("/admin").status_code == 200
        assert admin.post("/admin/users/"+owner_id, headers=web, json={"action":"disable"}).status_code == 404
        assert admin.post("/admin/import-ticket").status_code == 403
        assert admin.post("/admin/import-ticket", headers={**web,"Origin":"https://wrong.test"}).status_code == 403
        assert api.get("/v1/models", headers=auth).status_code == 200
        assert api.get("/v1/models").status_code == 401
        assert first.get("/v1/media/legacy.png").status_code == 404
        assert api.get("/v1/media/legacy.png", headers=auth).content == b"legacy"
        assert "accounts" not in api.get("/readyz").json()
        for c,name in ((first,"artist1"), (second,"artist2")):
            assert register(c,name).status_code == 201
            assert login(c,name).status_code == 403
            u = next(u for u in admin.get("/admin/users").json()["users"] if u["name"] == name)
            manage(u["id"], "approve")
            assert login(c,name).status_code == 200
        uid = first.get("/api/auth/me").json()["user"]["id"]
        assert first.get("/admin").status_code == 403
        assert first.get("/v1/models").status_code == 401
        assert admin.get("/v1/models").status_code == 401
        assert admin.get("/v1/media/legacy.png").status_code == 404
        assert admin.post("/admin/import-ticket", headers={**web,"Origin":"https://["}).status_code == 403
        for route in app.app.routes:
            if route.path.startswith("/admin"):
                assert any(d.call == app.site.owner for d in route.dependant.dependencies), route.path
                if "GET" in route.methods and "{" not in route.path:
                    assert first.get(route.path).status_code == 403, route.path
                    assert api.get(route.path,headers=auth).status_code == 401, route.path
        print("PASS registration, approval, CSRF, owner-only management and API separation")
        ticket = admin.post("/admin/import-ticket",headers=web).json()["ticket"]
        with patch.object(studio, "now", return_value=int(time.time())+301):
            assert api.post("/api/import", headers={"Authorization": "Bearer " + ticket},
                            json={"cookies":{}}).status_code == 401
        ticket = admin.post("/admin/import-ticket",headers=web).json()["ticket"]
        grant = {"Authorization": "Bearer " + ticket}
        with patch.object(app, "add_account", return_value={"ok": True}) as importer:
            for h,expected in ((auth,401),(grant,200),(grant,401)):
                assert api.post("/api/import",headers=h,json={"cookies":{}}).status_code == expected
            assert importer.call_count == 1

        calls = []
        def generator(prompt,kind,timeout,**kwargs):
            calls.append(kind)
            f = folder / (str(len(calls))+(".mp4" if kind=="video" else ".png"))
            f.write_bytes(b"sample")
            return {"filename":f.name,"kind":kind,"size":6},"secret-account"
        app._run_generation = generator
        body = {"prompt":"sunset", "size":"16:9"}
        manage(uid,"access",image=True,video=False)
        assert first.post("/api/tasks/video",headers=web,json=body).status_code == 403
        assert first.post("/api/tasks/image",headers=web,json=dict(body,reference_image="file:///invalid")).status_code==422
        manage(uid,"access",video=True)
        def poll(client, path, headers):
            for _ in range(100):
                res = client.get(path, headers=headers)
                assert res.status_code==200,res.text
                if res.json()["status"]=="completed":
                    assert "secret-account" not in res.text and "api_prompt" not in res.text
                    return res.json()
                time.sleep(.01)
            raise AssertionError(res.text)
        for kind in ("image","video"):
            created = first.post("/api/tasks/"+kind,headers={**web,"Idempotency-Key":"once"},json=body)
            assert created.status_code==202, created.text
            tid = created.json()["id"]
            task = poll(first,"/api/tasks/"+tid,web)
            url = task["url"]
            assert first.get(url).content == b"sample"
            assert first.get(url,headers={"Range":"bytes=0-2"}).content==b"sam"
            assert admin.get(url).content == b"sample"
            for path in (url,url+"/thumbnail","/api/tasks/"+tid):
                assert second.get(path).status_code==404
            api_path = ("/v1/images/tasks/" if kind=="image" else "/v1/videos/")+tid
            assert api.get(api_path,headers=auth).status_code==404
            assert api.get(url.replace("/api/","/v1/"),headers=auth).status_code==404
            if kind=="video":
                assert api.get(api_path+"/content",headers=auth).status_code==404
            else:
                assert first.post("/api/tasks/image",headers={**web,"Idempotency-Key":"once"},json=body).json()["id"]==tid
        assert len(calls)==2 and len(first.get("/api/media").json()["media"])==2
        work = first.get("/api/media").json()["media"][0]
        assert work["prompt"] == body["prompt"] and work["size"] == body["size"]
        assert second.get("/api/tasks").json()=={"tasks":[]}
        assert second.get("/api/media").json()=={"media":[]}
        print("PASS per-user images, video, thumbnails, range, idempotency and access flags")
        for path in ("/v1/images/tasks", "/v1/videos"):
            r = api.post(path,headers={**auth,"Idempotency-Key":"once"},json=body)
            data = poll(api,path+"/"+r.json()["id"],auth)
            link = data["url"]
            assert "sig=" in link and api.get(link).content==b"sample"
            if path.endswith("videos"):
                thumb = link.replace("?", "/thumbnail?")
                with patch.object(app,"get_media_thumbnail", return_value={"thumbnail":True}):
                    assert api.get(thumb).status_code == 200
                    assert api.get(thumb+"x").status_code == 404
            assert api.get(link+"x").status_code==404
            assert api.get(urlsplit(link).path).status_code==404
            with patch.object(studio,"now",return_value=int(time.time())+3700):
                assert api.get(link).status_code==404
                new = api.get(path+"/"+r.json()["id"],headers=auth).json()["url"]
                assert new!=link and api.get(new).status_code==200
        print("PASS signed URLs, expiry, renewal and legacy asset privacy")
        manage(uid,"revoke")
        assert first.get(url).status_code==401
        assert login(first,"artist1").is_success
        manage(uid,"reset",password="replacement-secret")
        assert first.get(url).status_code==401
        assert login(first,"artist1").status_code==401
        assert login(first,"artist1","replacement-secret").is_success
        manage(uid,"disable")
        assert first.get(url).status_code==401
        assert login(first,"artist1","replacement-secret").status_code==403
        manage(uid,"restore")
        result = admin.get("/admin/users")
        assert "replacement-secret" not in result.text and "argon2" not in result.text
        assert next(u for u in result.json()["users"] if u["id"]==uid)["completed"]==2
        assert login(first,"artist1","replacement-secret").is_success
        assert first.post("/api/auth/password", headers=web, json={
            "current":"replacement-secret", "password":"personal-password"}).is_success
        assert first.get("/api/tasks").status_code == 401
        assert login(first,"artist1","personal-password").is_success
        assert first.get(url).content == b"sample"
        ticket = admin.post("/admin/import-ticket",headers=web).json()["ticket"]
        assert admin.post("/api/auth/logout",headers=web).is_success
        assert api.post("/api/import",headers={"Authorization":"Bearer "+ticket},
                        json={"cookies":{}}).status_code == 401
        assert admin.get("/admin").status_code==401
        print("PASS disabled accounts, session revocation, password reset, audit and usage")


if __name__ == "__main__":
    run()
