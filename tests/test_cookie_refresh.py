"""Cookie refresh matching, stale-code rejection, and challenge errors.

Run: python tests/test_cookie_refresh.py
Uses temporary accounts and fake login/code fetchers. No real Muse credentials.
"""
from __future__ import annotations

import os
import sys
import tempfile
import time
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tests"))

HOME = tempfile.TemporaryDirectory(prefix="muse-cookie-refresh-")
os.environ.update(MUSE2API_HOME=HOME.name, MUSE2API_PROFILE_ROOT=HOME.name,
                  MUSE2API_KEY="test-only")

import app
from studio_session import owner_headers
from cookie_refresh import (
    CodeSnapshot,
    CookieRefreshChallenge,
    CookieRefreshError,
    detect_code_endpoint,
    is_fresh_code,
    refresh_account_cookies,
    snapshot_from_payload,
    wait_for_fresh_code,
)


EMAIL = "Owner@Example.com"
FRESH_COOKIES = {"hatch_sess": "fresh-session", "hatch_vml": "workspace"}


def _reset_accounts():
    app.store.accounts = []
    app.store.cfg.ensure_dirs()


def test_detect_xingxuan_page_url():
    endpoint = detect_code_endpoint("https://xingxuan.si/a/owner@example.com")
    assert endpoint == "https://xingxuan.si/api/v1/code/owner@example.com?format=json"
    endpoint = detect_code_endpoint(
        "https://codes.example/api/v1/code/owner@example.com?format=json")
    assert endpoint.endswith("/api/v1/code/owner@example.com?format=json")


def test_snapshot_reads_wrapped_payload():
    snap = snapshot_from_payload({
        "status_code": 0,
        "data": {
            "status": "ok",
            "code": "123456",
            "received_at": "2026-12-25T07:00:00Z",
        },
    })
    assert snap.code == "123456"
    assert snap.received_at is not None


def test_stale_code_is_rejected():
    baseline = CodeSnapshot(code="111111", status="ok", received_at=1000.0)
    same = CodeSnapshot(code="111111", status="ok", received_at=1000.0)
    newer = CodeSnapshot(code="222222", status="ok", received_at=2000.0)
    sent_at = 1500.0
    assert is_fresh_code(baseline, same, sent_at) is False
    assert is_fresh_code(baseline, newer, sent_at) is True

    calls = {"n": 0}

    def fetch(_url):
        calls["n"] += 1
        return same

    try:
        wait_for_fresh_code("https://codes.example/a/owner@example.com",
                            baseline, sent_at, timeout=0.2, interval=0.05,
                            fetcher=fetch)
        raise AssertionError("stale code should not be accepted")
    except CookieRefreshError as exc:
        assert "旧验证码" in str(exc) or "超时" in str(exc)
    assert calls["n"] >= 1


def test_match_existing_account_by_label_updates_in_place():
    _reset_accounts()
    existing = app.store.add_account({"hatch_sess": "old"}, label=EMAIL)
    old_id = existing["id"]

    def fake_login(**_kwargs):
        return {"cookies": dict(FRESH_COOKIES), "cookies_exp": {"hatch_sess": int(time.time()) + 86400}}

    result = refresh_account_cookies(
        app.store, app.engine, EMAIL.lower(),
        "https://codes.example/a/owner@example.com",
        login_fn=fake_login,
        fetch_fn=lambda _url: CodeSnapshot(),
        timeout=5,
    )
    assert result["ok"] is True
    assert result["created"] is False
    assert result["account"]["id"] == old_id
    saved = app.store.get_account(old_id)
    assert saved["cookies"]["hatch_sess"] == "fresh-session"
    assert saved["email"] == EMAIL.lower()
    assert len(app.store.accounts) == 1
    assert "fresh-session" not in str(result)


def test_match_existing_account_by_email_field():
    _reset_accounts()
    existing = app.store.add_account({"hatch_sess": "old"}, label="acc-01")
    app.store.update_account(existing["id"], email="owner@example.com")

    def fake_login(**_kwargs):
        return {"cookies": dict(FRESH_COOKIES), "cookies_exp": {}}

    result = refresh_account_cookies(
        app.store, app.engine, "OWNER@example.com",
        "https://codes.example/inbox",
        login_fn=fake_login,
        fetch_fn=lambda _url: CodeSnapshot(),
        timeout=5,
    )
    assert result["created"] is False
    assert result["account"]["id"] == existing["id"]
    assert app.store.get_account(existing["id"])["label"] == "acc-01"


def test_add_new_account_when_email_is_unknown():
    _reset_accounts()
    app.store.add_account({"hatch_sess": "other"}, label="someone-else")

    def fake_login(**_kwargs):
        return {"cookies": dict(FRESH_COOKIES), "cookies_exp": {}}

    result = refresh_account_cookies(
        app.store, app.engine, "new.user@example.com",
        "https://codes.example/a/new.user@example.com",
        login_fn=fake_login,
        fetch_fn=lambda _url: CodeSnapshot(),
        timeout=5,
    )
    assert result["created"] is True
    assert result["account"]["label"] == "new.user@example.com"
    assert len(app.store.accounts) == 2
    added = app.store.find_account_by_email("new.user@example.com")
    assert added["cookies"]["hatch_sess"] == "fresh-session"


