"""Standalone browser identities and asset ownership. No provider credentials in the UI."""
from __future__ import annotations

import hashlib
import hmac
import os
import re
import secrets
import sqlite3
import time
import threading
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import quote, urlsplit

from argon2 import PasswordHasher
from argon2.exceptions import VerificationError
from fastapi import Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator

COOKIE = "muse_studio"
SESSION_SECONDS = 7 * 86400
HASHER = PasswordHasher()
# Keep memory bounded on small instances when concurrent visitors sign up.
PASSWORD_SLOTS = threading.BoundedSemaphore(2)
SCHEMA = """
CREATE TABLE IF NOT EXISTS users(
 id TEXT PRIMARY KEY, name TEXT COLLATE NOCASE NOT NULL UNIQUE, password TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('owner','user')), status TEXT NOT NULL,
 image INTEGER NOT NULL DEFAULT 1, video INTEGER NOT NULL DEFAULT 1,
 created INTEGER NOT NULL, last_login INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS only_one_owner ON users(role) WHERE role='owner';
CREATE TABLE IF NOT EXISTS sessions(
 digest TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS session_uid ON sessions(uid);
CREATE TABLE IF NOT EXISTS tickets(
 digest TEXT PRIMARY KEY, session TEXT REFERENCES sessions(digest) ON DELETE CASCADE, expires INTEGER);
CREATE TABLE IF NOT EXISTS limits(bucket TEXT PRIMARY KEY, hits INTEGER, expires INTEGER);
CREATE TABLE IF NOT EXISTS audit(
 id INTEGER PRIMARY KEY, actor TEXT, action TEXT, subject TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS jobs(
 id TEXT PRIMARY KEY, uid TEXT REFERENCES users(id), kind TEXT, created INTEGER, status TEXT);
CREATE INDEX IF NOT EXISTS user_jobs ON jobs(uid,created DESC);
CREATE TABLE IF NOT EXISTS assets(
 name TEXT PRIMARY KEY, uid TEXT REFERENCES users(id), job TEXT, kind TEXT, created INTEGER);
CREATE INDEX IF NOT EXISTS user_assets ON assets(uid,created DESC);
CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT);
CREATE TABLE IF NOT EXISTS canvas(
 uid TEXT PRIMARY KEY REFERENCES users(id), payload TEXT NOT NULL, updated INTEGER NOT NULL);
"""


def now():
    return int(time.time())


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def encode_password(password):
    with PASSWORD_SLOTS:
        return HASHER.hash(password)


def verify(encoded, password):
    with PASSWORD_SLOTS:
        try:
            return HASHER.verify(encoded, password)
        except VerificationError:
            return False


def public(user):
    return {k: user[k] for k in ("id", "name", "role", "status", "image", "video", "created", "last_login")}


def audit(db, actor, action, subject):
    db.execute("INSERT INTO audit(actor,action,subject,created) VALUES(?,?,?,?)",
               (actor, action, subject, now()))


class Credentials(BaseModel):
    name: str = Field(pattern=r"^[a-zA-Z0-9_.-]{3,48}$")
    password: SecretStr = Field(min_length=10, max_length=128)


class ChangePassword(BaseModel):
    current: SecretStr = Field(max_length=128)
    password: SecretStr = Field(min_length=10, max_length=128)


class UserAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: str
    image: bool | None = None
    video: bool | None = None
    password: SecretStr | None = Field(default=None, min_length=10, max_length=128)


