import io
import json
import secrets
import zipfile
from typing import Literal

from fastapi import APIRouter, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field

from ..services.admin_auth import password_hash
from ..services.member_invitations import write_transaction
from .admin import Database, cookieName, failure, success
from .documents import storage_path
from .membership import admin

router = APIRouter(prefix="/api")


class ManagerCredentials(BaseModel):
    username: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=12, max_length=256)
    assignment: Literal["department_admin", "finance", "assets"] = "department_admin"


class Handover(BaseModel):
    memberId: int
    confirmed: bool
    confirmationName: str | None = Field(default=None, max_length=80)


class DepartmentHandover(Handover):
    fromMemberId: int
    confirmationName: str = Field(min_length=1, max_length=80)


@router.post('/department-handovers')
def department_handover(body: DepartmentHandover, request: Request, db: Database):
    """本部门部长或社长交接部长身份，复用继任者已开通的成员账号，双方会话失效。"""
    actor, error = admin(request, db)
    if error is not None:
        return error
    if not body.confirmed or body.memberId == body.fromMemberId:
        return failure(422, '请核对继任者并二次确认交接')
    with write_transaction(db):
        actor, error = admin(request, db)
        if error is not None:
            return error
        source = db.execute('SELECT * FROM members WHERE id=? AND active=1', (body.fromMemberId,)).fetchone()
        target = db.execute('SELECT * FROM members WHERE id=? AND active=1', (body.memberId,)).fetchone()
        if not source or source['role'] != 'department_admin' or (actor['role'] != 'president' and actor['id'] != source['id']):
            return failure(403, '只能移交自己的部长权限，社长可代办部门交接')
        if (not target or target['role'] != 'member' or target['department_id'] != source['department_id']
                or body.confirmationName.strip() != target['display_name']
                or db.execute('SELECT 1 FROM specialist_roles WHERE id=?', (body.memberId,)).fetchone()
                or not db.execute('SELECT 1 FROM departments WHERE id=? AND archived=0', (source['department_id'],)).fetchone()):
            return failure(422, '请选择同一有效部门的普通在职成员，确认姓名须一致')
        account = db.execute('SELECT * FROM member_credentials WHERE id=?', (target['id'],)).fetchone()
        if not account:
            return failure(409, '请先在开通系统账号页面为继任者开通成员账号')
        if db.execute('SELECT 1 FROM admin_credentials WHERE username=? AND id!=?', (account['username'], target['id'])).fetchone():
            return failure(409, '继任者账号名与管理账号冲突，请先处理账号冲突')
        db.execute("""INSERT INTO admin_credentials(id,username,password_hash) VALUES(?,?,?)
            ON CONFLICT(id) DO UPDATE SET username=excluded.username,password_hash=excluded.password_hash,update_time=CURRENT_TIMESTAMP""",
                   (target['id'], account['username'], account['password_hash']))
        db.execute("UPDATE members SET role='member',update_time=CURRENT_TIMESTAMP WHERE id=?", (source['id'],))
        db.execute("UPDATE members SET role='department_admin',update_time=CURRENT_TIMESTAMP WHERE id=?", (target['id'],))
        for table in ('admin_sessions', 'member_sessions'):
            db.execute(f'DELETE FROM {table} WHERE member_id IN (?,?)', (source['id'], target['id']))
        db.execute('INSERT INTO department_handovers(department_id,from_member_id,to_member_id,operator_id) VALUES(?,?,?,?)',
                   (source['department_id'], source['id'], target['id'], actor['id']))
    return success({'requiresLogin': actor['id'] == source['id'], 'username': account['username']})


@router.put("/members/{memberId}/manager-credentials")
def grant_manager(memberId: int, body: ManagerCredentials, request: Request, db: Database):
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    username = body.username.strip()
    if not username:
        return failure(422, "请填写账号")
    salt = secrets.token_hex(16)
    encoded = salt + ":" + password_hash(body.password, salt)
    with write_transaction(db):
        row = db.execute(
            """SELECT m.role FROM members m JOIN departments d ON d.id = m.department_id
               WHERE m.id = ? AND m.active = 1""", (memberId,),
        ).fetchone()
        if not row or row["role"] == "president":
            return failure(409, "请选择在职的部门成员")
        if db.execute("SELECT 1 FROM admin_credentials WHERE username = ? AND id != ?", (username, memberId)).fetchone():
            return failure(409, "账号已存在")
        db.execute(
            """INSERT INTO admin_credentials (id, username, password_hash) VALUES (?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET username = excluded.username,
               password_hash = excluded.password_hash, update_time = CURRENT_TIMESTAMP""",
            (memberId, username, encoded),
        )
        role = "department_admin" if body.assignment == "department_admin" else "member"
        db.execute("UPDATE members SET role = ?, update_time = CURRENT_TIMESTAMP WHERE id = ?", (role, memberId))
        if role == "department_admin":
            db.execute("DELETE FROM specialist_roles WHERE id = ?", (memberId,))
        else:
            db.execute(
                """INSERT INTO specialist_roles (id, specialty) VALUES (?, ?)
                   ON CONFLICT(id) DO UPDATE SET specialty = excluded.specialty, update_time = CURRENT_TIMESTAMP""",
                (memberId, body.assignment),
            )
        db.execute("DELETE FROM admin_sessions WHERE member_id = ?", (memberId,))
    return success()


