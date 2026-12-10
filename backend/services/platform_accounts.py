"""平台个人账号、社团目录及入社邀请；社团业务仍在各自数据库中校验。"""
import hmac
import os
import re
import secrets
import sqlite3
import time
from contextlib import closing, contextmanager
from pathlib import Path

from ..club_context import currentClub
from .admin_auth import digest, password_hash
from .member_invitations import write_transaction

platformCookie = 'stackclub_platform'
clubCodePattern = r'[a-z][a-z0-9-]{2,39}'
usernamePattern = r'[A-Za-z0-9_.-]{3,80}'


class PlatformError(Exception):
    def __init__(self, status, message):
        self.status, self.message = status, message


def platform_directory():
    default = Path(os.getenv('STACKCLUB_DB_PATH', str(Path(__file__).resolve().parents[1] / 'stackclub.sqlite3')))
    return Path(os.getenv('STACKCLUB_CLUBS_DIR', str(default.with_suffix('.clubs')))).resolve()


@contextmanager
def platform_database():
    root = platform_directory()
    root.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(root / 'platform.sqlite3', timeout=20, check_same_thread=False)) as db:
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA foreign_keys=ON')
        db.executescript('''
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE UNIQUE,
            password_hash TEXT NOT NULL, display_name TEXT NOT NULL,
            create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE IF NOT EXISTS sessions (
            id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), token_hash TEXT NOT NULL UNIQUE,
            expires_at INTEGER NOT NULL, create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE IF NOT EXISTS clubs (
            id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, storage_key TEXT NOT NULL UNIQUE,
            create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE IF NOT EXISTS memberships (
            id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), club_id INTEGER NOT NULL REFERENCES clubs(id),
            member_id INTEGER NOT NULL, create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(user_id,club_id), UNIQUE(club_id,member_id));
        CREATE TABLE IF NOT EXISTS invitations (
            id INTEGER PRIMARY KEY, club_id INTEGER NOT NULL REFERENCES clubs(id), department_id INTEGER,
            issued_by INTEGER NOT NULL, code_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL, consumed_by INTEGER REFERENCES users(id),
            revoked_at INTEGER, create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE IF NOT EXISTS session_links (
            id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            club_id INTEGER NOT NULL REFERENCES clubs(id), token_hash TEXT NOT NULL UNIQUE,
            kind TEXT NOT NULL CHECK(kind IN ('admin','member')),
            create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE IF NOT EXISTS attempts (
            id INTEGER PRIMARY KEY, subject_hash TEXT NOT NULL, action TEXT NOT NULL,
            create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
        ''')
        yield db


def limit(db, request, action, maximum=10):
    subject = digest(request.client.host if request.client else 'unknown')
    with write_transaction(db):
        count = db.execute("SELECT COUNT(*) FROM attempts WHERE subject_hash=? AND action=? AND create_time>datetime('now','-15 minutes')", (subject, action)).fetchone()[0]
        if count >= maximum:
            raise PlatformError(429, '操作过于频繁，请15分钟后重试')
        db.execute('INSERT INTO attempts(subject_hash,action) VALUES(?,?)', (subject, action))


def encode_password(password):
    salt = secrets.token_hex(16)
    return salt + ':' + password_hash(password, salt)


def verify_password(encoded, password):
    salt, expected = encoded.split(':') if encoded else ('0' * 32, '0' * 128)
    return hmac.compare_digest(password_hash(password, salt), expected) and encoded is not None


def require_user(db, request):
    row = db.execute('''SELECT u.*,s.id AS session_id,s.expires_at AS session_expires_at FROM sessions s JOIN users u ON u.id=s.user_id
        WHERE s.token_hash=? AND s.expires_at>?''', (digest(request.cookies.get(platformCookie, '')), int(time.time()))).fetchone()
    if row is None:
        raise PlatformError(401, '请先登录个人账号')
    return row


def user_profile(user):
    return {'id': user['id'], 'username': user['username'], 'displayName': user['display_name'], 'platformOnly': True}


def issue_platform_session(db, userId):
    token = secrets.token_urlsafe(32)
    db.execute('INSERT INTO sessions(user_id,token_hash,expires_at) VALUES(?,?,?)', (userId, digest(token), int(time.time()) + 8 * 3600))
    return token


