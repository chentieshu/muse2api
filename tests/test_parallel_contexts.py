"""One Chromium process can run isolated account contexts at the same time."""
import http.server
import os
import socketserver
import sys
import tempfile
import threading
import time
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from config import effective_concurrency, safe_concurrency_cap
from engine import MuseEngine


def chrome_rss_mib():
    total = 0
    for entry in Path("/proc").iterdir():
        if not entry.name.isdigit():
            continue
        try:
            cmd = (entry / "cmdline").read_bytes().replace(b"\x00", b" ").decode("utf-8", "replace")
            if "chrome" not in cmd and "chromium" not in cmd:
                continue
            total += int((entry / "status").read_text().split("VmRSS:")[1].split()[0])
        except (OSError, IndexError, ValueError):
            continue
    return total / 1024


def test_safe_cap():
    assert safe_concurrency_cap(1024) == 1
    assert safe_concurrency_cap(2048) == 2
    assert safe_concurrency_cap(4096) == 3
    assert effective_concurrency(1, 2048) == 1
    assert effective_concurrency(2, 2048) == 2
    assert effective_concurrency(8, 2048) == 2
    assert effective_concurrency(8, 1024) == 1
    print("PASS memory cap keeps a 2 GiB host at two contexts")


def test_parallel_isolated_contexts():
    chromium = os.environ.get("MUSE2API_CHROMIUM") or next(
        (path for path in ("/usr/local/bin/google-chrome", "/usr/bin/chromium",
                           "/usr/bin/google-chrome") if os.path.exists(path)), None)
    if not chromium:
        raise SystemExit("Chromium required")
    home = tempfile.mkdtemp(prefix="muse-parallel-", dir=str(Path.home()))
    cfg = SimpleNamespace(
        chromium=chromium, cdp_port=19341, home_dir=str(Path.home()), extra_path="",
        profile_dir=home + "/profile", data_dir=home, download_dir=home + "/downloads",
        media_dir=home + "/media", site_url="https://example.invalid/")
    Path(cfg.profile_dir).mkdir()
    Path(cfg.download_dir).mkdir()
    page_file = Path(home) / "marker.html"
    page_file.write_text("<!doctype html><title>blank</title><p>marker</p>", encoding="utf-8")

    class Handler(http.server.SimpleHTTPRequestHandler):
        def translate_path(self, path):
            return str(page_file)

        def log_message(self, *args):
            pass

    httpd = socketserver.TCPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{httpd.server_address[1]}/"
    engine = MuseEngine(cfg)
    engine.start()
    time.sleep(0.8)
    idle = chrome_rss_mib()
    barrier = threading.Barrier(2)
    sampled = threading.Barrier(2)
    results = [None, None]
    errors = []
    rss_holder = {"mib": 0.0}

    def worker(index):
        try:
            page = engine._open_page()
            engine.page = page
            page.send("Page.navigate", {"url": origin})
            deadline = time.time() + 5
            while time.time() < deadline and page.js("document.readyState") != "complete":
                time.sleep(0.05)
            page.js(f'localStorage.setItem("acct","acc-{index}"); document.cookie="acct=acc-{index}"; document.title="acc-{index}"')
            barrier.wait(timeout=8)
            time.sleep(0.4)
            seen = page.js('localStorage.getItem("acct") + "|" + document.cookie + "|" + document.title')
            results[index] = seen
            if index == 0:
                rss_holder["mib"] = chrome_rss_mib()
            sampled.wait(timeout=8)
        except Exception as exc:  # noqa: BLE001
            errors.append(exc)
        finally:
            engine.close_current_page()

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(2)]
    started = time.monotonic()
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=15)
    elapsed = time.monotonic() - started
    loaded = rss_holder["mib"]
    engine.stop()
    httpd.shutdown()
    assert not errors, errors
    assert results == ["acc-0|acct=acc-0|acc-0", "acc-1|acct=acc-1|acc-1"], results
    assert elapsed < 8, elapsed
    print(f"PASS two isolated contexts ran together in {elapsed:.2f}s; "
          f"chrome_rss_idle_mib={idle:.1f} chrome_rss_two_contexts_mib={loaded:.1f}")


if __name__ == "__main__":
    test_safe_cap()
    test_parallel_isolated_contexts()
