"""Canvas task errors should be useful, without leaking secrets."""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import studio


def failed(error, last_error=None):
    return studio.task_view({
        "id": "task_fixture",
        "kind": "video",
        "prompt": "fixture",
        "size": "9:16",
        "duration": 6,
        "status": "failed",
        "created_at": 1,
        "updated_at": 2,
        "has_reference": True,
        "error": error,
        "last_error": last_error,
    })


def run():
    view = failed("找不到上传控件；页面尚未就绪，未确认会话失效")
    assert view["error"] == "找不到上传控件；页面尚未就绪，未确认会话失效", view
    assert "请检查提示词和素材" not in view["error"]

    view = failed("找不到聊天输入框；请检查页面加载、服务器网络和账号代理，未确认会话失效")
    assert "找不到聊天输入框" in view["error"]
    assert "未确认会话失效" in view["error"]

    view = failed(
        "找不到上传控件；页面尚未就绪 hatch_sess=SUPERSECRETCOOKIEVALUE123 "
        "cookie=abc123 proxy=http://user:p%40ss@127.0.0.1:8080"
    )
    assert "找不到上传控件" in view["error"], view
    assert "SUPERSECRETCOOKIEVALUE123" not in view["error"]
    assert "abc123" not in view["error"]
    assert "p%40ss" not in view["error"]
    assert "user:" not in view["error"]

    view = failed("private account failure")
    assert view["error"] == studio._GENERIC_FAILED
    assert "private account" not in view["error"]

    view = failed("", last_error="等待生成超时，未出现新的生成结果")
    assert "等待生成超时" in view["error"]

    view = failed("读取本地参考图失败: OSError /opt/muse2api/data/secret.bin")
    assert "/opt/muse2api" not in view["error"]
    print("PASS: canvas errors keep useful reasons and hide secrets")


if __name__ == "__main__":
    run()
