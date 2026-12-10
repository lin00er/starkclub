import hashlib
import secrets
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path


def initialize(connection: sqlite3.Connection) -> None:
    schema = Path(__file__).resolve().parents[1] / "models" / "schema.sql"
    connection.executescript(schema.read_text(encoding="utf-8"))
    connection.row_factory = sqlite3.Row
    # 增量迁移兼容已有演示数据库，保留历史活动和借用记录。
    additions = {
        "departments": {"archived": "INTEGER NOT NULL DEFAULT 0", "recruitment_requirements": "TEXT NOT NULL DEFAULT ''"},
        "inventory": {"location": "TEXT NOT NULL DEFAULT ''", "stocked_at": "TEXT NOT NULL DEFAULT ''"},
        "loans": {"return_deadline": "INTEGER"},
        "activities": {"expected_attendees": "INTEGER NOT NULL DEFAULT 1"},
        "applications": {"department_id": "INTEGER REFERENCES departments(id)","screened_department_ids":"TEXT NOT NULL DEFAULT ''"},
        "documents": {"folder_id": "INTEGER REFERENCES document_folders(id)", "is_template": "INTEGER NOT NULL DEFAULT 0",
                      "department_id": "INTEGER REFERENCES departments(id)", "approval_status": "TEXT NOT NULL DEFAULT 'approved'",
                      "review_note": "TEXT NOT NULL DEFAULT ''", "reviewed_by": "INTEGER REFERENCES members(id)", "deleted_at": "TEXT"},
        "reimbursements": {"review_note": "TEXT NOT NULL DEFAULT ''", "reviewed_by": "INTEGER REFERENCES members(id)",
                          "expense_start_date": "TEXT NOT NULL DEFAULT ''", "expense_end_date": "TEXT NOT NULL DEFAULT ''",
                          "reference_no": "TEXT NOT NULL DEFAULT ''"},
    }
    additions["resume_review_sessions"]={"summary":"TEXT NOT NULL DEFAULT ''","summary_through_id":"INTEGER NOT NULL DEFAULT 0"}
    additions['resume_screenings']={'review_reason':"TEXT NOT NULL DEFAULT ''"}
    additions["document_folders"] = {"deleted_at": "TEXT"}
    additions["plan_ai_reviews"] = {"prompt": "TEXT NOT NULL DEFAULT ''"}
    additions["activities"]["deleted_at"]="TEXT"
    for table in ('activities','documents','loans','loan_returns','inventory_disposal_requests','reimbursements'):
        additions.setdefault(table, {})['reviewer_id'] = 'INTEGER REFERENCES members(id)'
    additions['reimbursements'].update({'paid_by':'INTEGER REFERENCES members(id)','paid_at':'TEXT'})
    for table, columns in additions.items():
        existing = {row[1] for row in connection.execute(f"PRAGMA table_info({table})")}
        for column, definition in columns.items():
            if column not in existing:
                connection.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")
    connection.execute("CREATE UNIQUE INDEX IF NOT EXISTS reimbursement_reference_idx ON reimbursements(reference_no) WHERE reference_no<>''")
    connection.commit()


@contextmanager
def write_transaction(connection: sqlite3.Connection):
    # 提前获取写锁，避免并发签发或兑换时读到同一个旧状态。
    connection.execute("BEGIN IMMEDIATE")
    with connection:
        yield


def require_invite_manager(connection, actorId, memberId):
    actor = connection.execute(
        "SELECT role, department_id FROM members WHERE id = ? AND active = 1",
        (actorId,),
    ).fetchone()
    member = connection.execute(
        "SELECT * FROM members WHERE id = ? AND active = 1", (memberId,)
    ).fetchone()
    if actor is None or member is None:
        raise PermissionError("无权管理该成员的邀请码")
    if actor["role"] == "president":
        return member
    if (
        actor["role"] == "department_admin"
        and actor["department_id"] is not None
        and actor["department_id"] == member["department_id"]
        and member["role"] == "member"
    ):
        return member
    raise PermissionError("无权管理该成员的邀请码")


def issue_invitation(connection, actorId, memberId, expiresAt):
    """为活跃成员签发邀请码，返回一次明文。调用方传入已认证的操作者。"""
    now = int(time.time())
    if expiresAt <= now:
        raise ValueError("有效期必须晚于当前时间")
    code = secrets.token_urlsafe(24)
    with write_transaction(connection):
        member = require_invite_manager(connection, actorId, memberId)
        if member["wechat_open_id"] is not None:
            raise ValueError("该成员已绑定微信")
        revoke_pending(connection, memberId, now)
        connection.execute(
            """INSERT INTO member_invitations
               (member_id, issued_by, code_hash, expires_at) VALUES (?, ?, ?, ?)""",
            (memberId, actorId, hashlib.sha256(code.encode()).hexdigest(), expiresAt),
        )
    return code


def revoke_pending(connection, memberId, now):
    connection.execute(
        """UPDATE member_invitations SET revoked_at = ?, update_time = CURRENT_TIMESTAMP
           WHERE member_id = ? AND consumed_at IS NULL AND revoked_at IS NULL
             AND expires_at > ?""",
        (now, memberId, now),
    )


def revoke_invitation(connection, actorId, memberId):
    """撤销指定成员当前生效的邀请码。"""
    with write_transaction(connection):
        require_invite_manager(connection, actorId, memberId)
        revoke_pending(connection, memberId, int(time.time()))


def find_wechat_member(connection, openId):
    """根据后端验证所得的微信标识查询可登录的成员。"""
    return connection.execute(
        "SELECT id, role FROM members WHERE wechat_open_id = ? AND active = 1",
        (openId,),
    ).fetchone()


def redeem_invitation(connection, openId, code):
    """使用后端验证所得的微信标识兑换邀请码，返回成员 ID。"""
    if not openId or not code:
        raise ValueError("缺少微信标识或邀请码")
    codeHash = hashlib.sha256(code.strip().encode()).hexdigest()
    with write_transaction(connection):
        now = int(time.time())
        invitation = connection.execute(
            """SELECT i.id, i.member_id FROM member_invitations i
               JOIN members m ON m.id = i.member_id
               WHERE i.code_hash = ? AND i.expires_at > ?
                 AND i.revoked_at IS NULL AND i.consumed_at IS NULL
                 AND m.active = 1 AND m.wechat_open_id IS NULL""",
            (codeHash, now),
        ).fetchone()
        if invitation is None:
            raise ValueError("邀请码无效或已过期")
        if connection.execute(
            "SELECT 1 FROM members WHERE wechat_open_id = ?", (openId,)
        ).fetchone():
            raise ValueError("该微信已绑定成员")
        connection.execute(
            "UPDATE members SET wechat_open_id = ?, update_time = CURRENT_TIMESTAMP WHERE id = ?",
            (openId, invitation["member_id"]),
        )
        connection.execute(
            "UPDATE member_invitations SET consumed_at = ?, update_time = CURRENT_TIMESTAMP WHERE id = ?",
            (now, invitation["id"]),
        )
        return invitation["member_id"]
