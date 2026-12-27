"""Offline browser regression checks for the spatial editor. No Muse credentials."""
import math
import shutil
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from build_admin import WEB_DIR, build_html

ORIGIN = "https://lvovl.test"
PRINT = WEB_DIR / "canvas" / "prints" / "print0.webp"
PROMPT = "#mc-prompt"


class Workspace:
    def __init__(self, browser, touch=False):
        self.html = build_html(WEB_DIR / "workspace.html")
        self.account = dict(id="member", name="creator", image=True, video=True, role="member")
        self.ready = False
        self.gallery = []
        self.errors = []
        self.posts = []
        self.page = p = browser.new_page(
            locale="zh-CN", has_touch=touch, viewport={"width": 390, "height": 844} if touch
            else {"width": 1440, "height": 900})
        p.set_default_timeout(4000)
        p.on("pageerror", lambda e: self.errors.append(str(e)))
        p.route("**/*", self.serve)
        p.goto(ORIGIN)
        self.loaded()

    def serve(self, route):
        path = urlsplit(route.request.url).path
        if not route.request.url.startswith(ORIGIN+"/"):
            self.errors.append("Unexpected external request")
            return route.abort()
        if path == "/":
            return route.fulfill(content_type="text/html; charset=utf-8", body=self.html)
        if path == "/api/auth/me":
            return route.fulfill(json={"user": self.account})
        if path == "/readyz":
            return route.fulfill(json={"status": "ready" if self.ready else "unavailable"})
        if path == "/api/tasks":
            return route.fulfill(json={"tasks": []})
        if path == "/api/media":
            return route.fulfill(json={"media": self.gallery})
        if path == "/api/canvas":
            if route.request.method == "PUT":
                return route.fulfill(json={"ok": True, "savedAt": 1})
            return route.fulfill(json={"canvas": None})
        if path == "/api/media/print.webp":
            return route.fulfill(content_type="image/webp", body=PRINT.read_bytes())
        if route.request.method == "POST" and path in ("/api/tasks/image", "/api/tasks/video"):
            self.posts.append((path, route.request.post_data_json))
            return route.abort()
        self.errors.append("Unexpected request "+path)
        return route.abort()

    def loaded(self):
        self.page.wait_for_function("playBoard.loaded && !playBoard.composer.checking")

    def reload(self):
        self.page.reload()
        self.loaded()

    def close(self):
        assert not self.errors, self.errors
        self.page.close()

    def cmd(self, name, scope=""):
        self.page.click(f"{scope} [data-cmd='{name}']:visible")

    def state(self):
        return self.page.evaluate("""() => playBoard.scene.items.map(({id,x,y,w,h})=>({id,x,y,w,h}))""")

    def drag(self, selector, dx, dy):
        p = self.page
        bounds = p.locator(selector).bounding_box()
        x, y = bounds["x"] + bounds["width"]/2, bounds["y"] + bounds["height"]/2
        p.mouse.move(x, y)
        p.mouse.down()
        p.mouse.move(x+dx, y+dy, steps=6)
        p.mouse.up()


