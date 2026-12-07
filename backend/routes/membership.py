import json
import secrets

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from ..services.attachments import AttachmentInput, decode_resume_attachment, save_attachment
from ..services.admin_auth import digest, session_member
from ..services.member_invitations import write_transaction
from ..services.notifications import notify
from ..services.application_queries import department_choices, with_department_choices
from .admin import Database, cookieName, failure, success

router = APIRouter(prefix="/api")


class DepartmentInput(BaseModel):
    name: str = Field(min_length=1, max_length=80)


class RecruitmentRequirements(BaseModel):
    requirements: str = Field(default='', max_length=3000)


class MemberInput(BaseModel):
    displayName: str = Field(min_length=1, max_length=80)
    departmentId: int
    skills: str = Field(default="", max_length=500)
    contact: str = Field(default="", max_length=120)
    studentNumber: str = Field(default="", max_length=80)
    active: bool = True
    rosterId: str = Field(default="", max_length=80)
    college: str = Field(default="", max_length=120)
    major: str = Field(default="", max_length=120)
    duty: str = Field(default="", max_length=120)


class ApplicationInput(BaseModel):
    displayName: str = Field(min_length=1, max_length=80)
    contact: str = Field(min_length=1, max_length=120)
    introduction: str = Field(default="", max_length=3000)
    answers: dict[str, str] = Field(default_factory=dict, max_length=20)
    attachment: AttachmentInput | None = None
    departmentId: int | None = None
    departmentIds:list[int]=Field(default_factory=list,max_length=20)
    college:str=Field(default='',max_length=120)
    major:str=Field(default='',max_length=120)


class PublicApplicationInput(ApplicationInput):
    college:str=Field(min_length=1,max_length=120)
    major:str=Field(min_length=1,max_length=120)
    introduction:str=Field(min_length=1,max_length=3000)
    departmentIds:list[int]=Field(min_length=1,max_length=20)
    attachment:AttachmentInput
    confirmed:bool=False


class ApplicationReview(BaseModel):
    status: str
    interviewNote: str = Field(default="", max_length=3000)


class ApplicationLookup(BaseModel):
    code: str = Field(min_length=1, max_length=120)


def admin(request, db, president=False):
    try:
        actor = session_member(db, request.cookies.get(cookieName, ""))
    except PermissionError as error:
        return None, failure(401, str(error))
    if actor["role"] not in ("president", "department_admin"):
        return None, failure(403, "此操作需要社长或部长权限")
    if president and actor["role"] != "president":
        return None, failure(403, "此操作需要社长权限")
    return actor, None


def department_allowed(db, actor, departmentId, activeOnly=False):
    if not db.execute("SELECT 1 FROM departments WHERE id = ? AND (? = 0 OR archived = 0)", (departmentId, activeOnly)).fetchone():
        return False
    return actor["role"] == "president" or db.execute(
        "SELECT 1 FROM members WHERE id = ? AND department_id = ?", (actor["id"], departmentId)
    ).fetchone() is not None


@router.get("/departments")
def list_departments(request: Request, db: Database):
    actor, error = admin(request, db)
    if error is not None:
        return error
    rows = db.execute(
        """SELECT id, name FROM departments WHERE archived = 0 AND (? = 'president' OR
           id = (SELECT department_id FROM members WHERE id = ?)) ORDER BY id""",
        (actor["role"], actor["id"]),
    )
    return success([dict(row) for row in rows])


@router.post("/departments")
def create_department(body: DepartmentInput, request: Request, db: Database):
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    name = body.name.strip()
    if not name:
        return failure(422, "请填写部门名称")
    with db:
        cursor = db.execute("INSERT OR IGNORE INTO departments (name) VALUES (?)", (name,))
        if not cursor.rowcount:
            return failure(409, "部门名称已存在")
        return success({"id": cursor.lastrowid})


@router.put("/departments/{departmentId}")
def rename_department(departmentId: int, body: DepartmentInput, request: Request, db: Database):
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    name = body.name.strip()
    if not name:
        return failure(422, "请填写部门名称")
    with write_transaction(db):
        if db.execute("SELECT 1 FROM departments WHERE name = ? AND id != ?", (name, departmentId)).fetchone():
            return failure(409, "部门名称已存在")
        cursor = db.execute(
            "UPDATE departments SET name = ?, update_time = CURRENT_TIMESTAMP WHERE id = ?",
            (name, departmentId),
        )
    return success() if cursor.rowcount else failure(404, "部门不存在")


