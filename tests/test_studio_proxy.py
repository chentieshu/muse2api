"""Exercise the browser session behind a TLS proxy that rewrites Host."""
import os
import sys
import tempfile
from pathlib import Path

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def run():
    origin = "https://studio.example.test:7443"
    with tempfile.TemporaryDirectory() as tmp:
        os.environ.update(MUSE2API_HOME=tmp, MUSE2API_PROFILE_ROOT=tmp,
                          MUSE2API_KEY="fixture-only", MUSE2API_PUBLIC_BASE=origin + "/")
        import app
        import studio

        assert studio._public_origin("https://Studio.Example.test:443/path") == "https://studio.example.test"
        assert studio._public_origin("http://[::1]:3000/") == "http://[::1]:3000"
        for invalid in ("", "null", "//test", "https://[", "ftp://example.test",
                        "https://user@host", "https://*.example.test", "https://test:bad"):
            assert studio._public_origin(invalid) is None

        async def proxy(scope, receive, send):
            # The browser sees HTTPS, but the ASGI server receives HTTP on localhost.
            headers = [(k, b"127.0.0.1:3000" if k == b"host" else v) for k, v in scope["headers"]]
            await app.app(dict(scope, scheme="http", server=("127.0.0.1", 3000),
                               headers=headers), receive, send)

        data = {"name": "owner", "password": "local-fixture-password"}
        app.site.create_user(data["name"], data["password"], owner=True)
        web = {"X-Studio": "1", "Origin": origin, "Sec-Fetch-Site": "same-origin"}
        client = TestClient(proxy, base_url=origin)
        login = client.post("/api/auth/login", headers=web, json=data)
        assert login.status_code == 200
        cookie = login.headers["set-cookie"].lower()
        assert all(flag in cookie for flag in ("secure", "httponly", "samesite=lax"))
        assert client.get("/api/auth/me").json()["user"]["role"] == "owner"
        assert client.get("/admin").status_code == 200
        print("PASS rewritten Host, secure login, session and dashboard")

        # A mismatched origin fails even when a forwarding header echoes it.
        for other in ("null", "http://studio.example.test:7443", "https://studio.example.test",
                      "https://studio.example.test.evil.test:7443", "https://other.example.test:7443"):
            headers = {**web, "Origin": other, "X-Forwarded-Host": other.split("/")[-1],
                       "X-Forwarded-Proto": "https"}
            assert client.post("/api/auth/logout", headers=headers).status_code == 403
        for changed in ({"Sec-Fetch-Site": "cross-site"}, {"Sec-Fetch-Site": "same-site"},
                        {"X-Studio": ""}):
            assert client.post("/api/auth/logout", headers={**web, **changed}).status_code == 403
        duplicate = [*web.items(), ("Origin", "https://other.example.test")]
        assert client.post("/api/auth/logout", headers=duplicate).status_code == 403
        assert client.get("/admin/users").status_code == 200
        assert client.post("/api/auth/logout", headers=web).status_code == 200
        assert client.get("/admin").status_code == 401
        print("PASS origin, protocol, port and request marker enforcement")

        direct = TestClient(app.app, base_url="http://127.0.0.1:3000")
        local = {**web, "Origin": "http://127.0.0.1:3000"}
        assert direct.post("/api/auth/login", headers=local, json=data).status_code == 200
        assert direct.get("/admin").status_code == 200
        assert direct.post("/api/auth/logout", headers=local).status_code == 200
        print("PASS direct localhost still works alongside the configured public origin")


if __name__ == "__main__":
    run()