def desktop(w):
    p = w.page
    first, second = "[data-example='0']", "[data-example='1']"
    expect(p.locator(".mc-submit")).to_be_disabled()
    expect(p.locator(".mc-setup")).to_be_hidden()
    expect(p.locator("#console")).to_be_hidden()
    p.dblclick(first)
    expect(p.locator(".mc-lightbox[open] img")).to_be_visible()
    p.keyboard.press("Escape")
    w.cmd("rename")
    p.fill(".mc-name", "山野分镜")
    p.press(".mc-name", "Enter")
    p.keyboard.press("Escape")
    p.mouse.move(95, 248)
    p.keyboard.down("Shift")
    p.mouse.down()
    p.mouse.move(804, 370, steps=6)
    expect(p.locator(".mc-marquee")).to_be_visible()
    p.mouse.up()
    p.keyboard.up("Shift")
    expect(p.locator(".mc-selected")).to_have_count(2)
    original = w.state()
    w.cmd("tidy")
    assert w.state()[-1] == original[-1]
    w.cmd("undo")
    assert w.state() == original
    w.cmd("layers")
    p.locator(".mc-layer-list button").last.click()
    w.cmd("to-front")
    assert w.state()[-1] == original[0]
    w.cmd("close-menu")
    w.cmd("undo")
    assert w.state() == original
    p.keyboard.press("Control+a")
    expect(p.locator(".mc-selected")).to_have_count(3)
    p.keyboard.press("Escape")
    p.click(first)
    p.click(second, modifiers=["Shift"])
    expect(p.locator(".mc-selected")).to_have_count(2)
    original = w.state()
    w.drag(first, 38, -51)
    moved = w.state()
    assert moved[0]["x"] > original[0]["x"] and moved[1]["x"] > original[1]["x"]
    assert moved[2] == original[2]
    p.keyboard.press("Control+z")
    assert w.state() == original
    p.keyboard.press("Control+Shift+z")
    assert w.state() == moved
    p.click(first)
    w.drag(first+" [data-handle=br]", -50, -30)
    resized = w.state()
    assert resized[0]["w"] < moved[0]["w"]
    assert math.isclose(resized[0]["w"]/resized[0]["h"], 4/3)
    w.cmd("fit")
    assert w.state() == resized
    before = p.evaluate("playBoard.scene.world(250,400)")
    zoom = p.evaluate("playBoard.scene.zoom")
    p.mouse.move(250, 400)
    p.mouse.wheel(0, -100)
    p.wait_for_function("z=>playBoard.scene.zoom>z", arg=zoom)
    after = p.evaluate("playBoard.scene.world(250,400)")
    assert all(math.isclose(before[key], after[key], abs_tol=.001) for key in ("x", "y"))
    w.cmd("fit")
    w.cmd("animate")
    expect(p.locator(".mc-model small")).to_have_text("图生视频")
    base_prompt = p.input_value(PROMPT)
    p.click("[data-role=subject]")
    assert p.input_value(PROMPT).startswith("沿用 @Image1")
    p.click("[data-role=style]")
    assert p.input_value(PROMPT).count("@Image1") == 1
    p.click("[data-role=start]")
    expect(p.locator(PROMPT)).to_have_value(base_prompt)
    p.select_option(".mc-duration", "30")
    p.click("[data-ratio='9:16']")
    w.cmd("shots")
    assert "20–30 秒" in p.input_value(".mc-dialog textarea")
    w.cmd("confirm")
    p.press(PROMPT, "Control+Enter")
    assert not w.posts
    w.cmd("draft")
    assert w.state()[:3] == resized
    draft = w.state()[3]
    assert math.isclose(draft["w"]/draft["h"], 9/16)
    expect(p.locator(".mc-links path")).to_have_count(1)
    expect(p.locator(".mc-ghost")).to_have_count(1)
    w.reload()
    expect(p.locator("article.mc-draft")).to_have_count(1)
    p.click("article.mc-draft")
    w.cmd("edit-draft")
    w.cmd("image")
    w.cmd("video")
    expect(p.locator("[data-cmd=draft]")).to_contain_text("更新草稿")
    p.fill(PROMPT, "剪影，慢慢推进")
    w.cmd("draft")
    expect(p.locator("article.mc-draft")).to_have_count(1)
    expect(p.locator(".mc-brief p")).to_have_text("剪影，慢慢推进")
    w.cmd("note")
    p.fill(".mc-dialog textarea", "镜头 03 <img src='test'>")
    w.cmd("confirm")
    expect(p.locator(".mc-note-body img")).to_have_count(0)
    w.cmd("reuse")
    expect(p.locator(PROMPT)).to_have_value("镜头 03 <img src='test'>")
    before = w.state()
    w.cmd("arrange")
    assert w.state() != before
    w.cmd("undo")
    assert w.state() == before
    w.cmd("image")
    p.fill(PROMPT, "不要自动覆盖")
    w.cmd("pick")
    p.click(second)
    expect(p.locator(".mc-ref b")).to_have_text("林间泛舟")
    expect(p.locator(PROMPT)).to_have_value("不要自动覆盖")
    w.cmd("clear")
    with p.expect_file_chooser() as chooser:
        w.cmd("add")
    chooser.value.set_files(str(PRINT))
    expect(p.locator(".mc-ref b")).to_have_text(PRINT.name)
    expect(p.locator(".mc-asset")).to_have_count(1)
    w.cmd("plus")
    camera = p.evaluate("playBoard.scene.camera")
    before = w.state()
    p.click("[data-view=history]")
    w.reload()
    p.click("[data-view=create]")
    expect(p.locator(".mc-title strong")).to_have_text("山野分镜")
    expect(p.locator(".mc-ref b")).to_have_text(PRINT.name)
    p.wait_for_function("document.querySelector('.mc-ref img').naturalWidth > 0")
    p.wait_for_function("!playBoard.scene.pendingCamera")
    restored = p.evaluate("playBoard.scene.camera")
    assert all(math.isclose(camera[k], restored[k], abs_tol=.001) for k in ("cx", "cy", "zoom"))
    assert w.state() == before
    w.cmd("video")
    expect(p.locator(PROMPT)).to_have_value("镜头 03 <img src='test'>")
    expect(p.locator(".mc-duration")).to_have_value("30")
    w.cmd("image")
    expect(p.locator(PROMPT)).to_have_value("不要自动覆盖")
    w.cmd("options")
    w.cmd("clear-board")
    w.cmd("confirm")
    expect(p.locator(".mc-empty")).to_be_visible()
    w.cmd("undo")
    assert w.state() == before
    w.account.update(id="other", video=False)
    w.reload()
    expect(p.locator(".mc-title strong")).to_have_text("未命名画布")
    expect(p.locator("[data-cmd=video]")).to_be_disabled()
    expect(p.locator(".mc-ref")).to_be_hidden()
    expect(p.locator(PROMPT)).to_have_value("")
    assert len(w.state()) == 3 and not w.posts
    print("PASS marquee, layers, resize, zoom, fit, undo, drafts, references, offline mode and local isolation")


