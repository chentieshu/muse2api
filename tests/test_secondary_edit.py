"""Canvas secondary edits reuse a stored result as the Muse source. No live account."""
import base64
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
    for _ in range(100):
        res = client.get(path, headers=headers)
        assert res.status_code == 200, res.text
        if res.json()["status"] in ("completed", "failed"):
            return res.json()
        time.sleep(0.02)
    raise AssertionError(res.text)


def run():
    with tempfile.TemporaryDirectory() as tmp:
        os.environ.update(MUSE2API_HOME=tmp, MUSE2API_PROFILE_ROOT=tmp,
                          MUSE2API_KEY="fixture-only", MUSE2API_PUBLIC_BASE="")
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

        def generator(prompt, kind, timeout, **kwargs):
            refs = kwargs.get("reference_images") or []
            seen.append({"prompt": prompt, "kind": kind, "refs": refs})
            name = f"{len(seen)}.{'mp4' if kind == 'video' else 'png'}"
            if kind == "image":
                (folder / name).write_bytes(b"\x89PNG\r\n\x1a\n" + b"edit-image")
            else:
                (folder / name).write_bytes(clip_src.read_bytes())
            return {"filename": name, "kind": kind, "size": (folder / name).stat().st_size}, "fixture"

        app._run_generation = generator
        created = artist.post("/api/tasks/image", headers=web,
                              json={"prompt": "a red boat", "size": "1:1"})
        assert created.status_code == 202, created.text
        image = _wait(artist, "/api/tasks/" + created.json()["id"], web)
        assert image["status"] == "completed"

        edited = artist.post("/api/tasks/image", headers=web, json={
            "prompt": "把船改成蓝色", "size": "1:1", "edit": True,
            "reference_media": image["url"]})
        assert edited.status_code == 202, edited.text
        result = _wait(artist, "/api/tasks/" + edited.json()["id"], web)
        assert result["status"] == "completed", result
        assert seen[-1]["kind"] == "image"
        assert seen[-1]["refs"] and seen[-1]["refs"][0].startswith("data:image/png;base64,")
        assert "请编辑 @Image1" in seen[-1]["prompt"] and "把船改成蓝色" in seen[-1]["prompt"]
        assert base64.b64decode(seen[-1]["refs"][0].split(",", 1)[1]).startswith(b"\x89PNG")
        print("PASS image edit reuploads the stored result and asks Muse to change only the request")

        stolen = other.post("/api/tasks/image", headers=web, json={
            "prompt": "偷改", "size": "1:1", "edit": True, "reference_media": image["url"]})
        assert stolen.status_code == 404, stolen.text
        missing = artist.post("/api/tasks/image", headers=web, json={
            "prompt": "没有原图", "size": "1:1", "edit": True})
        assert missing.status_code == 400, missing.text
        print("PASS image edit stays inside the owner's stored media")

        video = artist.post("/api/tasks/video", headers=web,
                            json={"prompt": "boat moves", "size": "16:9", "duration": 6})
        assert video.status_code == 202, video.text
        clip = _wait(artist, "/api/tasks/" + video.json()["id"], web)
        assert clip["status"] == "completed", clip
        revised = artist.post("/api/tasks/video", headers=web, json={
            "prompt": "把天空改成黄昏，动作保持不变", "size": "16:9", "duration": 6,
            "video_mode": "edit", "reference_media": clip["url"]})
        assert revised.status_code == 202, revised.text
        done = _wait(artist, "/api/tasks/" + revised.json()["id"], web)
        assert done["status"] == "completed", done
        assert seen[-1]["kind"] == "video"
        assert seen[-1]["refs"] and seen[-1]["refs"][0].startswith("data:video/")
        assert "视频编辑任务" in seen[-1]["prompt"] and "不要接着它往下拍" in seen[-1]["prompt"]
        assert "黄昏" in seen[-1]["prompt"]
        print("PASS video edit attaches the stored clip and marks the job as an edit, not a continuation")

        playground = (ROOT / "web/js/playground.js").read_text(encoding="utf-8")
        frames = (ROOT / "web/canvas/frames.js").read_text(encoding="utf-8")
        assert "reference_media" in playground and "video_mode" in playground
        assert "修改图片" in frames and "修改视频" in frames and "续拍" in frames
        print("PASS canvas exposes separate image and video revise actions")
    print("PASS secondary image and video edits")


if __name__ == "__main__":
    run()
