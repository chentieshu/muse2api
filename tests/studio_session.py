"""Issue a temporary owner session in isolated fixtures for admin HTTP tests."""
import secrets
import time

from studio import COOKIE, digest


def owner_headers(site):
    token = secrets.token_urlsafe(32)
    uid = site.create_user("test_owner", secrets.token_urlsafe(32), owner=True)
    with site.db() as db:
        db.execute("INSERT INTO sessions VALUES(?,?,?)", (digest(token), uid, int(time.time()) + 600))
    return {"Cookie": COOKIE + "=" + token, "X-Studio": "1"}