def club_context(row):
    return dict(row) | {'directory': platform_directory() / row['storage_key']}


def find_club(code):
    if not re.fullmatch(clubCodePattern, code):
        raise PlatformError(404, '社团不存在，请核对社团标识')
    with platform_database() as db:
        row = db.execute('SELECT * FROM clubs WHERE code=?', (code,)).fetchone()
    if row is None:
        raise PlatformError(404, '社团不存在，请核对社团标识')
    result = club_context(row)
    if not (result['directory'] / 'club.sqlite3').is_file():
        raise PlatformError(503, '社团数据暂不可用，请联系维护者')
    return result


@contextmanager
def use_club(club):
    token = currentClub.set(club)
    try:
        yield
    finally:
        currentClub.reset(token)


def all_clubs():
    if not (platform_directory() / 'platform.sqlite3').exists():
        return []
    with platform_database() as db:
        return [club_context(row) for row in db.execute('SELECT * FROM clubs')]


def add_member(db, user, role, departmentId=None):
    """本地映射使跨库提交中断后可安全重试，不重复创建或恢复已移除成员。"""
    db.execute('''CREATE TABLE IF NOT EXISTS platform_member_links (
        id INTEGER PRIMARY KEY REFERENCES members(id), platform_user_id INTEGER NOT NULL UNIQUE,
        create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)''')
    found = db.execute('SELECT id FROM platform_member_links WHERE platform_user_id=?', (user['id'],)).fetchone()
    if found:
        return found['id']
    memberId = db.execute('INSERT INTO members(display_name,role,department_id) VALUES(?,?,?)', (user['display_name'], role, departmentId)).lastrowid
    db.execute('INSERT INTO platform_member_links(id,platform_user_id) VALUES(?,?)', (memberId, user['id']))
    # 平台账号由平台认证；本地凭据仅满足既有会话外键，不能用平台密码绕开平台会话。
    db.execute('INSERT INTO member_credentials(id,username,password_hash) VALUES(?,?,?)', (memberId, 'platform-' + secrets.token_hex(12), encode_password(secrets.token_urlsafe(48))))
    if role == 'president':
        db.execute('INSERT INTO admin_credentials(id,username,password_hash) SELECT id,username,password_hash FROM member_credentials WHERE id=?', (memberId,))
    return memberId


def membership_rows(db, userId):
    return db.execute('''SELECT c.*,m.member_id FROM memberships m JOIN clubs c ON c.id=m.club_id
        WHERE m.user_id=? ORDER BY m.id''', (userId,)).fetchall()


def revoke_linked_sessions(db, sessionIds):
    from ..database import connect
    for sessionId in sessionIds:
        rows = db.execute('''SELECT c.*,l.token_hash,l.kind FROM session_links l JOIN clubs c ON c.id=l.club_id
            WHERE l.session_id=?''', (sessionId,)).fetchall()
        for row in rows:
            with use_club(club_context(row)), closing(connect()) as local, local:
                table = 'admin_sessions' if row['kind'] == 'admin' else 'member_sessions'
                local.execute('DELETE FROM ' + table + ' WHERE token_hash=?', (row['token_hash'],))
        db.execute('DELETE FROM sessions WHERE id=?', (sessionId,))


def linked_platform_user(local, memberId):
    if not currentClub.get() or not local.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='platform_member_links'").fetchone():
        return None
    row = local.execute('SELECT platform_user_id FROM platform_member_links WHERE id=?', (memberId,)).fetchone()
    return row[0] if row else None


def workspace_profile(local, account):
    club = currentClub.get()
    if not club:
        return account
    name = local.execute('SELECT name FROM club_settings WHERE id=1').fetchone()
    result = dict(account) | {'clubCode': club['code'], 'clubName': name[0] if name else club['name']}
    if account.get('planningOnly') and account.get('role') == 'member':
        result['basicMember'] = True
    userId = linked_platform_user(local, account['id'])
    if userId is not None:
        with platform_database() as platform:
            user = platform.execute('SELECT username,display_name FROM users WHERE id=?', (userId,)).fetchone()
        if user:
            result.update({'username':user['username'],'displayName':user['display_name'],'platformAccount':True})
    return result