def test_refresh_ignores_stale_code_from_login_waiter():
    _reset_accounts()
    baseline = CodeSnapshot(code="111111", status="ok", received_at=time.time() - 60)

    def fetch(_url):
        return baseline

    def fake_login(code_waiter=None, **_kwargs):
        code_waiter()
        return {"cookies": dict(FRESH_COOKIES), "cookies_exp": {}}

    try:
        refresh_account_cookies(
            app.store, app.engine, "stale@example.com",
            "https://codes.example/a/stale@example.com",
            login_fn=fake_login,
            fetch_fn=fetch,
            timeout=1,
        )
        raise AssertionError("stale code must not complete refresh")
    except CookieRefreshError as exc:
        assert "旧验证码" in str(exc) or "超时" in str(exc)
    assert app.store.find_account_by_email("stale@example.com") is None


def test_challenge_is_surfaced_as_error_and_does_not_write_cookies():
    _reset_accounts()
    existing = app.store.add_account({"hatch_sess": "keep-me"}, label=EMAIL)

    def fake_login(**_kwargs):
        raise CookieRefreshChallenge(
            "Muse 要求完成人脸、身份或其他人工验证，自动化已停止。请改用手动导入 Cookie。")

    try:
        refresh_account_cookies(
            app.store, app.engine, EMAIL,
            "https://codes.example/a/owner@example.com",
            login_fn=fake_login,
            fetch_fn=lambda _url: CodeSnapshot(),
            timeout=5,
        )
        raise AssertionError("challenge should fail")
    except CookieRefreshChallenge as exc:
        assert "人脸" in str(exc) or "人工验证" in str(exc)
    saved = app.store.get_account(existing["id"])
    assert saved["cookies"]["hatch_sess"] == "keep-me"


def test_paste_import_still_works():
    _reset_accounts()
    req = app.AccountRequest(label="pasted", cookie_header="hatch_sess=pasted-session")
    result = app.add_account(req)
    assert result["count"] == 1
    assert result["added"][0]["label"] == "pasted"
    acc = app.store.get_account(result["added"][0]["id"])
    assert acc["cookies"]["hatch_sess"] == "pasted-session"


def test_admin_endpoint_challenge_and_match():
    _reset_accounts()
    existing = app.store.add_account({"hatch_sess": "old"}, label="pool@example.com")

    async def run():
        import json

        owner = owner_headers(app.site)

        async def call(body, headers=None):
            payload = json.dumps(body).encode()
            messages = []
            request_headers = {
                "content-type": "application/json",
                "content-length": str(len(payload)),
                "host": "test",
                **(headers if headers is not None else owner),
            }
            scope = {
                "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
                "method": "POST", "scheme": "http",
                "path": "/admin/accounts/cookie-refresh",
                "raw_path": b"/admin/accounts/cookie-refresh",
                "query_string": b"", "root_path": "",
                "server": ("test", 80), "client": ("test", 1),
                "headers": [(k.lower().encode(), v.encode()) for k, v in request_headers.items()],
            }

            async def receive():
                return {"type": "http.request", "body": payload, "more_body": False}

            async def send(message):
                messages.append(message)

            await app.app(scope, receive, send)
            status = next(m["status"] for m in messages if m["type"] == "http.response.start")
            raw = b"".join(m.get("body", b"") for m in messages if m["type"] == "http.response.body")
            return status, json.loads(raw.decode() or "{}")

        def fake_login(*_args, **_kwargs):
            return {"cookies": dict(FRESH_COOKIES), "cookies_exp": {}}

        with patch("cookie_refresh.login_with_email_code", side_effect=fake_login), \
             patch("cookie_refresh.fetch_code_snapshot", return_value=CodeSnapshot()):
            status, body = await call({
                "email": "pool@example.com",
                "verification_url": "https://codes.example/a/pool@example.com",
            }, headers={"Authorization": "Bearer test-only", "X-Studio": "1", "host": "test"})
        assert status == 401, body

        with patch("cookie_refresh.login_with_email_code", side_effect=fake_login), \
             patch("cookie_refresh.fetch_code_snapshot", return_value=CodeSnapshot()):
            status, body = await call({
                "email": "pool@example.com",
                "verification_url": "https://codes.example/a/pool@example.com",
            })
        assert status == 200, body
        assert body["created"] is False
        assert body["account"]["id"] == existing["id"]
        assert "fresh-session" not in json.dumps(body)

        def challenge_login(*_args, **_kwargs):
            raise CookieRefreshChallenge("Muse 要求完成人脸、身份或其他人工验证，自动化已停止。请改用手动导入 Cookie。")

        with patch("cookie_refresh.login_with_email_code", side_effect=challenge_login), \
             patch("cookie_refresh.fetch_code_snapshot", return_value=CodeSnapshot()):
            status, body = await call({
                "email": "pool@example.com",
                "verification_url": "https://codes.example/a/pool@example.com",
            })
        assert status == 409, body
        detail = body.get("detail") or ""
        assert "人工验证" in detail or "人脸" in detail

    import asyncio
    asyncio.run(run())


if __name__ == "__main__":
    test_detect_xingxuan_page_url()
    test_snapshot_reads_wrapped_payload()
    test_stale_code_is_rejected()
    test_match_existing_account_by_label_updates_in_place()
    test_match_existing_account_by_email_field()
    test_add_new_account_when_email_is_unknown()
    test_refresh_ignores_stale_code_from_login_waiter()
    test_challenge_is_surfaced_as_error_and_does_not_write_cookies()
    test_paste_import_still_works()
    test_admin_endpoint_challenge_and_match()
    print("PASS: cookie refresh match/add, stale code ignored, challenge error, paste import")
    HOME.cleanup()
