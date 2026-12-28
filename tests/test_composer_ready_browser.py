"""Chromium regression: delayed composer controls recover; missing ones stay unconfirmed.

No Muse login or network. Run: python tests/test_composer_ready_browser.py
"""
import importlib.util
import json
import os
from pathlib import Path
import shutil
import socket
import sys
import tempfile
from types import SimpleNamespace

parser_root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(parser_root))
spec = importlib.util.spec_from_file_location("composer_ready_candidate", parser_root / "engine.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

with tempfile.TemporaryDirectory(prefix="muse-composer-ready-", dir=Path.home()) as home:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    cfg = SimpleNamespace(
        chromium=shutil.which("chromium") or shutil.which("google-chrome"),
        cdp_port=port, home_dir=str(Path.home()), extra_path="",
        profile_dir=home + "/profile", data_dir=home, download_dir=home + "/downloads")
    Path(cfg.download_dir).mkdir()
    Path(cfg.profile_dir).mkdir()
    engine = module.MuseEngine(cfg)
    try:
        engine.start()
        engine.page = engine._open_page()
        page = engine.page

        def load(html):
            page.js("document.body.innerHTML=" + json.dumps(html))

        # Text-only path: textarea appears after a short delay.
        load("<main><p>loading composer</p></main>")
        page.js("""setTimeout(() => {
            document.body.innerHTML = '<main><section><textarea style="width:320px;height:60px"></textarea>'
              + '<button aria-label="Send">Send</button></section></main>';
            document.querySelector('button').addEventListener('click', () => {
                window.sent = document.querySelector('textarea').value;
                document.querySelector('textarea').value = '';
            });
        }, 700)""")
        result = engine._send("delayed prompt")
        assert result == "clicked", result
        assert page.js("window.sent") == "delayed prompt"
        print("PASS: delayed chat input is awaited and the prompt is sent")

        # Referenced upload path: file input mounts after the textarea.
        load('<main><section><textarea></textarea></section></main>')
        page.js("""setTimeout(() => {
            const input = document.createElement('input');
            input.type = 'file';
            input.id = 'uploader';
            document.querySelector('section').appendChild(input);
        }, 700)""")
        upload = Path(home) / "reference.webp"
        upload.write_bytes(b"fixture-bytes")
        engine._set_input_files([str(upload)])
        assert page.js("document.querySelector('#uploader').files.length") == 1
        print("PASS: delayed composer file input is awaited before upload")

        # File input outside the old 4-ancestor walk, still inside the composer.
        load("""<main><div><div><div><div><div>
            <textarea></textarea>
            </div></div></div></div>
            <input id="far-uploader" type="file">
            </div></main>""")
        engine._set_input_files([str(upload)])
        assert page.js("document.querySelector('#far-uploader').files.length") == 1
        print("PASS: composer file input outside the old ancestor window is still used")

        # History bubble file inputs must never receive the upload.
        load("""<main>
            <div class="chat-user-bubble"><input id="history" type="file"></div>
            <section><textarea></textarea><input id="composer" type="file"></section>
            </main>""")
        engine._set_input_files([str(upload)])
        assert page.js("document.querySelector('#composer').files.length") == 1
        assert page.js("document.querySelector('#history').files.length") == 0
        print("PASS: history file inputs stay excluded")

        # Shadow DOM composer input.
        load('<main><section><textarea></textarea><div id="host"></div></section></main>')
        page.js("""const host = document.querySelector('#host');
            const root = host.attachShadow({mode:'open'});
            root.innerHTML = '<input id="shadow-uploader" type="file">';""")
        engine._set_input_files([str(upload)])
        shadow_count = page.js("document.querySelector('#host').shadowRoot.querySelector('#shadow-uploader').files.length")
        assert shadow_count == 1, shadow_count
        print("PASS: open shadow-DOM composer file input is used")

        # Attach button can mount the missing file input.
        load("""<main><section>
            <textarea></textarea>
            <button id="attach" aria-label="Attach file">Attach</button>
            </section></main>""")
        page.js("""document.querySelector('#attach').addEventListener('click', () => {
            if (document.querySelector('#clicked-uploader')) return;
            const input = document.createElement('input');
            input.type = 'file';
            input.id = 'clicked-uploader';
            document.querySelector('section').appendChild(input);
        });""")
        engine._set_input_files([str(upload)])
        assert page.js("document.querySelector('#clicked-uploader').files.length") == 1
        print("PASS: missing file input recovers after the composer attach control mounts it")

        os.environ["MUSE2API_COMPOSER_WAIT"] = "0.6"
        load("<main><p>still loading</p></main>")
        try:
            engine._send("no composer")
        except module.MuseAuthError as exc:
            raise AssertionError("missing chat input was treated as cookie expiry: %s" % exc)
        except module.MuseGenerationError as exc:
            assert "找不到聊天输入框" in str(exc), exc
            assert "未确认会话失效" in str(exc), exc
        else:
            raise AssertionError("missing chat input should fail after the wait")
        print("PASS: a persistently missing chat input fails without blaming the cookie")

        load('<main><section><textarea></textarea></section></main>')
        try:
            engine._set_input_files([str(upload)])
        except module.MuseAuthError as exc:
            raise AssertionError("missing upload control was treated as cookie expiry: %s" % exc)
        except module.MuseGenerationError as exc:
            assert "找不到上传控件" in str(exc), exc
            assert "未确认会话失效" in str(exc), exc
        else:
            raise AssertionError("missing upload control should fail after the wait")
        print("PASS: a persistently missing upload control fails without blaming the cookie")

        load("<main><p>Please log in to continue. Sign in</p></main>")
        try:
            engine._wait_composer_ready(need_upload=False, timeout=0.8)
        except module.MuseAuthError:
            print("PASS: a real login wall is still reported as an auth failure")
        else:
            raise AssertionError("login wall was not detected")
    finally:
        os.environ.pop("MUSE2API_COMPOSER_WAIT", None)
        engine.stop()
