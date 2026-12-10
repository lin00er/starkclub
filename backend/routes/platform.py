"""公开个人注册、登录、创建社团及邀请码入社；不接受客户端指定成员角色。"""
import json
import re
import secrets
import time
from contextlib import closing

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from .admin import success, failure
from ..database import connect, initialize_database
from ..services.admin_auth import digest, session_member
from ..services.member_invitations import write_transaction
from ..services.platform_accounts import (
    PlatformError, platform_database, platform_directory, platformCookie,
    clubCodePattern, usernamePattern, limit, encode_password, verify_password,
    require_user, user_profile, issue_platform_session, find_club, use_club,
    membership_rows, add_member, revoke_linked_sessions,
)

router = APIRouter(prefix='/api/platform')


class Register(BaseModel):
    model_config = ConfigDict(extra='forbid')
    username: str = Field(min_length=3, max_length=80)
    displayName: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=8, max_length=128)
    confirmPassword: str = Field(min_length=8, max_length=128)


class Login(BaseModel):
    username: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=1, max_length=256)


def set_platform_cookie(response, request, token):
    response.set_cookie(platformCookie, token, httponly=True, samesite='strict', secure=request.url.scheme == 'https', max_age=8 * 3600)


@router.post('/registrations')
def register(body: Register, request: Request, response: Response):
    """任何人可注册个人账号；注册本身不授予任何社团的数据权限。"""
    username, displayName = body.username.strip(), body.displayName.strip()
    if not re.fullmatch(usernamePattern, username) or not displayName or any(ord(char) < 32 for char in displayName):
        return failure(422, '请填写姓名及3～80位字母、数字、下划线、横线或点组成的账号')
    if body.password != body.confirmPassword or not body.password.strip():
        return failure(422, '两次密码必须一致且不能全为空白')
    with platform_database() as db:
        limit(db, request, 'register', 5)
        encoded = encode_password(body.password)
        with write_transaction(db):
            if db.execute('SELECT 1 FROM users WHERE username=? COLLATE NOCASE', (username,)).fetchone():
                return failure(409, '该账号名已被使用')
            userId = db.execute('INSERT INTO users(username,password_hash,display_name) VALUES(?,?,?)', (username, encoded, displayName)).lastrowid
            token = issue_platform_session(db, userId)
            user = db.execute('SELECT * FROM users WHERE id=?', (userId,)).fetchone()
        set_platform_cookie(response, request, token)
        return success(user_profile(user))


@router.post('/sessions')
def login(body: Login, request: Request, response: Response):
    with platform_database() as db:
        limit(db, request, 'login', 20)
        row = db.execute('SELECT * FROM users WHERE username=? COLLATE NOCASE', (body.username.strip(),)).fetchone()
        if not verify_password(row['password_hash'] if row else None, body.password):
            return failure(401, '账号或密码错误')
        with db:
            token = issue_platform_session(db, row['id'])
        set_platform_cookie(response, request, token)
        return success(user_profile(row))


@router.get('/sessions/current')
def current_session(request: Request):
    with platform_database() as db:
        return success(user_profile(require_user(db, request)))


@router.delete('/sessions/current')
def logout(request: Request, response: Response):
    """仅撤销当前个人会话及由它打开的社团会话，其他设备不受影响。"""
    with platform_database() as db, write_transaction(db):
        session = db.execute('SELECT id FROM sessions WHERE token_hash=?', (digest(request.cookies.get(platformCookie, '')),)).fetchone()
        if session:
            revoke_linked_sessions(db, [session['id']])
    response.delete_cookie(platformCookie)
    for name in request.cookies:
        if name.startswith(('stackclub_admin_', 'stackclub_planning_')):
            response.delete_cookie(name)
    return success()


@router.get('/clubs')
def my_clubs(request: Request):
    result = []
    with platform_database() as db:
        user = require_user(db, request)
        for row in membership_rows(db, user['id']):
            club = find_club(row['code'])
            with use_club(club), closing(connect()) as local:
                member = local.execute('SELECT role,active FROM members WHERE id=?', (row['member_id'],)).fetchone()
                name = local.execute('SELECT name FROM club_settings WHERE id=1').fetchone()
            if member and member['active']:
                result.append({'code': row['code'], 'name': name[0] if name else row['name'], 'role': member['role']})
    return success(result)


class ClubCreate(BaseModel):
    model_config = ConfigDict(extra='forbid')
    name: str = Field(min_length=1, max_length=80)
    code: str = Field(min_length=3, max_length=40)
    description: str = Field(default='', max_length=2000)


@router.post('/clubs')
def create_club(body: ClubCreate, request: Request):
    """已登录个人创建空白社团，首任社长由服务端绑定当前账号。"""
    name, code = body.name.strip(), body.code.strip().lower()
    if not name or any(ord(char) < 32 for char in name) or not re.fullmatch(clubCodePattern, code):
        return failure(422, '社团名称不能为空，标识须为3～40位小写字母、数字或横线且以字母开头')
    with platform_database() as db:
        user = require_user(db, request)
        limit(db, request, 'create-club', 5)
        with write_transaction(db):
            if db.execute('SELECT 1 FROM clubs WHERE code=?', (code,)).fetchone():
                return failure(409, '该社团标识已被使用，请更换')
            storageKey = secrets.token_hex(24)
            directory = platform_directory() / storageKey
            directory.mkdir(exist_ok=False)
            club = {'code': code, 'name': name, 'directory': directory}
            try:
                with use_club(club):
                    initialize_database()
                    with closing(connect()) as local, local:
                        memberId = add_member(local, user, 'president')
                        local.execute('INSERT INTO club_settings(id,name,description,achievements) VALUES(1,?,?,?)', (name, body.description.strip(), json.dumps([])))
                clubId = db.execute('INSERT INTO clubs(code,name,storage_key) VALUES(?,?,?)', (code, name, storageKey)).lastrowid
                db.execute('INSERT INTO memberships(user_id,club_id,member_id) VALUES(?,?,?)', (user['id'], clubId, memberId))
            except Exception:
                # 只移除本次刚创建的空白目录及其数据库，绝不清理既有社团。
                if directory.parent.resolve() == platform_directory():
                    (directory / 'club.sqlite3').unlink(missing_ok=True)
                    directory.rmdir()
                raise
    return success({'code': code, 'name': name, 'role': 'president'})


