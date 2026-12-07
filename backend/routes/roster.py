import io
import zipfile
from contextlib import contextmanager

from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse
from openpyxl import load_workbook
from pydantic import BaseModel, Field

from ..services.member_credentials import provision_member
from ..services.member_invitations import write_transaction
from .admin import Database, failure, success
from .membership import DepartmentInput, MemberInput, admin, department_allowed, insert_member

router = APIRouter(prefix="/api")
rosterHeader = ("id", "姓名", "学院", "专业", "所处部门", "部门职责")


@contextmanager
def workbook_rows(data, header):
    stream = io.BytesIO(data)
    with zipfile.ZipFile(stream) as archive:
        if len(archive.infolist()) > 200 or sum(item.file_size for item in archive.infolist()) > 20 * 1024 * 1024:
            raise ValueError("工作簿内容过大")
    workbook = load_workbook(stream, read_only=True, data_only=True, keep_links=False)
    try:
        rows = workbook.active.iter_rows(max_col=len(header), values_only=True)
        if next(rows, None) != header:
            raise ValueError("表头必须是 " + "、".join(header))
        result = []
        for number, row in enumerate(rows, 2):
            if number > 1001:
                raise ValueError("单次最多导入 1000 行")
            if any(item is not None for item in row):
                result.append((number, tuple(str(item).strip() if item is not None else "" for item in row)))
        if not result:
            raise ValueError("工作簿中没有数据")
        yield result
    finally:
        workbook.close()


async def upload(request):
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > 2 * 1024 * 1024:
            raise ValueError("工作簿超过 2 MB")
    return data


@router.get("/department-dashboard")
def department_dashboard(request: Request, db: Database):
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    return success([dict(row) for row in db.execute(
        """SELECT d.id, d.name, d.recruitment_requirements, COUNT(m.id) AS active_members,
           SUM(CASE WHEN m.role = 'department_admin' THEN 1 ELSE 0 END) AS managers
           FROM departments d LEFT JOIN members m ON m.department_id = d.id AND m.active = 1
           WHERE d.archived = 0 GROUP BY d.id ORDER BY d.name"""
    )])


@router.get('/attendance-records')
def member_attendance(request: Request, db: Database):
    """部长仅查看本部门成员在有权限活动中的签到，社长查看全部。"""
    actor, error = admin(request, db)
    if error is not None:
        return error
    records = [dict(row) for row in db.execute('''
        SELECT a.id, a.member_id, a.activity_id, a.create_time, m.display_name,
               m.department_id, d.name AS department_name, act.title AS activity_title,
               act.start_at, act.location
        FROM attendance a JOIN members m ON m.id = a.member_id
        JOIN activities act ON act.id = a.activity_id LEFT JOIN departments d ON d.id = m.department_id
        WHERE ? = 'president' OR (m.department_id = (SELECT department_id FROM members WHERE id = ?)
          AND (act.department_id IS NULL OR act.department_id = (SELECT department_id FROM members WHERE id = ?)))
        ORDER BY a.create_time DESC, a.id DESC''', (actor['role'], actor['id'], actor['id']))]
    members = [dict(row) for row in db.execute('''
        SELECT m.id, m.display_name, m.department_id, m.active, d.name AS department_name
        FROM members m LEFT JOIN departments d ON d.id = m.department_id
        WHERE ? = 'president' OR m.department_id = (SELECT department_id FROM members WHERE id = ?)
        ORDER BY m.id''', (actor['role'], actor['id']))]
    counts = {}
    for record in records:
        counts[record['member_id']] = counts.get(record['member_id'], 0) + 1
    return success({'members': [member | {'attendance_count': counts.get(member['id'], 0)} for member in members], 'records': records})


@router.post("/department-imports")
async def import_departments(request: Request, db: Database):
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    try:
        with workbook_rows(await upload(request), ("部门名称",)) as rows:
            names = [DepartmentInput(name=row[0]).name for _, row in rows]
            if any(not name for name in names):
                raise ValueError("部门名称不能为空")
    except (ValueError, KeyError, OSError, zipfile.BadZipFile):
        return failure(422, "请上传有效的 Excel，表头为部门名称，名称为 1 至 80 字")
    if len(set(names)) != len(names):
        return failure(409, "文件内有重复部门")
    with write_transaction(db):
        _, error = admin(request, db, president=True)
        if error is not None:
            return error
        if any(db.execute("SELECT 1 FROM departments WHERE name = ?", (name,)).fetchone() for name in names):
            return failure(409, "存在同名部门，整批未导入")
        db.executemany("INSERT INTO departments (name) VALUES (?)", ((name,) for name in names))
    return success({"count": len(names)})


