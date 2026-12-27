"""Studio canvas API: extend, multi-reference, queue position, canvas isolation."""
from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def _wait(client, path, headers):
    for _ in range(120):
        res = client.get(path, headers=headers)
        assert res.status_code == 200, res.text
        if res.json()["status"] in ("completed", "failed"):
            return res.json()
        time.sleep(0.02)
    raise AssertionError(res.text)


def run():
    with tempfile.TemporaryDirectory() as tmp:
        os.environ.update(MUSE2API_HOME=tmp, MUSE2API_PROFILE_ROOT=tmp,
                          MUSE2API_KEY="fixture-only", MUSE2API_PUBLIC_BASE="",
                          MUSE2API_CONCURRENCY="1")
        folder = Path(tmp) / "data/media"
        folder.mkdir(parents=True)
        import app

        password = "studio-password"
        web = {"X-Studio": "1"}
        owner, artist, other = TestClient(app.app), TestClient(app.app), TestClient(app.app)
        app.site.create_user("owner", password, owner=True)
        assert owner.post("/api/auth/login", headers=web,
                          json={"name": "owner", "password": password}).status_code == 200
        for client, name in ((artist, "painter"), (other, "other")):
            assert client.post("/api/auth/register", headers=web,
                               json={"name": name, "password": password}).status_code == 201
            uid = next(u["id"] for u in owner.get("/admin/users").json()["users"] if u["name"] == name)
            assert owner.post("/admin/users/" + uid, headers=web, json={"action": "approve"}).status_code == 200
            assert client.post("/api/auth/login", headers=web,
                               json={"name": name, "password": password}).status_code == 200

        clip_src = Path(tmp) / "clip.mp4"
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=160x90:d=4",
                        "-pix_fmt", "yuv420p", str(clip_src)], check=True)
        seen = []
        hold = {"n": 0}

        def generator(prompt, kind, timeout, **kwargs):
            refs = kwargs.get("reference_images") or []
            seen.append({"prompt": prompt, "kind": kind, "refs": refs})
            if "HOLD" in prompt:
                hold["n"] += 1
                time.sleep(0.4)
            name = f"{len(seen)}.{'mp4' if kind == 'video' else 'png'}"
            if kind == "image":
                (folder / name).write_bytes(b"\x89PNG\r\n\x1a\n" + b"canvas-feature")
            else:
                (folder / name).write_bytes(clip_src.read_bytes())
            return {"filename": name, "kind": kind, "size": (folder / name).stat().st_size}, "fixture"

        app._run_generation = generator
        png = ("data:image/png;base64,"
               "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
        created = artist.post("/api/tasks/image", headers=web, json={
            "prompt": "two refs", "size": "1:1",
            "reference_image": png, "reference_images": [png]})
        assert created.status_code == 202, created.text
        image = _wait(artist, "/api/tasks/" + created.json()["id"], web)
        assert image["status"] == "completed"
        assert len(seen[-1]["refs"]) == 2
        print("PASS studio accepts multiple uploaded references")

        video = artist.post("/api/tasks/video", headers=web,
                            json={"prompt": "boat moves", "size": "16:9", "duration": 6})
        clip = _wait(artist, "/api/tasks/" + video.json()["id"], web)
        extended = artist.post("/api/tasks/video", headers=web, json={
            "prompt": "船继续向前", "size": "16:9", "duration": 6,
            "video_mode": "extend", "reference_media": clip["url"]})
        assert extended.status_code == 202, extended.text
        done = _wait(artist, "/api/tasks/" + extended.json()["id"], web)
        assert done["status"] == "completed", done
        assert done.get("source_media") == clip["url"]
        assert done.get("video_mode") == "extend"
        assert "续拍" in seen[-1]["prompt"] or "Continue seamlessly" in seen[-1]["prompt"]
        print("PASS video extend attaches the owned clip and records the source")

        stolen = other.post("/api/tasks/video", headers=web, json={
            "prompt": "偷续", "size": "16:9", "duration": 6,
            "video_mode": "extend", "reference_media": clip["url"]})
        assert stolen.status_code == 404
        too_many = artist.post("/api/tasks/image", headers=web, json={
            "prompt": "too many", "size": "1:1",
            "reference_images": [png] * 11})
        assert too_many.status_code == 422
        print("PASS ownership checks and the 10-reference limit still apply")

        first = artist.post("/api/tasks/image", headers=web, json={"prompt": "HOLD one", "size": "1:1"})
        second = artist.post("/api/tasks/image", headers=web, json={"prompt": "HOLD two", "size": "1:1"})
        third = artist.post("/api/tasks/image", headers=web, json={"prompt": "queued three", "size": "1:1"})
        queued = artist.get("/api/tasks/" + third.json()["id"], headers=web).json()
        if queued["status"] == "queued":
            assert "queue_ahead" in queued and "wait_reason" in queued
            assert "HOLD" not in queued["wait_reason"]
            assert queued["queue_ahead"] >= 1
        for item in (first, second, third):
            _wait(artist, "/api/tasks/" + item.json()["id"], web)
        print("PASS queued studio tasks expose a wait reason without other prompts")

        canvas = {"version": 1, "title": "我的画布", "items": [], "drafts": {"image": {"prompt": "草稿"}, "video": {"prompt": ""}}}
        assert artist.put("/api/canvas", headers=web, json=canvas).status_code == 200
        mine = artist.get("/api/canvas", headers=web).json()["canvas"]
        assert mine["title"] == "我的画布"
        assert other.get("/api/canvas", headers=web).json()["canvas"] is None
        print("PASS canvas state is stored per signed-in user")

        playground = (ROOT / "web/js/playground.js").read_text(encoding="utf-8")
        frames = (ROOT / "web/canvas/frames.js").read_text(encoding="utf-8")
        composer = (ROOT / "web/canvas/composer.js").read_text(encoding="utf-8")
        assert "video_mode" in playground and "resubmit" in playground
        assert "续拍" in frames and "对照原作" in frames and "下载所选" in frames
        assert "extend(" in composer and "reference_images" in composer
        print("PASS canvas exposes extend, compare, batch download and resubmit")
    print("PASS studio canvas features")


if __name__ == "__main__":
    run()
