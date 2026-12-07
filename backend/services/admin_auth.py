import hashlib
import hmac
import secrets
import time

from .member_invitations import write_transaction


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def password_hash(password, salt):
    return hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=16384, r=8, p=1).hex()


def bootstrap_president(connection, username, password):
    """仅在命令行初始化第一个社长账号。"""
    username = username.strip()
    if not username or len(username) > 80 or not 12 <= len(password) <= 256:
        raise ValueError("账号需为 1 到 80 字符，密码需为 12 到 256 字符")
    salt = secrets.token_hex(16)
    encoded = salt + ":" + password_hash(password, salt)
    with write_transaction(connection):
        if connection.execute("SELECT 1 FROM admin_credentials LIMIT 1").fetchone():
            raise ValueError("管理员账号已初始化")
        memberId = connection.execute(
            "INSERT INTO members (display_name, role) VALUES (?, 'president')", (username,)
        ).lastrowid
        connection.execute(
            "INSERT INTO admin_credentials (id, username, password_hash) VALUES (?, ?, ?)",
            (memberId, username, encoded),
        )


def login(connection, username, password):
    account = connection.execute('''SELECT c.id,c.password_hash,m.role FROM admin_credentials c JOIN members m ON m.id=c.id
        WHERE c.username=? AND m.active=1''',(username.strip(),)).fetchone()
    if account is None:
        account=connection.execute('''SELECT c.id,c.password_hash,m.role FROM member_credentials c JOIN members m ON m.id=c.id
            WHERE c.username=? AND m.active=1''',(username.strip(),)).fetchone()
    if account is not None:
        from .permissions import profile_for
        allowed=account['role'] in ('president','department_admin') or connection.execute('SELECT 1 FROM specialist_roles WHERE id=?',(account['id'],)).fetchone() or profile_for(connection,account['id']) is not None
        if not allowed:account=None
    salt, expected = account["password_hash"].split(":") if account else ("0" * 32, "0" * 128)
    if not hmac.compare_digest(password_hash(password, salt), expected) or account is None:
        raise PermissionError("账号或密码错误")
    token = secrets.token_urlsafe(32)
    now = int(time.time())
    with connection:
        # 继承默认授权的成员复用既有凭据；后台会话外键仍指向后台凭据表。
        connection.execute("""INSERT INTO admin_credentials(id,username,password_hash)
            SELECT id,username,password_hash FROM member_credentials WHERE id=?
            AND NOT EXISTS(SELECT 1 FROM admin_credentials WHERE id=?)""",(account['id'],account['id']))
        connection.execute("DELETE FROM admin_sessions WHERE expires_at <= ?", (now,))
        connection.execute(
            "INSERT INTO admin_sessions (member_id, token_hash, expires_at) VALUES (?, ?, ?)",
            (account["id"], digest(token), now + 8 * 3600),
        )
    return token


def session_member(connection, token):
    row = connection.execute(
        """SELECT m.id, m.role, p.specialty FROM admin_sessions s JOIN members m ON m.id = s.member_id
           LEFT JOIN specialist_roles p ON p.id = m.id
           WHERE s.token_hash = ? AND s.expires_at > ? AND m.active = 1
           """,
        (digest(token), int(time.time())),
    ).fetchone()
    if row is None:
        raise PermissionError("请重新登录")
    from .permissions import profile_for
    if row['role'] not in ('president','department_admin') and row['specialty'] is None and profile_for(connection,row['id']) is None:
        raise PermissionError('请重新登录')
    from .permissions import effective_actor
    return effective_actor(connection,row)


def logout(connection, token):
    with connection:
        # 继承默认授权的成员复用既有凭据；后台会话外键仍指向后台凭据表。
        connection.execute("""INSERT INTO admin_credentials(id,username,password_hash)
            SELECT id,username,password_hash FROM member_credentials WHERE id=?
            AND NOT EXISTS(SELECT 1 FROM admin_credentials WHERE id=?)""",(account['id'],account['id']))
        connection.execute("DELETE FROM admin_sessions WHERE token_hash = ?", (digest(token),))
