"""Missing composer controls must not mark a healthy account as logged out."""
import importlib.util
import os
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

with tempfile.TemporaryDirectory() as home:
    os.environ.update(MUSE2API_HOME=home, MUSE2API_PROFILE_ROOT=home,
                      MUSE2API_KEY="test-only")
    spec = importlib.util.spec_from_file_location("composer_health_candidate", ROOT / "app.py")
    app = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = app
    spec.loader.exec_module(app)

    acc = app.store.add_account({"hatch_sess": "one", "hatch_vml": "one",
                                 "hatch_native_auth_device": "one"}, "one")
    app.store.mark(acc["id"], True, "会话有效")
    current = app.store.get_account(acc["id"])

    with patch.object(app.engine, "reset_thread"), patch.object(app.engine, "close_current_page"):
        kept = app._record_generation_failure(
            current, app.MuseGenerationError("找不到上传控件；页面尚未就绪，未确认会话失效"),
            kind="video")
        kept_input = app._record_generation_failure(
            current, app.MuseGenerationError(
                "找不到聊天输入框；请检查页面加载、服务器网络和账号代理，未确认会话失效"),
            kind="image")
        auth = app._record_generation_failure(
            current, app.MuseAuthError("此账号的 Muse 页面要求重新登录"),
            kind="image")

    after_missing = app.store.get_account(acc["id"])
    assert isinstance(kept, app.MuseGenerationError)
    assert isinstance(kept_input, app.MuseGenerationError)
    assert isinstance(auth, app.MuseAuthError)
    # The last call is the real login-wall case, which may mark the account bad.
    # Re-run the missing-control path on a fresh healthy account to lock that invariant.
    healthy = app.store.add_account({"hatch_sess": "two", "hatch_vml": "two",
                                     "hatch_native_auth_device": "two"}, "two")
    app.store.mark(healthy["id"], True, "会话有效")
    with patch.object(app.engine, "reset_thread"), patch.object(app.engine, "close_current_page"):
        app._record_generation_failure(
            app.store.get_account(healthy["id"]),
            app.MuseGenerationError("找不到上传控件；页面尚未就绪，未确认会话失效"),
            kind="video")
    saved = app.store.get_account(healthy["id"])
    assert saved["ok"] is True, saved
    assert "页面控件未就绪" in (saved.get("note") or ""), saved
    assert "找不到上传控件" in (saved.get("note") or ""), saved
    print("PASS: missing composer controls leave the account healthy")