@router.put('/departments/{departmentId}/recruitment-requirements')
def save_recruitment_requirements(departmentId: int, body: RecruitmentRequirements, request: Request, db: Database):
    """按部门管理权限保存独立招新要求；不覆盖介绍或成员资料。"""
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    with write_transaction(db):
        cursor = db.execute('UPDATE departments SET recruitment_requirements=?,update_time=CURRENT_TIMESTAMP WHERE id=? AND archived=0',
                            (body.requirements.strip(), departmentId))
    return success() if cursor.rowcount else failure(404, '部门不存在或已归档')


@router.delete("/departments/{departmentId}")
def archive_department(departmentId: int, request: Request, db: Database):
    """社长移除部门：归档后停止接收新业务，成员及历史关联保持可查。"""
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    with write_transaction(db):
        cursor = db.execute(
            "UPDATE departments SET archived = 1, update_time = CURRENT_TIMESTAMP WHERE id = ? AND archived = 0",
            (departmentId,),
        )
    return success() if cursor.rowcount else failure(404, "部门不存在或已归档")


@router.get("/members")
def list_members(request: Request, db: Database):
    actor, error = admin(request, db)
    if error is not None:
        return error
    rows = db.execute(
        """SELECT m.id, m.display_name, m.department_id, m.role, m.active,
                  m.wechat_open_id IS NOT NULL AS wechat_bound,
                  d.name AS department, p.skills, p.contact, p.student_number, s.specialty,
                  EXISTS (SELECT 1 FROM member_credentials c WHERE c.id = m.id) AS has_password_account, r.roster_id, r.college, r.major, r.duty
           FROM members m LEFT JOIN departments d ON d.id = m.department_id
           LEFT JOIN member_profiles p ON p.id = m.id LEFT JOIN specialist_roles s ON s.id = m.id
           LEFT JOIN roster_details r ON r.id = m.id
           WHERE COALESCE(r.archived, 0) = 0 AND (? = 'president' OR m.department_id =
                (SELECT department_id FROM members WHERE id = ?)) ORDER BY m.id""",
        (actor["role"], actor["id"]),
    )
    return success([dict(row) for row in rows])


def save_roster_details(db, memberId, body):
    db.execute(
        """INSERT INTO roster_details (id, roster_id, college, major, duty) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET roster_id = excluded.roster_id, college = excluded.college,
           major = excluded.major, duty = excluded.duty, update_time = CURRENT_TIMESTAMP""",
        (memberId, body.rosterId.strip() or None, body.college.strip(), body.major.strip(), body.duty.strip()),
    )


def insert_member(db, body):
    memberId = db.execute(
        "INSERT INTO members (display_name, department_id, role, active) VALUES (?, ?, 'member', ?)",
        (body.displayName.strip(), body.departmentId, body.active),
    ).lastrowid
    db.execute(
        "INSERT INTO member_profiles (id, skills, contact, student_number) VALUES (?, ?, ?, ?)",
        (memberId, body.skills, body.contact, body.studentNumber),
    )
    save_roster_details(db, memberId, body)
    return memberId


@router.post("/members")
def create_member(body: MemberInput, request: Request, db: Database):
    actor, error = admin(request, db)
    if error is not None:
        return error
    if not body.displayName.strip():
        return failure(422, "请填写姓名")
    with write_transaction(db):
        if not department_allowed(db, actor, body.departmentId, activeOnly=True):
            return failure(403, "无权管理该部门")
        if body.rosterId.strip() and db.execute(
            "SELECT 1 FROM roster_details WHERE roster_id = ?", (body.rosterId.strip(),)
        ).fetchone():
            return failure(409, "成员 ID 已存在")
        return success({"id": insert_member(db, body)})