@router.post("/roster-imports")
async def import_roster(request: Request, response: Response, db: Database, createAccounts: bool = False):
    actor, error = admin(request, db)
    if error is not None:
        return error
    try:
        with workbook_rows(await upload(request), rosterHeader) as rows:
            records = rows
    except (ValueError, KeyError, OSError, zipfile.BadZipFile) as error:
        return failure(422, str(error))
    if createAccounts and len(records) > 100:
        return failure(422, "同时开通账号时每批最多 100 人")
    with write_transaction(db):
        actor, error = admin(request, db)
        if error is not None:
            return error
        departments = {row["name"]: row["id"] for row in db.execute("SELECT id,name FROM departments")}
        seen = set()
        members = []
        errors = []
        for rowNumber, (rosterId, name, college, major, department, duty) in records:
            departmentId = departments.get(department)
            if not department_allowed(db, actor, departmentId, activeOnly=True):
                errors.append({"row": rowNumber, "message": "部门不存在或当前账号无权导入该部门"})
                continue
            if not rosterId or rosterId in seen or db.execute(
                "SELECT 1 FROM roster_details WHERE roster_id = ?", (rosterId,)
            ).fetchone():
                errors.append({"row": rowNumber, "message": f"成员 ID 为空或重复：{rosterId}"})
                continue
            seen.add(rosterId)
            if not name.strip():
                errors.append({"row": rowNumber, "message": "姓名不能为空"})
                continue
            try:
                members.append(MemberInput(rosterId=rosterId, displayName=name, departmentId=departmentId,
                                           college=college, major=major, duty=duty))
            except ValueError:
                errors.append({"row": rowNumber, "message": f"成员 {rosterId} 字段无效或超长"})
        if errors:
            return JSONResponse({"code": 422, "msg": "导入校验失败，整批未导入", "data": {"errors": errors}}, status_code=422)
        ids = [insert_member(db, member) for member in members]
        accounts = [provision_member(db, memberId) for memberId in ids] if createAccounts else []
    response.headers["Cache-Control"] = "no-store"
    return success({"count": len(ids), "accounts": accounts})


class AccountBatch(BaseModel):
    memberIds: list[int] = Field(min_length=1, max_length=100)


@router.post("/member-account-batches")
def create_accounts(body: AccountBatch, request: Request, response: Response, db: Database):
    actor, error = admin(request, db)
    if error is not None:
        return error
    accounts = []
    with write_transaction(db):
        for memberId in dict.fromkeys(body.memberIds):
            row = db.execute("SELECT department_id, role, active FROM members WHERE id = ?", (memberId,)).fetchone()
            if (row is None or row["role"] != "member" or not row["active"]
                or not department_allowed(db, actor, row["department_id"])):
                return failure(403, "所选成员包含不可开通账号的档案")
        for memberId in dict.fromkeys(body.memberIds):
            account = provision_member(db, memberId)
            if account:
                accounts.append(account)
    response.headers["Cache-Control"] = "no-store"
    return success(accounts)


@router.delete("/members/{memberId}")
def archive_member(memberId: int, request: Request, db: Database):
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    with write_transaction(db):
        row = db.execute("SELECT role FROM members WHERE id = ?", (memberId,)).fetchone()
        if not row or row["role"] == "president":
            return failure(409, "未找到可移除的成员，现任社长需先完成交接")
        db.execute(
            """INSERT INTO roster_details (id, archived) VALUES (?, 1)
               ON CONFLICT(id) DO UPDATE SET archived = 1, update_time = CURRENT_TIMESTAMP""", (memberId,)
        )
        db.execute("UPDATE members SET active = 0, update_time = CURRENT_TIMESTAMP WHERE id = ?", (memberId,))
        for table in ("member_sessions", "admin_sessions"):
            db.execute(f"DELETE FROM {table} WHERE member_id = ?", (memberId,))
        db.execute("UPDATE member_invitations SET revoked_at = unixepoch() WHERE member_id = ? AND consumed_at IS NULL", (memberId,))
    return success()