@router.post('/clubs/{code}/sessions')
def enter_club(code: str, request: Request, response: Response):
    """重验在职身份及当前授权后签发该社团专属会话。"""
    from ..services.permissions import profile_for
    from .activity_plans import planning_account
    with platform_database() as db, write_transaction(db):
        user = require_user(db, request)
        club = find_club(code)
        membership = db.execute('SELECT member_id FROM memberships WHERE user_id=? AND club_id=?', (user['id'], club['id'])).fetchone()
        if membership is None:
            return failure(403, '你尚未加入此社团，请先使用邀请码加入')
        with use_club(club), closing(connect()) as local, write_transaction(local):
            member = local.execute('SELECT id,role,department_id FROM members WHERE id=? AND active=1', (membership['member_id'],)).fetchone()
            if member is None:
                return failure(403, '成员身份已失效，请联系社团管理者')
            managed = member['role'] in ('president', 'department_admin') or local.execute('SELECT 1 FROM specialist_roles WHERE id=?', (member['id'],)).fetchone() or profile_for(local, member['id']) is not None
            kind = 'admin' if managed else 'member'
            token = secrets.token_urlsafe(32)
            if managed:
                local.execute('INSERT OR IGNORE INTO admin_credentials(id,username,password_hash) SELECT id,username,password_hash FROM member_credentials WHERE id=?', (member['id'],))
            table = 'admin_sessions' if managed else 'member_sessions'
            # 每次进入更新本浏览器该社团会话；避免反复进入累积有效令牌。
            previous = request.cookies.get(('stackclub_admin_' if managed else 'stackclub_planning_') + code)
            if previous:
                local.execute('DELETE FROM ' + table + ' WHERE token_hash=?', (digest(previous),))
            local.execute('INSERT INTO ' + table + '(member_id,token_hash,expires_at) VALUES(?,?,?)', (member['id'], digest(token), min(user['session_expires_at'], int(time.time()) + 8 * 3600)))
            from ..services.platform_accounts import workspace_profile
            account = workspace_profile(local, session_member(local, token) if managed else planning_account(member))
        db.execute('INSERT INTO session_links(session_id,club_id,token_hash,kind) VALUES(?,?,?,?)', (user['session_id'], club['id'], digest(token), kind))
    cookie = ('stackclub_admin_' if managed else 'stackclub_planning_') + code
    response.set_cookie(cookie, token, httponly=True, samesite='strict', secure=request.url.scheme == 'https', max_age=8 * 3600)
    response.delete_cookie(('stackclub_planning_' if managed else 'stackclub_admin_') + code)
    return success(account | {'clubCode': code, 'clubName': club['name'], 'platformAccount':True,'username':user['username'],'displayName':user['display_name']})


class JoinClub(BaseModel):
    model_config = ConfigDict(extra='forbid')
    invitation: str = Field(min_length=1, max_length=128)


@router.post('/club-memberships')
def join_club(body: JoinClub, request: Request):
    with platform_database() as db:
        user = require_user(db, request)
        limit(db, request, 'join-club')
        with write_transaction(db):
            invitation = db.execute('''SELECT i.*,c.code,c.name FROM invitations i JOIN clubs c ON c.id=i.club_id
                WHERE i.code_hash=? AND i.expires_at>? AND i.consumed_by IS NULL AND i.revoked_at IS NULL''', (digest(body.invitation.strip()), int(time.time()))).fetchone()
            if invitation is None:
                return failure(403, '邀请码无效、已使用、已撤销或已过期')
            if db.execute('SELECT 1 FROM memberships WHERE user_id=? AND club_id=?', (user['id'], invitation['club_id'])).fetchone():
                return failure(409, '你已加入过此社团，请从我的社团进入或联系管理者')
            club = find_club(invitation['code'])
            with use_club(club), closing(connect()) as local, write_transaction(local):
                issuer = local.execute('SELECT role FROM members WHERE id=? AND active=1', (invitation['issued_by'],)).fetchone()
                if not issuer or issuer['role'] != 'president':
                    return failure(403, '邀请发放者身份已变更，请联系现任社长重新邀请')
                departmentId = invitation['department_id']
                if departmentId is not None and not local.execute('SELECT 1 FROM departments WHERE id=? AND archived=0', (departmentId,)).fetchone():
                    return failure(409, '邀请对应部门已失效，请联系社长重新邀请')
                memberId = add_member(local, user, 'member', departmentId)
                member = local.execute('SELECT active FROM members WHERE id=?', (memberId,)).fetchone()
                if not member['active']:
                    return failure(403, '原成员身份已被移除，请联系社长处理')
            db.execute('INSERT INTO memberships(user_id,club_id,member_id) VALUES(?,?,?)', (user['id'], invitation['club_id'], memberId))
            db.execute('UPDATE invitations SET consumed_by=?,update_time=CURRENT_TIMESTAMP WHERE id=? AND consumed_by IS NULL', (user['id'], invitation['id']))
    return success({'code': invitation['code'], 'name': invitation['name'], 'role': 'member'})
