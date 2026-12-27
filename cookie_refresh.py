"""Refresh muse.ai cookies by email login and an operator-supplied code URL.

Uses the existing Chromium/CDP stack. Verification codes, cookies, proxy
credentials, and passwords are never written to logs.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from html.parser import HTMLParser
import json
import logging
import os
import re
import threading
import time
from typing import Callable
from urllib.parse import quote, unquote, urljoin, urlsplit

import requests

from proxy import (default_egress_proxy, is_loopback_url, normalize_server,
                   request_proxy_context, split_proxy_url)
from store import ESSENTIAL_COOKIES, clean_auth_cookies

log = logging.getLogger("muse2api")

EMAIL_RE = re.compile(r"^[A-Z0-9._%+\-]+@[A-Z0-9.\-]+\.[A-Z]{2,}$", re.I)
CODE_RE = re.compile(r"^[0-9]{6,8}$")
PAGE_CODE_RE = re.compile(r"(?<!\d)(\d{6,8})(?!\d)")
XINGXUAN_PATH_RE = re.compile(r"^/(?:a|api/v1/code)/(.+)$")

CHALLENGE_PATTERNS = (
    r"face(?:\s|-)?(?:id|check|scan|verification)",
    r"video selfie",
    r"take a selfie",
    r"confirm (?:it'?s|that it'?s) you",
    r"verify your identity",
    r"identity (?:check|verification|confirm)",
    r"security check",
    r"checkpoint",
    r"captcha",
    r"unusual activity",
    r"we need to confirm",
    r"upload (?:an? )?(?:id|photo|document)",
    r"finish creating your account",
    r"date of birth",
    r"first name",
    r"last name",
    r"add (?:a )?card",
    r"payment method",
    r"人脸",
    r"自拍",
    r"身份验证",
    r"验证身份",
    r"安全验证",
    r"出生日期",
    r"完善(?:账号|账户)信息",
)
CHALLENGE_RE = re.compile("|".join(CHALLENGE_PATTERNS), re.I)

LOGIN_LOCK = threading.Lock()


class CookieRefreshError(RuntimeError):
    """Admin-facing cookie refresh failure."""


class CookieRefreshChallenge(CookieRefreshError):
    """Muse asked for a check the automation cannot complete."""


@dataclass
class CodeSnapshot:
    code: str = ""
    status: str = ""
    received_at: float | None = None
    source: str = ""


def normalize_email(value: str) -> str:
    email = (value or "").strip()
    if not EMAIL_RE.match(email):
        raise CookieRefreshError("请输入有效的邮箱地址")
    return email


def normalize_verification_url(value: str) -> str:
    raw = (value or "").strip()
    parsed = urlsplit(raw)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise CookieRefreshError("验证码地址必须是 http 或 https URL")
    if parsed.username or parsed.password:
        raise CookieRefreshError("验证码地址不能包含用户名或密码")
    return raw


def parse_proxy_value(value) -> dict | None:
    """Accept a proxy dict, a full proxy URL, or empty."""
    if value in (None, "", {}, False):
        return None
    if isinstance(value, str):
        value = {"server": value.strip()}
    if not isinstance(value, dict):
        raise CookieRefreshError("代理格式无效")
    try:
        parsed = split_proxy_url(dict(value))
        server = normalize_server(str(parsed.get("server") or ""))
    except ValueError as exc:
        raise CookieRefreshError(str(exc)) from None
    username = str(parsed.get("username") or "")
    password = str(parsed.get("password") or "")
    return {"server": server, "username": username, "password": password}


def env_login_proxy() -> dict | None:
    raw = os.environ.get("MUSE2API_LOGIN_PROXY", "").strip()
    if raw:
        try:
            return parse_proxy_value(raw)
        except CookieRefreshError:
            # A configured but invalid login proxy must not fall back to direct.
            return default_egress_proxy()
    return default_egress_proxy()


def resolve_login_proxy(requested, account: dict | None) -> dict | None:
    """Prefer an explicit login proxy, then the matched account proxy, then env."""
    if requested not in (None, "", {}):
        return parse_proxy_value(requested)
    if account and account.get("proxy"):
        proxy = account["proxy"]
        if isinstance(proxy, dict) and proxy.get("server"):
            return {
                "server": proxy["server"],
                "username": proxy.get("username", ""),
                "password": proxy.get("password", ""),
            }
    return env_login_proxy()


def _parse_timestamp(value) -> float | None:
    if value in (None, ""):
        return None
    if isinstance(value, (int, float)):
        ts = float(value)
        return ts / 1000.0 if ts > 1e12 else ts
    text = str(value).strip()
    if not text:
        return None
    if text.isdigit():
        return _parse_timestamp(int(text))
    try:
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        return datetime.fromisoformat(text).timestamp()
    except ValueError:
        return None


def snapshot_from_payload(payload, source: str = "") -> CodeSnapshot:
    data = payload
    if isinstance(payload, dict) and isinstance(payload.get("data"), dict):
        data = payload["data"]
    if not isinstance(data, dict):
        return CodeSnapshot(source=source)
    code = str(data.get("code") or "").strip()
    if code and not CODE_RE.match(code):
        code = ""
    received = (
        _parse_timestamp(data.get("received_at"))
        or _parse_timestamp(data.get("sent_at"))
        or _parse_timestamp(data.get("checked_at"))
    )
    return CodeSnapshot(
        code=code,
        status=str(data.get("status") or ""),
        received_at=received,
        source=source,
    )


class _HTMLText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts: list[str] = []

    def handle_data(self, data):
        text = (data or "").strip()
        if text:
            self.parts.append(text)


def detect_code_endpoint(url: str) -> str | None:
    """Turn a known inbox page URL into its JSON code endpoint when possible."""
    parsed = urlsplit(url)
    match = XINGXUAN_PATH_RE.match(parsed.path or "")
    if not match:
        return None
    token = unquote(match.group(1)).strip()
    if not token or token.endswith(".html"):
        return None
    origin = f"{parsed.scheme}://{parsed.netloc}"
    return f"{origin}/api/v1/code/{quote(token, safe='@')}?format=json"


def fetch_code_snapshot(url: str, timeout: float = 20.0,
                        session: requests.Session | None = None,
                        proxy: dict | None = None) -> CodeSnapshot:
    """Read the current verification code without logging the code itself."""
    target = detect_code_endpoint(url) or url
    own = session is None
    sess = session or requests.Session()
    chosen = proxy if proxy is not None else default_egress_proxy()
    try:
        sess.trust_env = False
        request_kw = {}
        proxy_cm = None
        if chosen and not is_loopback_url(target):
            proxy_cm = request_proxy_context(chosen)
            request_kw = proxy_cm.__enter__()
        try:
            response = sess.get(
                target,
                timeout=timeout,
                allow_redirects=True,
                headers={"Accept": "application/json, text/html;q=0.8",
                         "Cache-Control": "no-store"},
                **request_kw,
            )
        finally:
            if proxy_cm is not None:
                proxy_cm.__exit__(None, None, None)
        body = response.text or ""
        content_type = (response.headers.get("Content-Type") or "").lower()
        payload = None
        if "json" in content_type or body.lstrip().startswith(("{", "[")):
            try:
                payload = response.json()
            except ValueError:
                payload = None
        if payload is not None:
            snap = snapshot_from_payload(payload, source="json")
            if snap.status in ("invalid", "error") and not snap.code:
                raise CookieRefreshError("验证码页面返回错误，请检查接码链接")
            return snap
        if target != url:
            # Detected JSON endpoint failed to return JSON; fall back to the original page.
            return fetch_code_snapshot(url, timeout=timeout, session=sess, proxy=chosen)
        parser = _HTMLText()
        try:
            parser.feed(body)
        except Exception:  # noqa: BLE001
            parser.parts = [body]
        text = " ".join(parser.parts)
        # Prefer a dedicated JSON endpoint advertised by the page.
        endpoint = detect_code_endpoint(url)
        if not endpoint:
            found = re.search(
                r"""['"](/api/v1/code/[^'"]+\?format=json)['"]""", body)
            if found:
                endpoint = urljoin(url, found.group(1))
        if endpoint and endpoint != target:
            return fetch_code_snapshot(endpoint, timeout=timeout, session=sess, proxy=chosen)
        codes = PAGE_CODE_RE.findall(text)
        code = codes[0] if codes else ""
        return CodeSnapshot(code=code, status="ok" if code else "waiting", source="html")
    except CookieRefreshError:
        raise
    except requests.RequestException:
        raise CookieRefreshError("无法读取验证码地址，请检查链接或网络") from None
    finally:
        if own:
            sess.close()


def is_fresh_code(baseline: CodeSnapshot, current: CodeSnapshot,
                  sent_at: float, skew: float = 8.0) -> bool:
    """Accept a code only when it is newer than the pre-login snapshot."""
    if not current.code or not CODE_RE.match(current.code):
        return False
    if current.status and current.status not in ("ok", "ready", ""):
        return False
    if current.received_at is not None and current.received_at + skew < sent_at:
        return False
    if not baseline.code:
        return True
    if current.code != baseline.code:
        return True
    if (current.received_at is not None and baseline.received_at is not None
            and current.received_at > baseline.received_at + 0.5):
        return True
    return False


def wait_for_fresh_code(url: str, baseline: CodeSnapshot, sent_at: float,
                        timeout: float = 120.0, interval: float = 3.0,
                        fetcher: Callable[[str], CodeSnapshot] | None = None) -> str:
    fetch = fetcher or fetch_code_snapshot
    deadline = time.time() + timeout
    last_error = None
    while time.time() < deadline:
        try:
            current = fetch(url)
            last_error = None
            if is_fresh_code(baseline, current, sent_at):
                return current.code
        except CookieRefreshError as exc:
            last_error = exc
        time.sleep(interval)
    if last_error:
        raise last_error
    raise CookieRefreshError("等待新验证码超时，未使用登录前已存在的旧验证码")


def page_challenge_reason(text: str) -> str | None:
    blob = text or ""
    if CHALLENGE_RE.search(blob):
        return "Muse 要求完成人脸、身份或其他人工验证，自动化已停止。请改用手动导入 Cookie。"
    return None


def _js_fill(selector_js: str, value: str) -> str:
    dumped = json.dumps(value)
    return f"""(() => {{
      const el = {selector_js};
      if (!el) return false;
      el.focus();
      const proto = el instanceof HTMLTextAreaElement
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, {dumped});
      el.dispatchEvent(new Event('input', {{bubbles:true}}));
      el.dispatchEvent(new Event('change', {{bubbles:true}}));
      return el.value === {dumped};
    }})()"""


EMAIL_INPUT_JS = """([...document.querySelectorAll('input')].find(el => {
  const blob = [el.getAttribute('aria-label'), el.getAttribute('placeholder'),
                el.getAttribute('name'), el.getAttribute('autocomplete'),
                el.getAttribute('inputmode')].join(' ');
  return /email|mobile|phone|邮箱|手机/i.test(blob);
}) || null)"""

OTP_INPUT_JS = """([...document.querySelectorAll('input')].find(el => {
  const blob = [el.getAttribute('aria-label'), el.getAttribute('placeholder'),
                el.getAttribute('autocomplete'), el.getAttribute('inputmode'),
                el.getAttribute('name')].join(' ');
  return /one-time-code|security code|verification|验证码|code/i.test(blob)
    && el.type !== 'checkbox' && el.type !== 'hidden';
}) || null)"""


def _page_text(page) -> str:
    try:
        return str(page.js("document.body ? document.body.innerText : ''") or "")
    except Exception:  # noqa: BLE001
        return ""


def _click_button(page, labels: tuple[str, ...]) -> bool:
    dumped = json.dumps(list(labels))
    return bool(page.js(f"""(() => {{
      const labels = {dumped}.map(s => s.toLowerCase());
      const nodes = [...document.querySelectorAll('button,[role=button],input[type=submit]')];
      const btn = nodes.find(el => {{
        const text = ((el.innerText || el.value || el.getAttribute('aria-label') || '') + '')
          .trim().toLowerCase();
        return labels.includes(text);
      }});
      if (!btn || btn.disabled) return false;
      btn.click();
      return true;
    }})()"""))


def _check_remember_device(page) -> None:
    try:
        page.js("""(() => {
          const boxes = [...document.querySelectorAll('input[type=checkbox]')];
          for (const box of boxes) {
            const label = ((box.closest('label') || box.parentElement || {}).innerText || '')
              + ' ' + (box.getAttribute('aria-label') || '');
            if (/remember this device|记住此设备|记住这台设备/i.test(label) && !box.checked) {
              box.click();
            }
          }
          return true;
        })()""")
    except Exception:  # noqa: BLE001
        pass


def _read_muse_cookies(page, site_url: str) -> tuple[dict, dict]:
    try:
        msg = page.send("Network.getCookies", {"urls": [site_url, "https://muse.ai/",
                                                        "https://www.muse.ai/"]}, timeout=20)
    except Exception:  # noqa: BLE001
        return {}, {}
    cookies, expires = {}, {}
    for item in (msg.get("result", {}) or {}).get("cookies") or []:
        name = item.get("name")
        value = item.get("value")
        if not name or not value:
            continue
        cookies[name] = value
        try:
            exp = int(float(item.get("expires", -1)))
        except (TypeError, ValueError):
            exp = -1
        if exp > 0:
            expires[name] = exp
    return clean_auth_cookies(cookies, expires)


def login_with_email_code(engine, email: str, code_waiter: Callable[[], str],
                          proxy: dict | None = None,
                          timeout: float = 180.0) -> dict:
    """Drive the existing Chromium session through Muse email OTP login."""
    site = getattr(engine.cfg, "site_url", "https://muse.ai/") or "https://muse.ai/"
    engine.start()
    chosen = proxy or default_egress_proxy()
    page = engine._open_page(proxy=chosen) if chosen else engine._open_page()
    deadline = time.time() + timeout
    try:
        page.send("Page.navigate", {"url": site})
        email_ready = False
        while time.time() < deadline:
            reason = page_challenge_reason(_page_text(page))
            if reason:
                raise CookieRefreshChallenge(reason)
            if page.js(f"!!{EMAIL_INPUT_JS}"):
                email_ready = True
                break
            time.sleep(0.4)
        if not email_ready:
            text = _page_text(page)
            reason = page_challenge_reason(text)
            if reason:
                raise CookieRefreshChallenge(reason)
            raise CookieRefreshError("未能打开 Muse 登录页，请检查服务器网络或代理")

        if not page.js(_js_fill(EMAIL_INPUT_JS, email)):
            raise CookieRefreshError("无法填写 Muse 登录邮箱")
        if not _click_button(page, ("Continue", "继续", "下一步", "Next")):
            raise CookieRefreshError("无法点击 Muse 登录页的继续按钮")

        otp_ready = False
        while time.time() < deadline:
            text = _page_text(page)
            reason = page_challenge_reason(text)
            if reason and not page.js(f"!!{OTP_INPUT_JS}"):
                raise CookieRefreshChallenge(reason)
            if page.js(f"!!{OTP_INPUT_JS}"):
                otp_ready = True
                break
            time.sleep(0.4)
        if not otp_ready:
            raise CookieRefreshError("Muse 未进入验证码输入页")

        code = code_waiter()
        if not page.js(_js_fill(OTP_INPUT_JS, code)):
            raise CookieRefreshError("无法填写 Muse 验证码")
        _check_remember_device(page)
        _click_button(page, ("Confirm", "确认", "Continue", "继续", "Next", "下一步", "Submit"))

        while time.time() < deadline:
            cookies, expires = _read_muse_cookies(page, site)
            if cookies.get("hatch_sess"):
                return {"cookies": cookies, "cookies_exp": expires}
            text = _page_text(page)
            reason = page_challenge_reason(text)
            if reason:
                raise CookieRefreshChallenge(reason)
            time.sleep(0.5)
        cookies, _expires = _read_muse_cookies(page, site)
        if cookies.get("hatch_sess"):
            return {"cookies": cookies, "cookies_exp": _expires}
        raise CookieRefreshError("登录后未拿到 muse.ai 会话 Cookie")
    finally:
        try:
            engine.close_current_page()
        except Exception:  # noqa: BLE001
            pass


def refresh_account_cookies(store, engine, email: str, verification_url: str,
                            proxy=None, login_fn=None, fetch_fn=None,
                            timeout: float | None = None) -> dict:
    """Log into Muse and save cookies onto a matching or new account."""
    email = normalize_email(email)
    verification_url = normalize_verification_url(verification_url)
    wait_s = float(timeout if timeout is not None
                   else os.environ.get("MUSE2API_COOKIE_REFRESH_TIMEOUT", "180"))
    wait_s = max(1.0, wait_s)

    if not LOGIN_LOCK.acquire(blocking=False):
        raise CookieRefreshError("已有 Cookie 刷新任务在进行，请稍后再试")
    try:
        account = store.find_account_by_email(email)
        chosen_proxy = resolve_login_proxy(proxy, account)
        fetch = fetch_fn or (
            lambda url: fetch_code_snapshot(url, proxy=chosen_proxy))
        baseline = fetch(verification_url)
        sent_at = time.time()

        def waiter():
            return wait_for_fresh_code(
                verification_url, baseline, sent_at,
                timeout=min(120.0, wait_s), fetcher=fetch)

        driver = login_fn or (
            lambda **kwargs: login_with_email_code(engine, **kwargs))
        result = driver(email=email, code_waiter=waiter, proxy=chosen_proxy,
                        timeout=wait_s)
        cookies = dict(result.get("cookies") or {})
        expires = dict(result.get("cookies_exp") or {})
        missing = [name for name in ESSENTIAL_COOKIES if not cookies.get(name)]
        if missing:
            raise CookieRefreshError("登录完成但缺少核心 Cookie，未写入账号池")

        saved = store.save_refreshed_cookies(email, cookies, expires)
        public = store.public_account(saved)
        log.info("cookie refresh saved account id=%s created=%s",
                 saved["id"], saved.get("_created", False))
        return {
            "ok": True,
            "created": bool(saved.get("_created")),
            "account": {
                "id": public["id"],
                "label": public["label"],
                "email": saved.get("email") or email,
                "cookie_count": public.get("cookie_count") or len(cookies),
                "expires_at": public.get("expires_at"),
            },
        }
    finally:
        LOGIN_LOCK.release()