def uncertain_submission(w):
    p = w.page
    w.ready = True
    w.cmd("refresh")
    expect(p.locator(".mc-setup")).to_be_hidden()
    expect(p.locator(".mc-submit")).to_be_enabled()
    p.click("[data-example='2']")
    w.cmd("animate")
    p.fill(PROMPT, "一次提交")
    p.click("[data-role=style]")
    p.select_option(".mc-duration", "4")
    w.cmd("shots")
    assert "2–4 秒" in p.input_value(".mc-dialog textarea")
    w.cmd("confirm")
    p.click(".mc-submit")
    expect(p.locator("article[data-phase=failed]")).to_have_count(1)
    assert len(w.posts) == 1
    path, body = w.posts[0]
    assert path == "/api/tasks/video"
    assert body["reference_image"].startswith("data:image/webp;base64,")
    assert body["duration"] == 4 and body["size"] == "16:9"
    assert body["prompt"].startswith("参考 @Image1") and "一次提交" in body["prompt"]
    p.wait_for_timeout(300)
    w.reload()
    card = p.locator("article.mc-draft")
    expect(card).to_have_count(1)
    expect(card.locator("small")).to_contain_text("待确认")
    w.cmd("fit")
    card.click()
    w.cmd("edit-draft")
    expect(p.locator(".mc-submit-area .mc-note")).to_contain_text("避免重复生成")
    expect(p.locator(PROMPT)).to_have_value(body["prompt"])
    expect(p.locator(".mc-ref b")).to_have_text("星夜营地")
    expect(p.locator("[data-role=style]")).to_have_attribute("aria-pressed","true")
    assert len(w.posts) == 1
    print("PASS unknown submission recovers a local storyboard without repeating the POST")


