import time
from collections.abc import Iterator
from contextlib import closing
from sqlite3 import Connection
from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from ..database import connect
from ..services.admin_auth import login, logout, session_member
from ..services.member_invitations import issue_invitation, revoke_invitation

router = APIRouter(prefix="/api")
cookieName = "stackclub_admin"


async def database(request:Request):
    from ..services.permissions import requestCapability,resolve_capability,check_request
    with closing(connect()) as connection:
        code=resolve_capability(request.url.path,request.method)
        token=requestCapability.set(code)
        try:
            check_request(connection,request,code)
            yield connection
        finally:requestCapability.reset(token)


Database = Annotated[Connection, Depends(database)]


class Credentials(BaseModel):
    username: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=1, max_length=256)


def success(data=None):
    return {"code": 0, "msg": "success", "data": data}


def failure(status, message):
    return JSONResponse({"code": status, "msg": message, "data": None}, status_code=status)


@router.post("/admin-sessions")
def create_session(credentials: Credentials, request: Request, response: Response, db: Database):
    """验证管理员账号密码并设置会话 Cookie。"""
    try:
        token = login(db, credentials.username, credentials.password)
    except PermissionError as error:
        return failure(401, str(error))
    response.set_cookie(
        cookieName, token, httponly=True, samesite="strict",
        secure=request.url.scheme == "https", max_age=8 * 3600,
    )
    response.delete_cookie('stackclub_planning')
    from ..services.platform_accounts import workspace_profile
    return success(workspace_profile(db, session_member(db, token)))


@router.get("/admin-sessions/current")
def current_session(request: Request, db: Database):
    try:
        return success(session_member(db, request.cookies.get(cookieName, "")))
    except PermissionError as error:
        return failure(401, str(error))


@router.delete("/admin-sessions/current")
def delete_session(request: Request, response: Response, db: Database):
    logout(db, request.cookies.get(cookieName, ""))
    response.delete_cookie(cookieName)
    return success()


@router.post("/members/{memberId}/invitations")
def create_member_invitation(memberId: int, request: Request, db: Database):
    """为指定成员签发 24 小时有效的一次性邀请码。"""
    try:
        actor = session_member(db, request.cookies.get(cookieName, ""))
    except PermissionError as error:
        return failure(401, str(error))
    if actor["role"] not in ("president", "department_admin"):
        return failure(403, "无权签发邀请码")
    expiresAt = int(time.time()) + 86400
    try:
        code = issue_invitation(db, actor["id"], memberId, expiresAt)
    except PermissionError as error:
        return failure(403, str(error))
    except ValueError as error:
        return failure(409, str(error))
    return success({"code": code, "expiresAt": expiresAt})


@router.delete("/members/{memberId}/invitations/current")
def delete_member_invitation(memberId: int, request: Request, db: Database):
    """撤销指定成员当前的邀请码。"""
    try:
        actor = session_member(db, request.cookies.get(cookieName, ""))
    except PermissionError as error:
        return failure(401, str(error))
    try:
        revoke_invitation(db, actor["id"], memberId)
    except PermissionError as error:
        return failure(403, str(error))
    return success()
