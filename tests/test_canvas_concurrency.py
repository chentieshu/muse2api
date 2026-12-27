"""Canvas image jobs can queue together; results publish before cookie housekeeping."""
import os
import sys
import tempfile
import threading
import time
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def _wait(predicate, timeout=4.0, step=0.02):
    deadline = time.monotonic() + timeout
    last = None
    while time.monotonic() < deadline:
        last = predicate()
        if last:
            return last
        time.sleep(step)
    raise AssertionError(f"condition not met: {last}")


def run():
    playground = (ROOT / "web/js/playground.js").read_text(encoding="utf-8")
    assert "job.kind === 'image' ? 600 : 1000" in playground
    assert "watch(job, true)" in playground
    assert "length>=32" in playground

    with tempfile.TemporaryDirectory() as tmp:
        os.environ.update(MUSE2API_HOME=tmp, MUSE2API_PROFILE_ROOT=tmp,
                          MUSE2API_KEY="fixture-only", MUSE2API_PUBLIC_BASE="",
                          MUSE2API_CONCURRENCY="2", MUSE2API_IMAGE_QUEUE="32")
        folder = Path(tmp) / "data/media"
        folder.mkdir(parents=True)
        import app

        password = "studio-password"
        web = {"X-Studio": "1"}
        owner, artist = TestClient(app.app), TestClient(app.app)
        app.site.create_user("owner", password, owner=True)
        assert owner.post("/api/auth/login", headers=web,
                          json={"name": "owner", "password": password}).status_code == 200
        assert artist.post("/api/auth/register", headers=web,
                           json={"name": "painter", "password": password}).status_code == 201
        uid = next(u["id"] for u in owner.get("/admin/users").json()["users"] if u["name"] == "painter")
        assert owner.post("/admin/users/" + uid, headers=web, json={"action": "approve"}).status_code == 200
        assert artist.post("/api/auth/login", headers=web,
                           json={"name": "painter", "password": password}).status_code == 200

        app.store.accounts = []
        accounts = [app.store.add_account({"hatch_sess": name}, name) for name in ("acc-a", "acc-b")]
        app.GEN_LOCK = app.ConcurrencyLock(2)
        app.ACCOUNT_POOL = app.AccountPoolManager(app.store)

        started = []
        release = threading.Event()
        active = {"n": 0, "max": 0}
        lock = threading.Lock()

        def generate(cookies, prompt, expect, timeout, expires=None, account_id=None,
                     on_progress=None, reference_image=None, **kwargs):
            with lock:
                started.append(account_id)
                active["n"] += 1
                active["max"] = max(active["max"], active["n"])
            if not release.wait(4):
                raise RuntimeError("fixture timeout")
            path = folder / f"{account_id}-{len(started)}.png"
            path.write_bytes(b"canvas-image")
            with lock:
                active["n"] -= 1
            return {"filename": path.name, "kind": "image", "size": path.stat().st_size,
                    "path": str(path)}

        patches = [
            patch.object(app.engine, "start"),
            patch.object(app.engine, "generate", side_effect=generate),
            patch.object(app.engine, "close_current_page"),
            patch.object(app.engine, "reset_thread"),
            patch.object(app, "_renew_and_persist", return_value=None),
            patch.object(app, "_sync_cookies", return_value={"synced": 0}),
            patch.object(app.store, "mark"),
        ]
        for item in patches:
            item.start()
        try:
            ids = []
            for i in range(4):
                created = artist.post("/api/tasks/image", headers={**web, "Idempotency-Key": f"batch-{i}"},
                                      json={"prompt": f"canvas {i}", "size": "1:1"})
                assert created.status_code == 202, created.text
                ids.append(created.json()["id"])

            _wait(lambda: active["max"] >= 2)
            statuses = [artist.get("/api/tasks/" + tid, headers=web).json()["status"] for tid in ids]
            assert statuses.count("processing") == 2, statuses
            assert statuses.count("queued") == 2, statuses
            assert set(started) <= {accounts[0]["id"], accounts[1]["id"]}
            assert len(set(started)) == 2

            release.set()
            for tid in ids:
                task = _wait(lambda tid=tid: (lambda body: body if body["status"] == "completed" else None)(
                    artist.get("/api/tasks/" + tid, headers=web).json()))
                assert task["url"].startswith("/api/media/")
                assert artist.get(task["url"]).content == b"canvas-image"
            print("PASS concurrent canvas images run on two accounts; extras stay queued")
        finally:
            release.set()
            for item in reversed(patches):
                item.stop()

        # Serial host: one slot still accepts a batch, but only one job generates.
        app.GEN_LOCK = app.ConcurrencyLock(1)
        app.ACCOUNT_POOL = app.AccountPoolManager(app.store)
        serial_release = threading.Event()
        serial_active = {"n": 0, "max": 0}

        def serial_generate(cookies, prompt, expect, timeout, expires=None, account_id=None,
                            on_progress=None, reference_image=None, **kwargs):
            serial_active["n"] += 1
            serial_active["max"] = max(serial_active["max"], serial_active["n"])
            if not serial_release.wait(4):
                raise RuntimeError("serial fixture timeout")
            path = folder / f"serial-{account_id}-{time.time_ns()}.png"
            path.write_bytes(b"serial-image")
            serial_active["n"] -= 1
            return {"filename": path.name, "kind": "image", "size": path.stat().st_size, "path": str(path)}

        serial_patches = [
            patch.object(app.engine, "start"),
            patch.object(app.engine, "generate", side_effect=serial_generate),
            patch.object(app.engine, "close_current_page"),
            patch.object(app.engine, "reset_thread"),
            patch.object(app, "_renew_and_persist", return_value=None),
            patch.object(app, "_sync_cookies", return_value={"synced": 0}),
            patch.object(app.store, "mark"),
        ]
        for item in serial_patches:
            item.start()
        try:
            serial_ids = []
            for i in range(3):
                created = artist.post("/api/tasks/image", headers={**web, "Idempotency-Key": f"serial-{i}"},
                                      json={"prompt": f"serial {i}", "size": "1:1"})
                assert created.status_code == 202, created.text
                serial_ids.append(created.json()["id"])
            _wait(lambda: serial_active["n"] == 1)
            time.sleep(0.15)
            assert serial_active["max"] == 1
            bodies = [artist.get("/api/tasks/" + tid, headers=web).json()["status"] for tid in serial_ids]
            assert bodies.count("processing") == 1, bodies
            assert bodies.count("queued") == 2, bodies
            serial_release.set()
            for tid in serial_ids:
                _wait(lambda tid=tid: artist.get("/api/tasks/" + tid, headers=web).json()["status"] == "completed")
            print("PASS concurrency=1 queues extra canvas images without overlapping sessions")
        finally:
            serial_release.set()
            for item in reversed(serial_patches):
                item.stop()

        # Result delivery: Muse file is ready, cookie sync is still running.
        app.GEN_LOCK = app.ConcurrencyLock(1)
        app.ACCOUNT_POOL = app.AccountPoolManager(app.store)
        sync_entered = threading.Event()
        sync_release = threading.Event()
        media = folder / "ready.png"
        media.write_bytes(b"already-on-muse")

        def ready_generate(*args, **kwargs):
            return {"filename": media.name, "kind": "image", "size": media.stat().st_size, "path": str(media)}

        def slow_sync(account_id):
            sync_entered.set()
            assert sync_release.wait(3), "cookie sync was not released"
            return {"synced": 0}

        delivery_patches = [
            patch.object(app.engine, "start"),
            patch.object(app.engine, "generate", side_effect=ready_generate),
            patch.object(app.engine, "close_current_page"),
            patch.object(app.engine, "reset_thread"),
            patch.object(app, "_renew_and_persist", return_value=None),
            patch.object(app, "_sync_cookies", side_effect=slow_sync),
            patch.object(app.store, "mark"),
        ]
        for item in delivery_patches:
            item.start()
        try:
            t0 = time.monotonic()
            created = artist.post("/api/tasks/image", headers={**web, "Idempotency-Key": "delivery"},
                                  json={"prompt": "show immediately", "size": "1:1"})
            assert created.status_code == 202, created.text
            tid = created.json()["id"]
            assert sync_entered.wait(2), "generation never reached cookie sync"
            task = artist.get("/api/tasks/" + tid, headers=web).json()
            elapsed = time.monotonic() - t0
            assert task["status"] == "completed", task
            assert task["url"] == "/api/media/ready.png"
            assert artist.get(task["url"]).content == b"already-on-muse"
            assert elapsed < 1.0, elapsed
            print(f"PASS result visible before cookie sync ({elapsed:.3f}s)")
        finally:
            sync_release.set()
            for item in reversed(delivery_patches):
                item.stop()

        # Admission is higher than the old 8-job cap.
        held = []
        hold = threading.Event()

        def blocked(prompt, kind, timeout, **kwargs):
            hold.wait(3)
            path = folder / f"hold-{threading.get_ident()}.png"
            path.write_bytes(b"held")
            return {"filename": path.name, "kind": "image", "size": 4}, "fixture"

        with patch.object(app, "_run_generation", side_effect=blocked):
            for i in range(12):
                created = artist.post("/api/tasks/image", headers={**web, "Idempotency-Key": f"admit-{i}"},
                                      json={"prompt": f"admit {i}", "size": "1:1"})
                assert created.status_code == 202, (i, created.text)
                held.append(created.json()["id"])
            print("PASS canvas can admit more than eight unfinished image jobs")
            hold.set()
            for tid in held:
                _wait(lambda tid=tid: artist.get("/api/tasks/" + tid, headers=web).json()["status"] in ("completed", "failed"))

    print("PASS canvas concurrency and result delivery")


if __name__ == "__main__":
    run()
