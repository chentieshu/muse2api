"""Test the standalone workspace in Chromium against a temporary FastAPI instance.

Requires Playwright, Chromium and ffmpeg. No external requests or live Muse accounts.
"""
import argparse
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from pathlib import Path

import uvicorn
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def run(tmp, screenshots):
    os.environ.update(MUSE2API_HOME=tmp, MUSE2API_PROFILE_ROOT=tmp, MUSE2API_KEY="browser-fixture")
    import app
    app.site.create_user("owner", "test-owner-password", owner=True)
    app._check_update_sync = lambda *a, **kw: {"up_to_date": True, "has_update": False, "recent_commits": []}
    release = threading.Event()
    calls = []
    for ext in ("webm", "png"):
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=240x160:d=1",
                        "-threads", "1", "-frames:v", "4" if ext=="webm" else "1",
                        tmp+"/sample."+ext], check=True)

    def generate(prompt, kind, timeout, **kwargs):
        calls.append((kind, len(kwargs.get("reference_images") or [])))
        if kind == "image":
            kwargs["on_acquired"]()
        if not release.wait(30):
            raise RuntimeError("fixture timeout")
        if "FAIL" in prompt:
            raise RuntimeError(
                "找不到上传控件；页面尚未就绪，未确认会话失效 "
                "hatch_sess=SUPERSECRETCOOKIEVALUE")
        ext = "png" if kind=="image" else "webm"
        p = Path(app.CFG.media_dir) / (uuid.uuid4().hex+"."+ext)
        shutil.copyfile(tmp+"/sample."+ext,p)
        return {"filename": p.name, "kind": kind, "size": p.stat().st_size}, "fixture-private"

    app._run_generation = generate
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    base = "http://127.0.0.1:" + str(sock.getsockname()[1])
    server = uvicorn.Server(uvicorn.Config(app.app, lifespan="off", log_level="warning"))
    thread = threading.Thread(target=server.run, kwargs={"sockets":[sock]}, daemon=True)
    thread.start()
    try:
        for _ in range(100):
            if server.started:
                break
            time.sleep(.03)
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
            errors, submissions = [], []
            def page_for(name, password):
                page = browser.new_page(locale="zh-CN", viewport={"width":1400,"height":900})
                page.set_default_timeout(6000)
                page.on("pageerror", lambda e: errors.append(str(e)))
                page.on("request", lambda r: submissions.append(r.url)
                        if r.method=="POST" and "/api/tasks/" in r.url else None)
                page.add_init_script("""
                  const delay = window.setTimeout, now = Date.now;
                  Date.now = () => now()+Number(sessionStorage.getItem('offset'));
                  window.setTimeout = (fn,ms,...args) =>
                    delay(fn,[600,900,1000,1400,2000,4000,8000,15000].includes(ms)?200:ms,...args);
                """)
                page.route("**/*", lambda route: route.continue_()
                           if route.request.url.startswith(base+"/") else route.abort())
                # The real provider pool stays empty throughout this test.
                page.route(base+"/readyz", lambda route: route.fulfill(json={"status":"ready"}))
                page.goto(base)
                page.fill("#auth [name=name]", name)
                page.fill("#auth [name=password]", password)
                return page
            def snap(page, name):
                if screenshots:
                    page.mouse.move(1, 1)
                    page.wait_for_timeout(220)
                    page.screenshot(path=screenshots/(name+".png"))
            owner = page_for("owner", "test-owner-password")
            assert owner.title() == "lvovl · 创作工作台"
            expect(owner.locator("#auth .brand")).to_have_text("lvovl")
            owner.click("#enter")
            expect(owner.locator("aside .brand")).to_have_text("lvovl")
            owner.click("#console")
            expect(owner).to_have_title("lvovl · 工作台管理")
            expect(owner.locator(".logo")).to_contain_text("lvovl")
            owner.wait_for_function("document.querySelector('.logo img')?.naturalWidth > 0")
            member = page_for("creator", "studio-fixture-pass")
            member.locator("#auth [name=name]").fill("")
            member.locator("#auth [name=password]").fill("")
            snap(member,"signin")
            member.click("#switch")
            member.fill("#auth [name=name]","creator")
            member.fill("#auth [name=password]","studio-fixture-pass")
            member.click("#enter")
            expect(member.locator("#message")).to_contain_text("申请已提交")
            owner.click("[data-t=users]")
            owner.wait_for_selector("[data-action=approve]")
            owner.wait_for_timeout(400)
            snap(owner,"members")
            owner.click("[data-action=approve]")
            owner.wait_for_selector("[data-action=disable]")
            member.fill("#auth [name=password]","studio-fixture-pass")
            member.click("#enter")
            expect(member.locator("#console")).to_be_hidden()
            expect(member.locator("#playBoard")).to_be_visible()
            member.wait_for_timeout(200)
            member.wait_for_function("""document.querySelector('aside .brand img')?.naturalWidth > 0 &&
                document.querySelectorAll('.mc-sample img').length === 3 &&
                [...document.querySelectorAll('.mc-sample img')].every(i=>i.naturalWidth)""")
            snap(member,"canvas")
            member.set_viewport_size({"width":390,"height":840})
            snap(member,"mobile")
            member.set_viewport_size({"width":1400,"height":900})
            member.click("[data-example='1']")
            member.click(".mc-floating [data-cmd=animate]")
            expect(member.locator(".mc-model small")).to_have_text("图生视频")
            snap(member,"video")
            member.click("[data-cmd=clear]")
            member.click("[data-cmd=image]")
            member.keyboard.press("Escape")
            member.click("[data-cmd=dismiss-examples]")
            member.click(".mc-submit")
            member.wait_for_selector("[data-phase=generating]")
            member.click("[data-cmd=video]")
            member.fill(".mc-dock textarea","月光下的帆船，镜头缓慢推进")
            member.select_option(".mc-duration","12")
            member.click("[data-ratio='21:9']")
            with member.expect_file_chooser() as chooser:
                member.click(".mc-dock [data-cmd=add]")
            chooser.value.set_files({"name":"林间泛舟.webp", "mimeType":"image/webp",
                                     "buffer":(ROOT/"web/canvas/prints/print1.webp").read_bytes()})
            member.wait_for_selector(".mc-ref")
            member.click(".mc-submit")
            member.wait_for_selector("[data-phase=queued]")
            member.evaluate("sessionStorage.setItem('offset',985000)")
            member.wait_for_function("document.querySelector('.mc-time').textContent.startsWith('16:')")
            member.click("[data-cmd=fit]")
            member.keyboard.press("Escape")
            snap(member,"waiting")
            member.set_viewport_size({"width":390,"height":840})
            member.click("[data-cmd=fit]")
            member.click("[data-cmd=arrange]")
            member.wait_for_timeout(300)
            snap(member,"mobile-waiting")
            member.set_viewport_size({"width":1400,"height":900})
            member.click("[data-cmd=undo]")
            member.click("[data-cmd=fit]")
            member.click("[data-phase=queued] [data-cmd=pause]")
            member.fill(".mc-dock textarea","下一个场景")
            member.click("[data-view=history]")
            expect(member.locator(".record")).to_have_count(2)
            member.click("[data-view=create]")
            expect(member.locator(".mc-dock textarea")).to_have_value("下一个场景")
            member.reload()
            member.wait_for_selector("[data-phase=paused]")
            expect(member.locator(".mc-dock textarea")).to_have_value("下一个场景")
            expect(member.locator(".mc-duration")).to_have_value("12")
            expect(member.locator("[data-ratio='21:9']")).to_have_attribute("aria-pressed","true")
            member.click("[data-cmd=resume]")
            member.wait_for_selector("[data-phase=queued]")
            member.click("[data-phase=queued] [data-cmd=pause]")
            errors_left = [5]
            def interrupt(route):
                if errors_left[0] and "/api/tasks/" in route.request.url and route.request.method=="GET":
                    errors_left[0]-=1
                    return route.fulfill(status=503,json={"detail":"临时不可用"})
                route.fallback()
            member.route("**/api/tasks/*",interrupt)
            member.wait_for_selector("[data-phase=retrying]")
            expect(member.locator("[data-phase=paused]")).to_have_count(2)
            errors_left[0]=0
            release.set()
            member.click(".mc-card[data-kind=video] [data-cmd=resume]")
            member.wait_for_selector(".mc-card[data-kind=video][data-phase=done]")
            # The image is complete on the server even though its query is paused.
            member.click("[data-view=works]")
            member.click("[data-filter=image]")
            member.click(".tile")
            member.locator("#details").get_by_role("button", name="放入画布").click()
            expect(member.locator("[data-phase=done]")).to_have_count(2)
            expect(member.locator(".mc-card.mc-job")).to_have_count(2)
            assert len(submissions)==2 and sorted(calls)==[("image",0),("video",1)]
            member.click("[data-cmd=fit]")
            for kind, tag in (("image","img"), ("video","video")):
                member.click(f".mc-card[data-phase=done][data-kind={kind}] [data-cmd=preview]")
                member.wait_for_function("document.querySelector('dialog[open] "+tag+"')?."+
                                         ("naturalWidth" if tag=="img" else "videoWidth")+" > 0")
                if kind=="video":
                    member.wait_for_function("document.querySelector('dialog[open] video')?.readyState >= 2")
                    member.click("[data-cmd=capture]")
                    expect(member.locator(".mc-card.mc-asset")).to_have_count(2)
                else:
                    member.keyboard.press("Escape")
            member.click("[data-cmd=fit]")
            member.click(".mc-card[data-phase=done][data-kind=image]")
            member.click("[data-cmd=animate]")
            member.wait_for_selector(".mc-ref")
            expect(member.locator(".mc-ref img")).to_have_attribute("src",member.locator(
                ".mc-card[data-phase=done][data-kind=image] img").get_attribute("src"))
            assert len(submissions)==2
            member.click("[data-view=works]")
            expect(member.locator(".tile")).to_have_count(2)
            member.click("[data-filter=image]")
            expect(member.locator(".tile")).to_have_count(1)
            member.click(".tile")
            member.locator("#details").get_by_role("button", name="转视频").click()
            member.wait_for_selector(".mc-ref")
            member.fill(".mc-dock textarea","FAIL")
            member.click(".mc-submit")
            member.wait_for_selector("[data-phase=failed]")
            failed_card = member.locator(".mc-card[data-phase=failed]")
            expect(failed_card.locator(".mc-placeholder small")).to_contain_text("找不到上传控件")
            failed_text = failed_card.inner_text()
            assert "请检查提示词和素材" not in failed_text, failed_text
            body = member.inner_text("body")
            assert "SUPERSECRETCOOKIEVALUE" not in body
            assert "hatch_sess=SUPERSECRETCOOKIEVALUE" not in body
            task = member.evaluate("""async () => {
                const jobs = await fetch('/api/tasks', {headers:{'X-Studio':'1'}}).then(r=>r.json());
                return jobs.tasks.find(t => t.status==='failed');
            }""")
            assert task and "找不到上传控件" in task["error"], task
            assert "SUPERSECRETCOOKIEVALUE" not in task["error"]
            assert "请检查提示词和素材" not in task["error"]
            expect(member.locator(".mc-floating [data-cmd=reuse]")).to_have_text("重新编辑")
            member.click(".mc-card[data-phase=failed] [data-cmd=reuse]")
            expect(member.locator(".mc-dock textarea")).to_have_value("FAIL")
            assert len(submissions)==3
            for width in (320,390,768):
                member.set_viewport_size({"width":width,"height":840})
                member.click("[data-cmd=fit]")
                assert member.evaluate("document.documentElement.scrollWidth<=innerWidth")
            owner.on("dialog",lambda d:d.accept())
            owner.click("[data-action=disable]")
            owner.wait_for_selector("[data-action=restore]")
            member.reload()
            member.wait_for_selector("#auth")
            assert len(submissions)==3 and not errors, errors
            browser.close()
            print("PASS workspace, approval, 16-minute wait, recovery, permissions, handoff, previews and mobile")
    finally:
        release.set()
        server.should_exit=True
        thread.join(4)
        sock.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--screenshots",type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as home:
        run(home,args.screenshots)