@router.put("/members/{memberId}")
def update_member(memberId: int, body: MemberInput, request: Request, db: Database):
    actor, error = admin(request, db)
    if error is not None:
        return error
    if not body.displayName.strip():
        return failure(422, "请填写姓名")
    with write_transaction(db):
        member = db.execute("SELECT m.department_id, m.role FROM members m                                LEFT JOIN roster_details r ON r.id = m.id WHERE m.id = ? AND COALESCE(r.archived,0) = 0", (memberId,)).fetchone()
        if not member or member["role"] != "member":
            return failure(403, "无权修改该成员")
        if not department_allowed(db, actor, body.departmentId, activeOnly=True) or (
            actor["role"] != "president" and not department_allowed(db, actor, member["department_id"])
        ):
            return failure(403, "无权管理该部门")
        db.execute(
            """UPDATE members SET display_name = ?, department_id = ?, active = ?,
               update_time = CURRENT_TIMESTAMP WHERE id = ?""",
            (body.displayName.strip(), body.departmentId, body.active, memberId),
        )
        db.execute(
            """INSERT INTO member_profiles (id, skills, contact, student_number) VALUES (?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET skills = excluded.skills, contact = excluded.contact,
               student_number = excluded.student_number, update_time = CURRENT_TIMESTAMP""",
            (memberId, body.skills, body.contact, body.studentNumber),
        )
        if body.model_fields_set & {"rosterId", "college", "major", "duty"}:
            prior = db.execute("SELECT roster_id, college, major, duty FROM roster_details WHERE id = ?", (memberId,)).fetchone()
            if prior:
                names = {"rosterId": "roster_id", "college": "college", "major": "major", "duty": "duty"}
                body = body.model_copy(update={key: prior[column] or "" for key, column in names.items()
                                               if key not in body.model_fields_set})
            duplicate = db.execute("SELECT 1 FROM roster_details WHERE roster_id = ? AND id != ?",
                                   (body.rosterId.strip(), memberId)).fetchone()
            if duplicate:
                db.rollback()
                return failure(409, "成员 ID 已存在")
            save_roster_details(db, memberId, body)
        if not body.active:
            for table in ("member_sessions", "admin_sessions"):
                db.execute(f"DELETE FROM {table} WHERE member_id = ?", (memberId,))
            db.execute("UPDATE member_invitations SET revoked_at = unixepoch() WHERE member_id = ? AND consumed_at IS NULL", (memberId,))
    return success()


def read_recruitment_fields(db):
    row = db.execute("SELECT fields_json FROM recruitment_fields WHERE id = 1").fetchone()
    return json.loads(row["fields_json"]) if row else []


@router.post("/applications")
def apply(body: ApplicationInput, db: Database):
    if not body.displayName.strip() or not body.contact.strip():
        return failure(422, "请填写姓名与联系方式")
    try:
        attachment = decode_resume_attachment(body.attachment)
    except ValueError as error:
        return failure(422, str(error))
    code = secrets.token_urlsafe(24)
    with write_transaction(db):
        fields = {field["label"]: field["required"] for field in read_recruitment_fields(db)}
        departmentIds=body.departmentIds or ([body.departmentId] if body.departmentId is not None else [])
        if len(set(departmentIds))!=len(departmentIds):return failure(422,'意向部门不能重复')
        for departmentId in departmentIds:
            if not db.execute("""SELECT 1 FROM departments d LEFT JOIN recruitment_departments p ON p.id=d.id
                WHERE d.id=? AND d.archived=0 AND (p.published IS NULL OR p.published=1)""",(departmentId,)).fetchone():return failure(422,'部分意向部门已停止公开招新，请刷新后重选')
        if any(label not in fields or len(value) > 2000 for label, value in body.answers.items()):
            return failure(422, "招新表单已更新或回答过长，请刷新后重试")
        if any(required and not body.answers.get(label, "").strip() for label, required in fields.items()):
            return failure(422, "请填写全部必填项")
        applicationId = db.execute(
            """INSERT INTO applications (lookup_hash, display_name, contact, introduction,department_id)
               VALUES (?, ?, ?, ?, ?)""",
            (digest(code), body.displayName.strip(), body.contact.strip(), body.introduction,departmentIds[0] if departmentIds else None),
        ).lastrowid
        db.execute("INSERT INTO application_answers(id, answers_json) VALUES (?, ?)",
                   (applicationId, json.dumps(body.answers, ensure_ascii=False)))
        db.execute('INSERT INTO application_profiles(id,college,major) VALUES(?,?,?)',(applicationId,body.college.strip(),body.major.strip()))
        db.executemany('INSERT INTO application_departments(application_id,department_id) VALUES(?,?)',[(applicationId,departmentId) for departmentId in departmentIds])
        save_attachment(db, "application_id", applicationId, attachment)
    return success({"lookupCode": code})


@router.post('/recruitment-applications')
def public_apply(body:PublicApplicationInput,db:Database):
    """公开页/小程序完整报名：必填资料、多个意向部门及二次确认，整条事务保存。"""
    if not body.confirmed:return failure(422,'请核对报名资料并二次确认')
    if not all(value.strip() for value in (body.college,body.major,body.introduction)):return failure(422,'请填写学院、专业和自我介绍')
    return apply(body,db)


@router.post("/application-status")
def application_status(body: ApplicationLookup, db: Database):
    row = db.execute("SELECT status FROM applications WHERE lookup_hash = ?", (digest(body.code.strip()),)).fetchone()
    return success(dict(row)) if row else failure(404, "未找到报名记录")


