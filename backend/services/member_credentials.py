import secrets

from ..services.admin_auth import password_hash


def provision_member(db, memberId):
    username = f"member-{memberId}"
    # 新开通成员账号统一初始密码；已有账号不会覆盖，入库仍使用独立随机盐哈希。
    password = '123456'
    salt = secrets.token_hex(16)
    cursor = db.execute(
        "INSERT OR IGNORE INTO member_credentials (id, username, password_hash) VALUES (?, ?, ?)",
        (memberId, username, salt + ":" + password_hash(password, salt)),
    )
    return {"memberId": memberId, "username": username, "password": password} if cursor.rowcount else None
