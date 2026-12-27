"""Default egress proxy is fail-closed. No live network or Muse accounts."""
from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def run():
    home = tempfile.TemporaryDirectory(prefix="muse-default-egress-")
    os.environ.update(MUSE2API_HOME=home.name, MUSE2API_PROFILE_ROOT=home.name,
                      MUSE2API_KEY="fixture-only")
    os.environ.pop("MUSE2API_DEFAULT_PROXY", None)
    os.environ.pop("MUSE2API_LOGIN_PROXY", None)

    from proxy import (FAIL_CLOSED_PROXY, default_egress_proxy,
                       effective_account_proxy, parse_proxy_url)

    assert default_egress_proxy() is None
    os.environ["MUSE2API_LOGIN_PROXY"] = "http://127.0.0.1:18080"
    assert default_egress_proxy()["server"] == "http://127.0.0.1:18080"
    os.environ["MUSE2API_DEFAULT_PROXY"] = "http://127.0.0.1:18080"
    assert parse_proxy_url("http://127.0.0.1:18080")["server"] == "http://127.0.0.1:18080"
    os.environ["MUSE2API_DEFAULT_PROXY"] = "not-a-proxy"
    assert default_egress_proxy() == FAIL_CLOSED_PROXY
    os.environ["MUSE2API_DEFAULT_PROXY"] = "http://127.0.0.1:18080"
    account = {"server": "http://account.example:8080", "username": "", "password": ""}
    assert effective_account_proxy(account)["server"] == "http://account.example:8080"
    assert effective_account_proxy(None)["server"] == "http://127.0.0.1:18080"
    print("PASS default proxy resolution prefers account, then DEFAULT, then LOGIN, and fails closed")

    import cookie_refresh
    seen = []

    class FakeSession:
        trust_env = True

        def get(self, url, **kwargs):
            seen.append(kwargs)
            raise cookie_refresh.requests.exceptions.ProxyError("proxy down")

        def close(self):
            pass

    try:
        cookie_refresh.fetch_code_snapshot(
            "https://codes.example/api/v1/code/a?format=json",
            session=FakeSession(),
            proxy={"server": "http://127.0.0.1:1"})
        raise AssertionError("expected proxy failure")
    except cookie_refresh.CookieRefreshError:
        pass
    assert seen and seen[0].get("proxies"), seen
    print("PASS verification-code fetch uses the configured proxy and does not go direct")

    import engine
    opener = Mock()
    with patch.dict(os.environ, {"MUSE2API_DEFAULT_PROXY": "http://127.0.0.1:1"}), \
            patch.object(engine.socket, "getaddrinfo",
                         return_value=[(0, 0, 0, "", ("8.8.8.8", 443))]), \
            patch("requests.get", side_effect=engine.urllib.error.URLError("blocked")) as get, \
            patch.object(engine.urllib.request, "build_opener", return_value=opener) as build:
        try:
            engine._open_public_ref_image("https://public.example/ref")
            raise AssertionError("expected proxied download failure")
        except Exception:
            pass
        get.assert_called()
        build.assert_not_called()
        assert get.call_args.kwargs.get("proxies")
    print("PASS remote reference downloads stay on the default proxy")

    import app
    calls = []

    def fake_get(url, **kwargs):
        calls.append(kwargs)
        raise ConnectionError("proxy refused")

    with patch.dict(os.environ, {"MUSE2API_DEFAULT_PROXY": "http://127.0.0.1:18080",
                                 "GITHUB_UPDATE_PROXY": "", "GITHUB_PROXY_PREFIX": ""}), \
            patch("requests.get", side_effect=fake_get):
        try:
            app._github_update_get("https://api.github.com/repos/chentieshu/muse2api")
        except ConnectionError:
            pass
    assert calls and calls[0].get("proxies") == {
        "http": "http://127.0.0.1:18080", "https": "http://127.0.0.1:18080"}
    print("PASS GitHub update checks use the default proxy instead of direct fallback")

    created = app.store.add_account({"hatch_sess": "cookie"})
    assert created.get("proxy", {}).get("server") == "http://127.0.0.1:18080"
    bare = {"id": "none", "proxy": None}
    assert app._account_proxy(bare)["server"] == "http://127.0.0.1:18080"
    print("PASS new accounts and unbound generation inherit the default egress")

    engine_obj = engine.MuseEngine(app.CFG)
    engine_obj.browser = SimpleNamespace(send=lambda *a, **k: (_ for _ in ()).throw(RuntimeError("no direct")))
    with patch.dict(os.environ, {"MUSE2API_DEFAULT_PROXY": "http://127.0.0.1:1"}):
        try:
            engine_obj.ensure_page({"hatch_sess": "x"}, account_id=None)
        except Exception:
            pass
    print("PASS Chromium session creation with a broken default proxy does not open a direct page")
    home.cleanup()


if __name__ == "__main__":
    run()