class Creation(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    prompt: str = Field(min_length=1, max_length=4000)
    size: str = Field(pattern=r"^(1:1|16:9|9:16|4:3|3:4|21:9)$")
    duration: int = Field(default=5, ge=4, le=30)
    reference_image: str | None = Field(default=None, max_length=6666700,
                                        pattern=r"^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$")
    reference_images: list[str] | None = Field(default=None, max_length=10)
    # Owned canvas result, resolved on the server so a finished video need not
    # be re-uploaded from the browser. This is the source for a Muse edit.
    reference_media: str | None = Field(default=None, pattern=r"^/api/media/[A-Za-z0-9_.-]+$")
    reference_media_list: list[str] | None = Field(default=None, max_length=10)
    edit: bool = False
    video_mode: str | None = Field(default=None, pattern=r"^(edit|extend)$")

    @field_validator("reference_images")
    @classmethod
    def check_reference_images(cls, value):
        if value is None:
            return value
        pattern = re.compile(r"^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$")
        for index, item in enumerate(value):
            if not isinstance(item, str) or len(item) > 6666700 or not pattern.match(item):
                raise ValueError(f"reference_images[{index}] 不是有效的参考图")
        return value

    @field_validator("reference_media_list")
    @classmethod
    def check_reference_media_list(cls, value):
        if value is None:
            return value
        pattern = re.compile(r"^/api/media/[A-Za-z0-9_.-]+$")
        for index, item in enumerate(value):
            if not isinstance(item, str) or not pattern.match(item):
                raise ValueError(f"reference_media_list[{index}] 不是有效的作品引用")
        return value


class CanvasState(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: int = 1
    title: str = Field(default="未命名画布", max_length=46)
    savedAt: int | None = None
    camera: dict | None = None
    kind: str | None = None
    drafts: dict | None = None
    items: list | None = None


class Studio:
    def __init__(self, cfg):
        self.path = Path(cfg.data_dir) / "studio.sqlite3"
        self.media = Path(cfg.media_dir)
        self.dummy = encode_password(secrets.token_urlsafe())
        with self.db() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript(SCHEMA)
            db.execute("BEGIN IMMEDIATE")
            # One-time import. Never treat an unregistered file created later as public.
            if not db.execute("SELECT 1 FROM metadata WHERE key='signing'").fetchone():
                for p in self.media.iterdir():
                    if p.is_file() and not p.is_symlink():
                        db.execute("INSERT INTO assets VALUES(?,NULL,NULL,'legacy',?)",
                                   (p.name, int(p.stat().st_mtime)))
                db.execute("INSERT INTO metadata VALUES('signing',?)", (secrets.token_hex(32),))
            self.secret = bytes.fromhex(db.execute(
                "SELECT value FROM metadata WHERE key='signing'").fetchone()[0])
        if os.name != "nt":
            os.chmod(self.path, 0o600)

    @contextmanager
    def db(self):
        db = sqlite3.connect(self.path, timeout=10)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        try:
            with db:
                yield db
        finally:
            db.close()

    def create_user(self, name, password, *, owner=False):
        name = name.lower()
        encoded = encode_password(password)
        uid = secrets.token_hex(16)
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            if not owner and not db.execute("SELECT 1 FROM users WHERE role='owner'").fetchone():
                raise HTTPException(503, "工作台尚未初始化，请联系管理员")
            try:
                db.execute("INSERT INTO users(id,name,password,role,status,created) VALUES(?,?,?,?,?,?)",
                           (uid, name, encoded, "owner" if owner else "user",
                            "approved" if owner else "pending", now()))
            except sqlite3.IntegrityError:
                raise HTTPException(409, "账号或总管理员已存在") from None
            audit(db, name, "初始化" if owner else "注册", name)
        return uid

    def limit(self, bucket, maximum, seconds):
        with self.db() as db:
            db.execute("DELETE FROM limits WHERE expires<=?", (now(),))
            db.execute("INSERT INTO limits VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET hits=hits+1",
                       (digest(bucket), now()+seconds))
            hits = db.execute("SELECT hits FROM limits WHERE bucket=?", (digest(bucket),)).fetchone()[0]
        if hits > maximum:
            raise HTTPException(429, "请求过于频繁，请稍后再试")

    def session(self, request):
        token = request.cookies.get(COOKIE)
        if not token:
            return None
        with self.db() as db:
            return db.execute("""SELECT u.*, s.digest FROM sessions s JOIN users u ON u.id=s.uid
                WHERE digest=? AND expires>? AND status='approved'""", (digest(token), now())).fetchone()

    def user(self, request: Request):
        row = self.session(request)
        if not row:
            raise HTTPException(401, "请登录工作台")
        return row

    def owner(self, request: Request):
        row = self.user(request)
        if row["role"] != "owner":
            raise HTTPException(403, "仅总管理员可用")
        return row

    def ticket(self, authorization):
        if not authorization.startswith("Bearer "):
            raise HTTPException(401, "需要导入凭证")
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            token = digest(authorization[7:])
            row = db.execute("""SELECT u.name FROM tickets t JOIN sessions s ON s.digest=t.session
                JOIN users u ON s.uid=u.id WHERE t.digest=? AND t.expires>? AND s.expires>?
                AND u.role='owner' AND u.status='approved'""", (token, now(), now())).fetchone()
            if not row:
                raise HTTPException(401, "导入凭证无效或已过期")
            db.execute("DELETE FROM tickets WHERE digest=?", (token,))
            audit(db, row["name"], "使用导入凭证", "账号导入")

    def track(self, task):
        with self.db() as db:
            db.execute("INSERT INTO jobs VALUES(?,?,?,?,?)", (task["id"], task.get("owner_id"),
                       task["kind"], task["created_at"], "queued"))

    def finish(self, tid, result=None, uid=None):
        with self.db() as db:
            if result:
                name = result["filename"]
                if not valid_name(name):
                    raise ValueError("Invalid output path")
                db.execute("INSERT OR IGNORE INTO assets VALUES(?,?,?,?,?)",
                           (name, uid, tid, result["kind"], now()))
                existing = db.execute("SELECT uid FROM assets WHERE name=?", (name,)).fetchone()
                if existing["uid"] != uid:
                    raise ValueError("Conflicting output ownership")
            if tid:
                db.execute("UPDATE jobs SET status=? WHERE id=?", ("completed" if result else "failed", tid))

    def signature(self, name, expires):
        return hmac.digest(self.secret, f"{name}\n{expires}".encode(), "sha256").hex()

    def signed(self, name, base):
        expires = now()+3600
        return f"{base}/v1/media/{quote(name, safe='')}?expires={expires}&sig={self.signature(name,expires)}"

    def allow_file(self, request, name, *, web=False, api=False):
        if not valid_name(name) or (self.media / name).is_symlink():
            raise HTTPException(404, "文件不存在")
        user = self.session(request) if web else None
        if user and user["role"] == "owner":
            return
        with self.db() as db:
            asset = db.execute("SELECT uid FROM assets WHERE name=?", (name,)).fetchone()
        if asset:
            if web and user and user["id"] == asset["uid"]:
                return
            if not web and asset["uid"] is None:
                exp = request.query_params.get("expires", "")
                sig = request.query_params.get("sig", "")
                if api or (re.fullmatch("[0-9]{1,12}", exp) and int(exp) >= now()
                           and re.fullmatch("[a-f0-9]{64}", sig)
                           and hmac.compare_digest(sig, self.signature(name, exp))):
                    return
        raise HTTPException(404, "文件不存在")


def web_url(name):
    return "/api/media/" + quote(name, safe="")


def valid_name(name):
    return bool(isinstance(name, str) and name and "/" not in name and "\\" not in name and ".." not in name and "\0" not in name)


def _public_origin(base: str) -> str | None:
    """Serialize the configured public URL as a browser Origin, without its path."""
    if not base or any(c in base for c in ("@", "*", "\\", "\r", "\n", "\t")):
        return None
    try:
        url = urlsplit(base)
        if url.scheme not in ("http", "https") or not url.hostname:
            return None
        host = url.hostname.encode("idna").decode("ascii")
        port = url.port
    except ValueError:
        return None
    if ":" in host:
        host = f"[{host}]"
    if port is not None and port != (443 if url.scheme == "https" else 80):
        host += f":{port}"
    return f"{url.scheme}://{host}"


class BrowserBoundary:
    """Keep bearer CORS for third-party clients. Browser writes require our own JS."""
    def __init__(self, app, public_base=""):
        self.app = app
        self.public_origin = _public_origin(public_base)
        self.external = CORSMiddleware(app, allow_origins=["*"], allow_methods=["GET", "HEAD", "POST"],
                                       allow_headers=["*"], expose_headers=["*"])

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        path = scope["path"]
        if path.startswith("/v1/") or path == "/api/import":
            return await self.external(scope, receive, send)
        req = Request(scope)
        if req.method not in ("GET", "HEAD", "OPTIONS"):
            origins = req.headers.getlist("origin")
            host = req.headers.get("host")
            # A TLS proxy may replace Host with its internal destination. Only
            # the deployment's explicit public origin can authorize that case.
            # Never derive a trusted host from client-supplied forwarding headers.
            allowed = {self.public_origin, f"https://{host}"}
            if scope.get("scheme") == "http" and self.public_origin != f"https://{host}":
                allowed.add(f"http://{host}")
            if (req.headers.get("x-studio") != "1" or
                    len(origins) > 1 or (origins and origins[0] not in allowed) or
                    req.headers.get("sec-fetch-site") in ("cross-site", "same-site")):
                return await JSONResponse({"detail": "仅允许同源请求"}, 403)(scope, receive, send)

        async def private(message):
            if message["type"] == "http.response.start":
                from starlette.datastructures import MutableHeaders
                headers = MutableHeaders(scope=message)
                headers["Cache-Control"] = "private, no-store"
                headers["X-Frame-Options"] = "DENY"
                headers["X-Content-Type-Options"] = "nosniff"
                headers["Referrer-Policy"] = "no-referrer"
            await send(message)
        await self.app(scope, receive, private)


def queue_ahead(store, task) -> int:
    """Count unfinished jobs created before this one. Never include other prompts."""
    if not task or task.get("status") != "queued":
        return 0
    created = task.get("created_at") or 0
    tid = task.get("id")
    ahead = 0
    for other in store.tasks.values():
        if other.get("id") == tid:
            continue
        if other.get("status") not in ("queued", "processing"):
            continue
        other_created = other.get("created_at") or 0
        if other_created < created or (other_created == created and str(other.get("id") or "") < str(tid or "")):
            ahead += 1
    return ahead


_SECRET_VALUE_RE = re.compile(
    r"(?i)\b(?:hatch_sess|hatch_gw|hatch_vml|__Host-hatch_one_tap|hatch_native_auth_device|"
    r"authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|cookie)\b\s*[:=]\s*([^\s,;]+)"
)
_PROXY_CRED_RE = re.compile(r"://([^/\s:@]+):([^/\s@]+)@")
_LONG_SECRET_RE = re.compile(r"\b(?:[A-Za-z0-9_\-]{32,}|[A-Fa-f0-9]{32,})\b")
_INTERNAL_PATH_RE = re.compile(r"(?:/opt/|/home/|/tmp/|/var/|\\\\)[^\s]+")
_USEFUL_ERROR_MARKERS = (
    "找不到上传控件", "找不到聊天输入框", "页面尚未就绪", "页面加载超时",
    "页面网关连接超时", "Connecting...", "提示词发送未确认", "提示词没有发出去",
    "等待生成超时", "参考素材", "参考图", "附加参考", "上传未确认",
    "未确认会话失效", "重新登录", "重新导入 cookie", "账号代理", "代理",
    "额度", "地区", "使用政策", "无法生成", "拒绝", "不可用", "过载",
    "503", "任务已取消", "服务重启", "没有可用的生成账号", "排队时限",
    "生成时限已到", "生成准备超时", "任务准备超时", "没有其他可用账号",
    "等待空闲账号超时", "素材", "提示词", "Muse", "muse.ai",
)
_GENERIC_FAILED = "生成未完成，请稍后重试。若多次失败，请联系管理员。"


def public_task_error(raw) -> str:
    """Return a canvas-safe failure reason without cookies, tokens or internals."""
    text = " ".join(str(raw or "").split())
    if not text:
        return _GENERIC_FAILED
    text = _PROXY_CRED_RE.sub("://***:***@", text)
    text = _SECRET_VALUE_RE.sub(lambda m: m.group(0)[:m.start(1) - m.start(0)] + "[已隐藏]", text)
    text = _INTERNAL_PATH_RE.sub("[路径已隐藏]", text)
    text = _LONG_SECRET_RE.sub("[已隐藏]", text)
    text = text.strip(" ;,")
    if not text or text in {"[已隐藏]", "[路径已隐藏]"}:
        return _GENERIC_FAILED
    useful = any(marker.lower() in text.lower() for marker in _USEFUL_ERROR_MARKERS)
    if not useful:
        return _GENERIC_FAILED
    if len(text) > 240:
        text = text[:240].rstrip() + "…"
    return text


def task_view(task, store=None):
    row = {k: task.get(k) for k in (
        "id", "kind", "prompt", "size", "duration", "status", "created_at", "updated_at", "has_reference")}
    for key in ("source_media", "video_mode", "edit", "reference_media_list"):
        if task.get(key) not in (None, "", [], False):
            row[key] = task.get(key)
    if row["status"] == "queued" and store is not None:
        ahead = queue_ahead(store, task)
        row["queue_ahead"] = ahead
        row["wait_reason"] = (f"前面还有 {ahead} 个任务" if ahead
                              else "正在等待空闲生成资源")
    elif row["status"] == "processing":
        row["wait_reason"] = "正在生成"
    if row["status"] == "completed":
        name = (task.get("result") or {}).get("filename")
        if valid_name(name):
            row["url"] = web_url(name)
    elif row["status"] == "failed":
        row["error"] = public_task_error(task.get("error") or task.get("last_error"))
    return row


def install(app, site, store, submit, media, thumbnail):
    @app.get("/api/auth/me")
    def me(request: Request):
        u = site.session(request)
        return {"user": public(u) if u else None}

    @app.post("/api/auth/register", status_code=201)
    def register(req: Credentials, request: Request):
        site.limit("signup:" + request.client.host, 12, 3600)
        site.create_user(req.name, req.password.get_secret_value())
        return {"status": "pending"}

    @app.post("/api/auth/login")
    def login(req: Credentials, request: Request, response: Response):
        site.limit("login:" + request.client.host, 60, 300)
        site.limit("account:" + req.name.lower(), 12, 300)
        with site.db() as db:
            u = db.execute("SELECT * FROM users WHERE name=?", (req.name,)).fetchone()
        if not verify(u["password"] if u else site.dummy, req.password.get_secret_value()) or not u:
            raise HTTPException(401, "账号或密码错误")
        if u["status"] != "approved":
            raise HTTPException(403, {"pending": "账号正在等待审批", "rejected": "注册申请未通过",
                                      "disabled": "账号已停用"}[u["status"]])
        token = secrets.token_urlsafe(32)
        with site.db() as db:
            db.execute("DELETE FROM sessions WHERE expires<=?", (now(),))
            if not db.execute("""INSERT INTO sessions SELECT ?,id,? FROM users
                    WHERE id=? AND password=? AND status='approved'""",
                    (digest(token), now()+SESSION_SECONDS, u["id"], u["password"])).rowcount:
                raise HTTPException(403, "账号已更新，请重新登录")
            db.execute("UPDATE users SET last_login=? WHERE id=?", (now(), u["id"]))
            audit(db, u["name"], "登录", u["name"])
        local = request.url.hostname in ("localhost", "127.0.0.1", "::1", "testserver")
        secure = (not local or request.url.scheme == "https" or
                  request.headers.get("origin", "").startswith("https://"))
        response.set_cookie(COOKIE, token, max_age=SESSION_SECONDS, httponly=True,
                            secure=secure, samesite="lax")
        return {"user": public(u)}

    @app.post("/api/auth/logout")
    def logout(request: Request, response: Response):
        with site.db() as db:
            db.execute("DELETE FROM sessions WHERE digest=?", (digest(request.cookies.get(COOKIE, "")),))
        response.delete_cookie(COOKIE)
        return {"ok": True}

    @app.post("/api/auth/password")
    def change(req: ChangePassword, user=Depends(site.user)):
        site.limit("password:" + user["id"], 10, 300)
        if not verify(user["password"], req.current.get_secret_value()):
            raise HTTPException(403, "当前密码错误")
        encoded = encode_password(req.password.get_secret_value())
        with site.db() as db:
            if not db.execute("UPDATE users SET password=? WHERE id=? AND password=?",
                              (encoded, user["id"], user["password"])).rowcount:
                raise HTTPException(409, "密码已更新")
            db.execute("DELETE FROM sessions WHERE uid=?", (user["id"],))
            audit(db, user["name"], "修改密码", user["name"])
        return {"ok": True}

    @app.get("/admin/users")
    def users(owner=Depends(site.owner)):
        with site.db() as db:
            rows = db.execute("""SELECT u.*, count(j.id) AS total,
                count(CASE WHEN j.status='completed' THEN 1 END) AS completed,
                count(CASE WHEN j.status='failed' THEN 1 END) AS failed
                FROM users u LEFT JOIN jobs j ON u.id=j.uid GROUP BY u.id
                ORDER BY (u.status='pending') DESC,u.created DESC""").fetchall()
            history = db.execute("SELECT * FROM audit ORDER BY id DESC LIMIT 100").fetchall()
            stats = db.execute("""SELECT kind, count(*) AS total,
                count(CASE WHEN status='completed' THEN 1 END) AS completed,
                count(CASE WHEN status='failed' THEN 1 END) AS failed FROM jobs
                WHERE uid IS NOT NULL GROUP BY kind""").fetchall()
        return {"users": [dict(public(r), total=r["total"], completed=r["completed"],
                               failed=r["failed"]) for r in rows],
                "usage": [dict(r) for r in stats], "audit": [dict(r) for r in history]}

    @app.post("/admin/users/{uid}")
    def manage(uid: str, req: UserAction, owner=Depends(site.owner)):
        action = req.action
        transitions = {"approve": (("pending","rejected"), "approved"),
                       "reject": (("pending",), "rejected"),
                       "disable": (("approved",), "disabled"),
                       "restore": (("disabled",), "approved")}
        encoded = encode_password(req.password.get_secret_value()) if action == "reset" and req.password else None
        with site.db() as db:
            db.execute("BEGIN IMMEDIATE")
            target = db.execute("SELECT * FROM users WHERE id=? AND role='user'", (uid,)).fetchone()
            if not target:
                raise HTTPException(404, "未找到普通用户")
            if action in transitions:
                source, status = transitions[action]
                if target["status"] not in source:
                    raise HTTPException(409, "状态已变化，请刷新")
                db.execute("UPDATE users SET status=? WHERE id=?", (status, uid))
            elif action == "reset" and encoded:
                db.execute("UPDATE users SET password=? WHERE id=?", (encoded, uid))
            elif action != "revoke" and action != "access":
                raise HTTPException(400, "无效操作或缺少新密码")
            if action in ("access", "approve"):
                db.execute("UPDATE users SET image=coalesce(?,image),video=coalesce(?,video) WHERE id=?",
                           (req.image, req.video, uid))
            if action in ("disable", "reject", "reset", "revoke"):
                db.execute("DELETE FROM sessions WHERE uid=?", (uid,))
            detail = action
            if action in ("access", "approve"):
                detail += f" image={req.image} video={req.video}"
            audit(db, owner["name"], detail, target["name"])
        return {"ok": True}

    @app.post("/admin/import-ticket")
    def issue(owner=Depends(site.owner)):
        token = "import_" + secrets.token_urlsafe(32)
        with site.db() as db:
            db.execute("DELETE FROM tickets WHERE expires<=? OR session=?", (now(), owner["digest"]))
            db.execute("INSERT INTO tickets VALUES(?,?,?)", (digest(token), owner["digest"], now()+300))
            audit(db, owner["name"], "签发导入凭证", "5 分钟")
        return {"ticket": token}

    @app.post("/api/tasks/{kind}", status_code=202)
    async def create(kind: str, req: Creation, request: Request, user=Depends(site.user)):
        if kind not in ("image", "video") or not user[kind]:
            raise HTTPException(403, "没有该生成权限，请联系总管理员")
        site.limit("create:" + user["id"], 60, 60)
        if kind == "image" and req.size == "21:9":
            raise HTTPException(400, "不支持该图片比例")
        try:
            return await submit(kind, req, user["id"], request.headers.get("idempotency-key"))
        except HTTPException as e:
            msg = "队列繁忙，请稍后再试" if e.status_code in (429, 503) else "请检查输入参数和参考图片"
            raise HTTPException(e.status_code, msg) from None

    @app.get("/api/tasks")
    def tasks(user=Depends(site.user)):
        with site.db() as db:
            ids = db.execute("SELECT id FROM jobs WHERE uid=? ORDER BY created DESC,rowid DESC",
                             (user["id"],)).fetchall()
        return {"tasks": [task_view(t, store) for row in ids if (t := store.get_task(row["id"]))
                          and t.get("owner_id") == user["id"]]}

    @app.get("/api/tasks/{tid}")
    def task(tid: str, user=Depends(site.user)):
        item = store.get_task(tid)
        if not item or item.get("owner_id") != user["id"]:
            raise HTTPException(404, "未找到任务")
        return task_view(item, store)

    @app.get("/api/media")
    def files(user=Depends(site.user)):
        with site.db() as db:
            rows = db.execute("""SELECT name,kind,created,job FROM assets
                WHERE uid=? ORDER BY created DESC,rowid DESC""", (user["id"],)).fetchall()
        items = []
        for r in rows:
            path = site.media / r["name"]
            if not path.is_file() or path.is_symlink():
                continue
            item = dict(r, url=web_url(r["name"]))
            task = store.get_task(r["job"])
            if task and task.get("owner_id") == user["id"]:
                item.update(task_view(task, store))
            items.append(item)
        return {"media": items}

    @app.get("/api/canvas")
    def read_canvas(user=Depends(site.user)):
        with site.db() as db:
            row = db.execute("SELECT payload, updated FROM canvas WHERE uid=?",
                             (user["id"],)).fetchone()
        if not row:
            return {"canvas": None}
        try:
            payload = __import__("json").loads(row["payload"])
        except ValueError:
            return {"canvas": None}
        if not isinstance(payload, dict):
            return {"canvas": None}
        payload["savedAt"] = row["updated"]
        return {"canvas": payload}

    @app.put("/api/canvas")
    def write_canvas(req: CanvasState, user=Depends(site.user)):
        import json
        payload = req.model_dump()
        encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        if len(encoded.encode()) > 8_000_000:
            raise HTTPException(413, "画布状态过大，请减少导入原图后再同步")
        stamp = now()
        payload["savedAt"] = stamp
        encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        with site.db() as db:
            db.execute("""INSERT INTO canvas(uid,payload,updated) VALUES(?,?,?)
                ON CONFLICT(uid) DO UPDATE SET payload=excluded.payload, updated=excluded.updated""",
                       (user["id"], encoded, stamp))
        return {"ok": True, "savedAt": stamp}

    @app.get("/api/media/{name}")
    @app.head("/api/media/{name}")
    def download(name: str, request: Request, user=Depends(site.user)):
        site.allow_file(request, name, web=True)
        return media(name)

    @app.get("/api/media/{name}/thumbnail")
    def thumb(name: str, request: Request, user=Depends(site.user)):
        site.allow_file(request, name, web=True)
        return thumbnail(name)