@router.get("/applications")
def list_applications(request: Request, db: Database):
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    rows = db.execute(
        """SELECT r.id, r.display_name, r.contact, r.introduction, r.status, r.interview_note,r.department_id,
           (SELECT name FROM departments WHERE id=r.department_id) AS department_name,
           r.member_id, r.create_time, r.screened_department_ids, a.answers_json, f.id AS attachment_id,p.college,p.major
           FROM applications r LEFT JOIN application_answers a ON a.id = r.id
           LEFT JOIN attachments f ON f.application_id = r.id LEFT JOIN application_profiles p ON p.id=r.id ORDER BY r.id DESC"""
    ).fetchall()
    choices = department_choices(db, [row['id'] for row in rows])
    from ..services.resume_screening import qualified_departments
    reviewedIds={item[0] for item in db.execute("SELECT DISTINCT application_id FROM resume_screenings WHERE human_status='qualified'")}
    return success([
        with_department_choices(row, choices) | {'answers_json': row['answers_json'] or '{}',
                                               'qualified_department_ids':qualified_departments(db,row['id']) if row['id'] in reviewedIds else []}
        for row in rows
    ])


@router.put("/applications/{applicationId}")
def review_application(applicationId: int, body: ApplicationReview, request: Request, db: Database):
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    transitions = {"applied": {"interviewed", "accepted", "rejected"}, "interviewed": {"accepted", "rejected"}}
    with write_transaction(db):
        row = db.execute("SELECT status FROM applications WHERE id = ?", (applicationId,)).fetchone()
        if not row:
            return failure(404, "报名记录不存在")
        if body.status != row["status"] and body.status not in transitions.get(row["status"], set()):
            return failure(409, "当前报名状态不支持该操作")
        from ..services.resume_screening import qualified_departments
        qualified=qualified_departments(db,applicationId)
        if body.status!=row['status'] and not qualified:
            return failure(409,'请先在简历审阅中完成人工审查并确认至少一个部门合格')
        if body.status == "accepted" and row["status"] != "accepted":
            candidate = db.execute("SELECT display_name FROM applications WHERE id = ?", (applicationId,)).fetchone()
            presidents = [item[0] for item in db.execute("SELECT id FROM members WHERE role = 'president' AND active = 1")]
            notify(db, presidents, f"入册待办：{candidate['display_name']}已录取，请录入部门花名册。", "applications", applicationId)
        db.execute(
            "UPDATE applications SET status = ?, interview_note = ?, update_time = CURRENT_TIMESTAMP WHERE id = ?",
            (body.status, body.interviewNote, applicationId),
        )
        if body.status=='accepted' and row['status']!='accepted':
            db.execute('UPDATE applications SET screened_department_ids=? WHERE id=?',(json.dumps(qualified),applicationId))
    return success()


@router.post("/applications/{applicationId}/members")
def enroll_application(applicationId: int, body: MemberInput, request: Request, db: Database):
    actor, error = admin(request, db, president=True)
    if error is not None:
        return error
    with write_transaction(db):
        row = db.execute("SELECT * FROM applications WHERE id = ?", (applicationId,)).fetchone()
        if not row or row["status"] != "accepted":
            return failure(409, "只有已录取的报名可以转为成员")
        if row["member_id"] is not None:
            return success({"id": row["member_id"]})
        if row['screened_department_ids'] and body.departmentId not in json.loads(row['screened_department_ids']):
            return failure(409,'入册部门须是录用时人工确认合格的部门')
        if not department_allowed(db, actor, body.departmentId, activeOnly=True):
            return failure(403, "请选择有效部门")
        if body.rosterId.strip() and db.execute(
            "SELECT 1 FROM roster_details WHERE roster_id = ?", (body.rosterId.strip(),)
        ).fetchone():
            return failure(409, "成员 ID 已存在")
        memberId = insert_member(db, body.model_copy(update={
            "displayName": row["display_name"], "contact": row["contact"], "active": True,
            **{key:db.execute('SELECT '+key+' FROM application_profiles WHERE id=?',(applicationId,)).fetchone()[0] for key in ('college','major') if db.execute('SELECT 1 FROM application_profiles WHERE id=?',(applicationId,)).fetchone()},
        }))
        db.execute(
            "UPDATE applications SET member_id = ?, update_time = CURRENT_TIMESTAMP WHERE id = ?",
            (memberId, applicationId),
        )
    return success({"id": memberId})
