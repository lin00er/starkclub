import hmac
import os
import time
import json
import secrets
from urllib.error import URLError
from urllib.parse import urlencode
from urllib.request import urlopen

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from .admin import Database, failure, success
from ..services.admin_auth import digest, password_hash
from ..services.member_invitations import find_wechat_member, redeem_invitation

router = APIRouter(prefix="/api")


class WechatLogin(BaseModel):
    code: str = Field(min_length=1, max_length=128)
    invitation: str = Field(default="", max_length=100)


def exchange_code(code):
    from contextlib import closing
    from ..database import connect
    from ..services.wechat_notifications import wechat_credentials
    with closing(connect()) as db:
        appId,secret=wechat_credentials(db)
    if not appId or not secret:
        raise RuntimeError("微信登录尚未配置")
    query = urlencode({"appid": appId, "secret": secret, "js_code": code, "grant_type": "authorization_code"})
    try:
        with urlopen("https://api.weixin.qq.com/sns/jscode2session?" + query, timeout=8) as response:
            data = json.load(response)
    except (URLError, TimeoutError, ValueError):
        raise RuntimeError("微信登录服务暂时不可用") from None
    openId = data.get("openid")
    if not isinstance(openId, str) or not openId:
        raise ValueError("微信登录凭证无效，请重试")
    return openId


@router.post("/member-sessions")
def create_member_session(body: WechatLogin, db: Database):
    try:
        openId = exchange_code(body.code)
        member = find_wechat_member(db, openId)
        if member is None:
            if not body.invitation.strip():
                return failure(409, "请填写管理员发放的邀请码")
            redeem_invitation(db, openId, body.invitation)
            member = find_wechat_member(db, openId)
    except RuntimeError as error:
        return failure(503, str(error))
    except ValueError as error:
        return failure(400, str(error))
    if member is None:
        return failure(403, "成员账号不可用")
    return issue_session(db, member["id"])


class PasswordLogin(BaseModel):
    username: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=1, max_length=256)


@router.post("/member-password-sessions")
def create_password_session(body: PasswordLogin, db: Database):
    row = db.execute(
        """SELECT c.id,c.password_hash FROM member_credentials c JOIN members m ON m.id = c.id
           WHERE c.username = ? AND m.active = 1""", (body.username.strip(),)
    ).fetchone()
    salt, expected = row["password_hash"].split(":") if row else ("0"*32, "0"*128)
    if not hmac.compare_digest(password_hash(body.password, salt), expected) or row is None:
        return failure(401, "账号或密码错误")
    return issue_session(db, row["id"])


def issue_session(db, memberId):
    token = secrets.token_urlsafe(32)
    now = int(time.time())
    with db:
        db.execute("DELETE FROM member_sessions WHERE expires_at <= ?", (now,))
        db.execute(
            "INSERT INTO member_sessions(member_id, token_hash, expires_at) VALUES (?, ?, ?)",
            (memberId, digest(token), now + 8 * 3600),
        )
    return success({"token": token, "memberId": memberId})


def member_session(request, db):
    scheme, _, token = request.headers.get("Authorization", "").partition(" ")
    if not scheme:
        scheme, token = 'bearer', request.cookies.get('stackclub_planning', '')
    if scheme.lower() != "bearer" or not token:
        return None
    return db.execute(
        """SELECT m.id, m.role, m.department_id FROM member_sessions s
           JOIN members m ON m.id = s.member_id
           WHERE s.token_hash = ? AND s.expires_at > ? AND m.active = 1""",
        (digest(token), int(time.time())),
    ).fetchone()


@router.get("/member-sessions/current")
def current_member_session(request: Request, db: Database):
    member = member_session(request, db)
    return success(dict(member)) if member else failure(401, "请重新登录")
