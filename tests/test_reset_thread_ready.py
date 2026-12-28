"""reset_thread must keep waiting when navigation briefly destroys the page context."""
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from engine import MuseEngine


class FakePage:
    def __init__(self):
        self.calls = 0
        self.navigated = False

    def js(self, expr):
        self.calls += 1
        if self.calls == 1:
            return True
        if self.calls < 4:
            raise RuntimeError("Execution context was destroyed")
        return True

    def send(self, method, params=None, timeout=None):
        if method == "Page.navigate":
            self.navigated = True
        return {}


def run():
    engine = MuseEngine(SimpleNamespace(profile_dir="/tmp"))
    engine.page = FakePage()
    waited = []
    engine._wait_ws_ready = lambda page, timeout=15.0: waited.append(timeout) or True
    with patch("engine.time.sleep", lambda value: None):
        engine.reset_thread(for_chat=False)
    assert engine.page.navigated, "reset_thread skipped navigation"
    assert engine.page.calls >= 4, engine.page.calls
    assert waited == [12.0], waited
    print("PASS: reset_thread keeps waiting through transient navigation errors")


if __name__ == "__main__":
    run()