def local_media(w):
    p = w.page
    w.cmd("dismiss-examples")
    with p.expect_file_chooser() as chooser:
        w.cmd("upload", ".mc-palette")
    chooser.value.set_files({"name":"bad.png", "mimeType":"image/png", "buffer":b"not an image"})
    expect(p.locator(".mc-callout")).to_contain_text("无法读取")
    assert not w.state()
    # Model browser drop and paste events with an ordinary local image.
    transfer = p.evaluate_handle("""async () => {
      const data=new DataTransfer();
      const blob=await (await fetch(CanvasUI.samples[0].src)).blob();
      data.items.add(new File([blob],'valley.webp',{type:'image/webp'}));
      return data;
    }""")
    p.dispatch_event(".mc-view", "drop", {"dataTransfer":transfer,"clientX":480,"clientY":400})
    expect(p.locator("article.mc-asset")).to_have_count(1)
    expect(p.locator(".mc-ref")).to_be_hidden()
    p.locator(PROMPT).evaluate("""(el,clipboardData) => el.dispatchEvent(new ClipboardEvent('paste',
        {clipboardData,bubbles:true,cancelable:true}))""", transfer)
    expect(p.locator(".mc-ref b")).to_have_text("valley.webp")
    expect(p.locator("article.mc-asset")).to_have_count(2)
    w.gallery = [dict(job="older",kind="image",url="/api/media/print.webp",created=1700000000)]
    p.click("[data-view=works]")
    p.click(".tile")
    p.locator("#details").get_by_role("button",name="放入画布").click()
    expect(p.locator("article.mc-job")).to_have_count(1)
    p.click("[data-view=history]")
    assert not p.locator(".record").count()
    w.reload()
    p.click("[data-view=create]")
    expect(p.locator("article[data-phase=done] img")).to_have_attribute("src","/api/media/print.webp")
    assert not w.posts
    print("PASS invalid image, drop, paste and restore a retained image with expired task history")


def mobile(w):
    p = w.page
    for width, height in ((320, 568), (375, 667), (768, 1024), (844, 390), (901, 810), (390, 844)):
        p.set_viewport_size({"width": width, "height": height})
        p.wait_for_function("playBoard.scene.lastWidth === playBoard.scene.view.clientWidth")
        w.cmd("fit")
        assert p.evaluate("document.documentElement.scrollWidth<=innerWidth")
        assert p.evaluate("""() => {
          const v=playBoard.scene.view.getBoundingClientRect();
          return [...document.querySelectorAll('.mc-card')].every(el=>{
            const r=el.getBoundingClientRect();
            return r.left>=v.left && r.right<=v.right && r.top>=v.top && r.bottom<=v.bottom;
          });
        }"""), (width, height)
    p.tap("[data-example='0']")
    expect(p.locator(".mc-dock")).to_be_hidden()
    expect(p.locator(".mc-floating")).to_be_visible()
    assert p.input_value(PROMPT)
    w.cmd("animate")
    expect(p.locator(".mc-model small")).to_have_text("图生视频")
    p.fill(PROMPT, "手机分镜")
    p.select_option(".mc-duration", "12")
    w.cmd("collapse", ".mc-dock")
    w.cmd("open-panel", ".mc-mobile")
    expect(p.locator(PROMPT)).to_have_value("手机分镜")
    w.cmd("clear")
    w.cmd("pick")
    p.tap("[data-example='1']")
    expect(p.locator(".mc-ref b")).to_have_text("林间泛舟")
    w.cmd("draft")
    expect(p.locator(".mc-dock")).to_be_hidden()
    expect(p.locator("article.mc-draft")).to_have_count(1)
    assert not w.posts
    before = w.state()
    zoom = p.evaluate("playBoard.scene.zoom")
    cdp = p.context.new_cdp_session(p)
    for event, points in (("touchStart", [145, 245]), ("touchMove", [113, 277]),
                          ("touchMove", [95, 295]), ("touchEnd", [])):
        cdp.send("Input.dispatchTouchEvent", {"type": event, "touchPoints": [
            {"x": x, "y": 390, "id": i} for i, x in enumerate(points)]})
    p.wait_for_function("z=>playBoard.scene.zoom > z*1.45 && playBoard.scene.atRest", arg=zoom)
    assert before == w.state()
    print("PASS mobile layouts, bottom sheet, reference picker and two-finger zoom")


if __name__ == "__main__":
    with sync_playwright() as driver:
        browser = driver.chromium.launch(executable_path=shutil.which("chromium"))
        for case in (desktop, mobile, uncertain_submission, local_media):
            workspace = Workspace(browser, touch=case is mobile)
            case(workspace)
            workspace.close()
        browser.close()
