"""Offline browser test. Requires a built UI, Python Playwright, Chromium and FFmpeg."""
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
IMAGE, VIDEO, MEDIA = "/v1/images/tasks", "/v1/videos", "/v1/media/"


def test_canvas(page, directory):
    errors, posts, delayed = [], [], []
    states = {}
    page.on("pageerror", lambda error: errors.append(str(error)))

    # Accelerate polling separately from elapsed time. Do not advance auth timers.
    page.add_init_script("""
        const now = Date.now, delay = window.setTimeout;
        Date.now = () => now() + Number(sessionStorage.getItem('testOffset'));
        window.setTimeout = (fn, ms, ...rest) =>
          delay(fn, [3000,5000,6000,12000,15000].includes(ms) ? 160 : ms, ...rest);
        localStorage.setItem('muse2api_lang','zh');
        localStorage.setItem('muse2api_key','fixture');
    """)

    def fixture(route):
        req = route.request
        path = urlsplit(req.url).path
        if path == "/":
            return route.fulfill(path=ROOT / "admin.html")
        if path.startswith("/admin/"):
            data = {
                "/admin/accounts": {"accounts": [], "stats": {"total": 0, "healthy": 0}},
                "/admin/status": {"browser_running": True, "media_count": 0, "status": "ok"},
                "/admin/apikey": {"api_key": "fixture"},
                "/admin/repo/status": {"up_to_date": True, "recent_commits": []},
            }
            return route.fulfill(json=data.get(path, {}))
        if path in [IMAGE, VIDEO] and req.method == "POST":
            posts.append(req.post_data_json)
            uid = f"task_{len(posts)}"
            states[uid] = "queued"
            result = {"id": uid, "status": "queued"}
            if len(posts) == 1:
                assert req.headers.get("idempotency-key")
                delayed.append((route, result))
                return
            return route.fulfill(json=result)
        if path.startswith(MEDIA):
            return route.fulfill(path=directory / Path(path).name)
        if "/task_" in path:
            assert req.method == "GET"
            uid = path.split("/")[-1]
            status = states[uid]
            if isinstance(status, int):
                return route.fulfill(status=status, json={"error": "temporary"})
            prompt = posts[int(uid[5:]) - 1]["prompt"]
            result = {"id": uid, "prompt": prompt, "status": status}
            if status == "failed":
                result["error"] = "Generation failed"
            if status == "completed":
                url = MEDIA + ("video.webm" if path.startswith(VIDEO) else "image.png")
                result.update(url=url, result={"url": url}, data=[{"url": url}])
            return route.fulfill(json=result)
        route.abort()

    page.route("**/*", fixture)
    page.goto("https://studio.test/")
    page.wait_for_selector("#keyBox.ok")
    page.click("[data-t=play]")
    page.click('[data-example="1"]')
    with page.expect_request(lambda req: req.method == "POST" and urlsplit(req.url).path == IMAGE):
        page.click(".mc-submit")
    expect(page.locator('[data-phase="connecting"] .mc-breathe')).to_be_visible()
    route, first = delayed.pop()
    route.fulfill(json=first)
    expect(page.locator('[data-phase="queued"]')).to_have_count(1)

    page.click("[data-cmd=video]")
    prompt = page.locator(".mc-dock textarea")
    prompt.fill("A sailboat at sunset")
    page.select_option(".mc-duration", "12")
    page.select_option(".mc-ratio", "21:9")
    page.set_input_files(".mc-dock input", directory / "image.png")
    expect(page.locator(".mc-ref")).to_be_visible()
    page.click(".mc-submit")
    expect(page.locator('[data-phase="queued"]')).to_have_count(2)
    assert posts[1]["size"] == "21:9" and posts[1]["duration"] == 12
    assert posts[1]["reference_image"].startswith("data:image/")

    page.evaluate("sessionStorage.setItem('testOffset', '985000')")
    states["task_1"] = "processing"
    expect(page.locator('[data-phase="generating"] .mc-time')).to_have_text(re.compile("^16:"))
    page.click("[data-phase=queued] [data-cmd=pause]")
    expect(page.locator("[data-phase=paused]")).to_have_count(1)
    prompt.fill("Draft video")
    page.click("[data-cmd=image]")
    prompt.fill("Draft image")
    page.click("[data-phase=generating] [data-cmd=json]")
    expect(page.locator("#playDetails pre")).to_contain_text("task_1")
    page.keyboard.press("Escape")
    page.click("[data-t=media]")
    page.click("[data-t=play]")
    saved = page.evaluate("sessionStorage.getItem('muse2api:board:1')")
    assert "task_1" in saved and "sailboat" not in saved and "base64" not in saved
    expect(prompt).to_have_value("Draft image")
    page.click("[data-cmd=video]")
    expect(prompt).to_have_value("Draft video")
    assert page.url.endswith("#canvas")
    page.reload()
    expect(page.locator("[data-phase=paused]")).to_be_visible()
    expect(page.locator("[data-phase=generating]")).to_be_visible()
    page.click("[data-cmd=resume]")
    expect(page.locator("[data-phase=queued]")).to_have_count(1)

    states["task_1"] = 503
    expect(page.locator("[data-phase=retrying]")).to_have_count(1)
    expect(page.locator("[data-phase=paused]")).to_have_count(1)
    states["task_1"] = states["task_2"] = "completed"
    page.click("[data-cmd=resume]")
    expect(page.locator("[data-phase=done]")).to_have_count(2)
    for tag in ("img", "video"):
        page.locator(f".mc-preview:has({tag})").click()
        expect(page.locator(f"dialog.mc-lightbox {tag}")).to_be_visible()
        page.keyboard.press("Escape")
    page.click("[data-cmd=animate]")
    expect(page.locator("[data-cmd=video]")).to_have_attribute("aria-pressed", "true")
    expect(page.locator(".mc-ref")).to_be_visible()
    page.click("[data-cmd=image]")
    expect(page.locator(".mc-ref")).not_to_be_visible()
    page.click("[data-cmd=video]")
    expect(page.locator(".mc-ref")).to_be_visible()
    page.locator("[data-cmd=reuse]").first.click()
    assert prompt.input_value() and len(posts) == 2

    page.click(".mc-submit")
    expect(page.locator("[data-phase=queued]")).to_have_count(1)
    states["task_3"] = "failed"
    expect(page.locator("[data-phase=failed]")).to_have_count(1)
    for width in (320, 390, 768):
        page.set_viewport_size({"width": width, "height": 840})
        page.click("[data-cmd=fit]")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert len(posts) == 3 and not errors, errors


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        path = Path(tmp)
        for name in ("video.webm", "image.png"):
            subprocess.run([
                "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=64x64:d=1",
                "-threads", "1", "-frames:v", "1", str(path / name),
            ], check=True)
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        test_canvas(browser.new_page(locale="zh-CN"), path)
        browser.close()
        print("Canvas checks passed")