@router.delete("/members/{memberId}/manager-credentials")
def revoke_manager(memberId: int, request: Request, db: Database):
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    with write_transaction(db):
        member = db.execute("SELECT role FROM members WHERE id = ?", (memberId,)).fetchone()
        if member is None or member["role"] == "president":
            return failure(409, "不能撤销现任社长权限")
        db.execute("DELETE FROM admin_sessions WHERE member_id = ?", (memberId,))
        db.execute("DELETE FROM admin_credentials WHERE id = ?", (memberId,))
        db.execute("DELETE FROM specialist_roles WHERE id = ?", (memberId,))
        db.execute("UPDATE members SET role = 'member', update_time = CURRENT_TIMESTAMP WHERE id = ?", (memberId,))
    return success()


@router.post("/club-handovers")
def handover(body: Handover, request: Request, db: Database):
    if not body.confirmed:
        return failure(422, "请确认移交社长权限")
    with write_transaction(db):
        actor, error = admin(request, db, president=True)
        if error is not None:
            return error
        target = db.execute(
            """SELECT m.id,m.display_name FROM members m JOIN admin_credentials c ON c.id = m.id
               WHERE m.id = ? AND m.role = 'department_admin' AND m.active = 1""",
            (body.memberId,),
        ).fetchone()
        if not target:
            return failure(409, "请选择已配置后台账号的在职部长")
        if body.confirmationName is not None and body.confirmationName.strip() != target['display_name']:
            return failure(422, '继任者确认姓名不一致')
        db.execute("UPDATE members SET role = 'president', update_time = CURRENT_TIMESTAMP WHERE id = ?", (body.memberId,))
        db.execute("UPDATE members SET role = 'member', update_time = CURRENT_TIMESTAMP WHERE id = ?", (actor["id"],))
        db.execute("DELETE FROM admin_sessions WHERE member_id IN (?, ?)", (actor["id"], body.memberId))
        db.execute("INSERT INTO handovers (from_member_id, to_member_id) VALUES (?, ?)", (actor["id"], body.memberId))
    response = Response(json.dumps(success()), media_type="application/json")
    response.delete_cookie(cookieName)
    return response


@router.get("/club-archives/current")
def archive(request: Request, db: Database):
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    tables = (
        "club_settings", "departments", "member_profiles", "roster_details", "attendance", "tasks",
        "inventory", "loans", "reimbursements", "handovers", "recruitment_fields", "application_answers", "polls", "specialist_roles",
        "notifications", "notification_context", "document_folders", "inventory_disposals", "reimbursement_reviewers",
        "department_handovers", "recruitment_site", "recruitment_departments", "recruitment_albums",
        "loan_return_submissions", "loan_returns", "plan_version_deletions",
        "activity_plan_versions", "activity_plan_comments",
        "task_presets", "task_preset_libraries", "plan_ai_reviews",
        "activity_check_in_settings", "task_reminder_actions", "wechat_subscriptions", "wechat_message_jobs",
    )
    db.execute("BEGIN")
    with db:
        records = {table: [dict(row) for row in db.execute(f"SELECT * FROM {table} ORDER BY id")] for table in tables}
        records["activities"] = [
            {key: row[key] for key in row.keys() if key != "check_in_hash"}
            for row in db.execute("SELECT * FROM activities ORDER BY id")
        ]
        records["members"] = [dict(row) for row in db.execute(
            "SELECT id, display_name, department_id, role, active, create_time, update_time FROM members"
        )]
        records["applications"] = [dict(row) for row in db.execute(
            """SELECT id, display_name, contact, introduction, status, interview_note, member_id,
               create_time, update_time FROM applications"""
        )]
        documents = list(db.execute("SELECT * FROM documents ORDER BY id"))
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as package:
        records["attachments"] = []
        for row in db.execute("SELECT * FROM attachments ORDER BY id"):
            metadata = dict(row)
            content = metadata.pop("content")
            metadata["archive_path"] = f"attachments/{row['id']}{target_suffix(row['name'])}"
            package.writestr(metadata["archive_path"], content)
            records["attachments"].append(metadata)
        records["documents"] = []
        records['reimbursement_files'] = []
        for row in db.execute('SELECT * FROM reimbursement_files ORDER BY id'):
            metadata = dict(row)
            content = metadata.pop('content')
            metadata['archive_path'] = f"reimbursement-files/{row['id']}{target_suffix(row['name'])}"
            package.writestr(metadata['archive_path'], content)
            records['reimbursement_files'].append(metadata)
        for table in ('loan_files', 'recruitment_photos', 'loan_return_files'):
            records[table] = []
            for row in db.execute(f'SELECT * FROM {table} ORDER BY id'):
                metadata = dict(row)
                content = metadata.pop('content')
                metadata['archive_path'] = f"{table}/{row['id']}{target_suffix(row['name'])}"
                package.writestr(metadata['archive_path'], content)
                records[table].append(metadata)
        for document in documents:
            metadata = dict(document)
            target = storage_path(metadata.pop("storage_key"))
            if not target.is_file():
                return failure(409, "文件库存在缺失内容，无法生成完整归档")
            metadata["archive_path"] = f"documents/{document['id']}{target_suffix(document['name'])}"
            package.write(target, metadata["archive_path"])
            records["documents"].append(metadata)
        package.writestr("club-data.json", json.dumps(records, ensure_ascii=False, indent=2))
    return Response(output.getvalue(), media_type="application/zip", headers={
        "Content-Disposition": 'attachment; filename="stackclub-archive.zip"', "Cache-Control": "private, no-store",
    })


def target_suffix(name):
    return "." + name.rsplit(".", 1)[-1].lower()
