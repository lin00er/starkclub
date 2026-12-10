import secrets
import time
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from ..services.attachments import AttachmentInput, decode_attachment, save_attachment
from ..services.admin_auth import digest
from ..services.member_invitations import write_transaction
from ..services.notifications import notify, refresh_task_reminders, refresh_activity_reminders
from .admin import Database, failure, success
from .member_auth import member_session
from .membership import admin, department_allowed
from ..services.approval_reviewers import assign_reviewer, validate_reviewer, selected_reviewer_allowed
from ..services.permissions import department_scope_allows

router = APIRouter(prefix="/api")


class ActivityInput(BaseModel):
    reviewerId: int | None = None
    title: str = Field(min_length=1, max_length=160)
    location: str = Field(min_length=1, max_length=200)
    startAt: int
    endAt: int
    checkInStart: int | None = None
    checkInEnd: int | None = None
    expectedAttendees: int = Field(default=1, ge=1, le=100000)
    emergencyPlan: str = Field(default="", max_length=5000)
    emergencyDocument: AttachmentInput | None = None
    budgetCents: int = Field(default=0, ge=0, le=100000000)
    plan: str = Field(default="", max_length=5000)
    departmentId: int | None = None


class ActivityDecision(BaseModel):
    approved: bool


class CheckIn(BaseModel):
    code: str = Field(min_length=1, max_length=120)
    latitude: float | None = Field(default=None, ge=-90, le=90, allow_inf_nan=False)
    longitude: float | None = Field(default=None, ge=-180, le=180, allow_inf_nan=False)
    accuracy: float | None = Field(default=None, ge=0, le=5000, allow_inf_nan=False)


class TaskInput(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    requirements: str = Field(min_length=1, max_length=5000)
    deadline: int
    assigneeId: int | None = None
    departmentId: int | None = None
    activityId: int | None = None


class ActivityDeletion(BaseModel):
    title:str
    confirmed:bool=False
    reason:str=Field(min_length=1,max_length=1000)


@router.post('/activities/{activityId}/deletion')
def delete_activity(activityId:int,body:ActivityDeletion,request:Request,db:Database):
    """真实社长或本部门部长二次确认后软删除，不删除历史任务、文档或签到。"""
    with write_transaction(db):
        actor,error=admin(request,db)
        if error is not None:return error
        row=db.execute('SELECT * FROM activities WHERE id=? AND deleted_at IS NULL',(activityId,)).fetchone()
        own=db.execute('SELECT department_id FROM members WHERE id=?',(actor['id'],)).fetchone()[0]
        if row is None or not (actor['originalRole']=='president' or actor['originalRole']=='department_admin' and own is not None and row['department_id']==own):return failure(403,'仅社长或所属部门部长可删除活动')
        if not body.confirmed or body.title!=row['title'] or not body.reason.strip():return failure(422,'请核对活动名称、填写原因并二次确认')
        db.execute('INSERT INTO activity_deletions(activity_id,operator_id,reason) VALUES(?,?,?)',(activityId,actor['id'],body.reason.strip()))
        db.execute('UPDATE activities SET deleted_at=CURRENT_TIMESTAMP,check_in_hash=NULL,update_time=CURRENT_TIMESTAMP WHERE id=?',(activityId,))
        notify(db,[row['organizer_id']],f"活动「{row['title']}」已删除，历史记录保留")
    return success()


class TaskChange(BaseModel):
    status: str
    text: str = Field(default="", max_length=5000)
    attachment: AttachmentInput | None = None


def actor_for(request, db):
    member = member_session(request, db)
    if member is not None:
        from ..services.permissions import effective_actor
        return effective_actor(db,member), None, False
    from ..services.admin_auth import session_member
    try:
        actor=session_member(db,request.cookies.get('stackclub_admin',''))
        if actor.get('permissions') is not None:return actor,None,True
    except PermissionError:pass
    actor, error = admin(request, db)
    return actor, error, True


@router.get("/activities")
def activities(request: Request, db: Database):
    actor, error, web = actor_for(request, db)
    if error is not None:
        return error
    return success(visible_activities(db, actor, web))


def visible_activities(db, actor, web):
    """活动列表与助手共用授权查询，禁止通过问答扩大活动可见范围。"""
    return [dict(row) for row in db.execute(
        """SELECT id, title, location, start_at, end_at, check_in_start, check_in_end, status,
                  organizer_id, department_id, budget_cents, plan, expected_attendees,
                  (SELECT id FROM documents WHERE activity_id = activities.id AND category = '活动应急方案'
                   AND deleted_at IS NULL AND approval_status = 'approved' LIMIT 1) AS emergency_document_id
           FROM activities WHERE deleted_at IS NULL AND ((? = 1 AND ? = 'president')
               OR (? = 1 AND organizer_id = ?)
               OR (status = 'approved' AND (department_id IS NULL OR department_id =
                   (SELECT department_id FROM members WHERE id = ?)))) ORDER BY start_at""",
        (web, actor["role"], web, actor["id"], actor["id"]),
    ) if department_scope_allows(actor,row['department_id'],public=True)]


def validate_activity(db, actor, body):
    if not body.title.strip() or not body.location.strip() or not (
        0 < body.startAt < body.endAt
    ):
        return failure(422, "请检查活动名称、地点和起止时间")
    if body.checkInStart is not None or body.checkInEnd is not None:
        if not (body.checkInStart is not None and body.checkInEnd is not None
                and 0 < body.checkInStart < body.checkInEnd <= body.endAt):
            return failure(422, "请检查签到时间")
    elif body.departmentId is None or 'expectedAttendees' not in body.model_fields_set:
        return failure(422, '请填写预估人数和举办部门')
    if body.departmentId is not None and not department_allowed(db, actor, body.departmentId, activeOnly=True):
        return failure(403, "无权为该部门创建活动")


def insert_activity(db, actor, body):
    return db.execute(
        """INSERT INTO activities (organizer_id, department_id, title, location, start_at, end_at,
           check_in_start, check_in_end, budget_cents, plan, expected_attendees) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (actor["id"], body.departmentId, body.title.strip(), body.location.strip(),
         body.startAt, body.endAt, body.checkInStart or body.startAt, body.checkInEnd or body.endAt,
         body.budgetCents, body.emergencyPlan or body.plan, body.expectedAttendees),
    ).lastrowid


@router.post("/activities")
def create_activity(body: ActivityInput, request: Request, db: Database):
    return create_activities([body], request, db, single=True)


@router.post("/activity-batches")
def create_activity_batch(
    body: Annotated[list[ActivityInput], Field(min_length=1, max_length=50)],
    request: Request,
    db: Database,
):
    return create_activities(body, request, db)


def create_activities(entries, request, db, single=False):
    # 先校验整批文件，再将活动和应急文档一同提交；失败时清理磁盘文件。
    from .documents import storage_path

    savedPaths = []
    committed = False
    try:
        with write_transaction(db):
            actor, error = admin(request, db)
            if error is not None:
                return error
            attachments = []
            for entry in entries:
                error = validate_activity(db, actor, entry)
                if error is not None:
                    return error
                try:
                    attachment = decode_attachment(entry.emergencyDocument)
                    if attachment and Path(attachment[0]).suffix.lower() not in ('.pdf', '.docx', '.txt'):
                        raise ValueError('应急方案仅支持 PDF、DOCX 和 TXT')
                    attachments.append(attachment)
                except ValueError as error:
                    return failure(422, str(error))
            ids = []
            for entry, attachment in zip(entries, attachments):
                activityId = insert_activity(db, actor, entry)
                assign_reviewer(db,'activities',activityId,entry.reviewerId,entry.departmentId,actor['id'])
                ids.append(activityId)
                if attachment:
                    name, contentType, content = attachment
                    key = secrets.token_hex(24)
                    target = storage_path(key)
                    target.parent.mkdir(parents=True, exist_ok=True)
                    savedPaths.append(target)
                    target.write_bytes(content)
                    db.execute(
                        """INSERT INTO documents(owner_id, activity_id, name, category, access,
                           storage_key, content_type, size, approval_status) VALUES (?, ?, ?, '活动应急方案', 'admins', ?, ?, ?, 'pending')""",
                        (actor['id'], activityId, name, key, contentType, len(content)),
                    )
        committed = True
    finally:
        if not committed:
            for target in savedPaths:
                target.unlink(missing_ok=True)
    return success({"id": ids[0]} if single else {"ids": ids})


@router.put("/activities/{activityId}/decision")
def decide_activity(activityId: int, body: ActivityDecision, request: Request, db: Database):
    actor, error = admin(request, db, president=True)
    if error is not None:
        return error
    code = secrets.token_urlsafe(24) if body.approved else None
    with write_transaction(db):
        activity = db.execute("SELECT * FROM activities WHERE id = ?", (activityId,)).fetchone()
        if not activity or activity["deleted_at"] or activity["status"] != "pending":
            return failure(409, "活动不在待审批状态")
        if not selected_reviewer_allowed(actor,activity):return failure(403,'仅所选审核人或社长可处理')
        status = "approved" if body.approved else "rejected"
        db.execute(
            """UPDATE activities SET status = ?, check_in_hash = ?, update_time = CURRENT_TIMESTAMP
               WHERE id = ?""",
            (status, digest(code) if code else None, activityId),
        )
        notify(db, [activity["organizer_id"]], f"活动「{activity['title']}」" + ("已批准" if code else "已退回"), "activities", activityId)
        if code:
            rows = db.execute(
                "SELECT id FROM members WHERE active = 1 AND (? IS NULL OR department_id = ?)",
                (activity["department_id"], activity["department_id"]),
            )
            notify(db, [row["id"] for row in rows if row["id"] != activity["organizer_id"]],
                   f"活动「{activity['title']}」已发布", "activities", activityId)
    return success({"checkInCode": code})


@router.post("/activities/{activityId}/check-in-codes")
def rotate_check_in(activityId: int, request: Request, db: Database):
    actor, error = admin(request, db)
    if error is not None:
        return error
    with write_transaction(db):
        from .check_ins import can_manage_check_in
        item = db.execute("SELECT * FROM activities WHERE id = ?", (activityId,)).fetchone()
        if not item or not can_manage_check_in(db,actor,item):
            return failure(403, "无权管理该活动的签到码")
        if item['deleted_at']:return failure(409,'活动已删除，不能生成签到码')
        if item["status"] != "approved" or item["check_in_end"] <= int(time.time()):
            return failure(409, "活动当前不能生成签到码")
        code = secrets.token_urlsafe(24)
        db.execute(
            "UPDATE activities SET check_in_hash = ?, update_time = CURRENT_TIMESTAMP WHERE id = ?",
            (digest(code), activityId),
        )
    return success({"checkInCode": code})


@router.post("/activities/check-ins")
def check_in(body: CheckIn, request: Request, db: Database):
    member = member_session(request, db)
    if member is None:
        return failure(401, "请先登录")
    with write_transaction(db):
        now = int(time.time())
        activity = db.execute(
            """SELECT id FROM activities WHERE check_in_hash = ? AND status = 'approved' AND deleted_at IS NULL
               AND check_in_start <= ? AND check_in_end > ?
               AND (department_id IS NULL OR department_id = ?)""",
            (digest(body.code.strip()), now, now, member["department_id"]),
        ).fetchone()
        if activity is None:
            return failure(409, "签到码无效或当前无法签到")
        from .check_ins import distance_meters
        settings=db.execute('SELECT * FROM activity_check_in_settings WHERE id=?',(activity['id'],)).fetchone()
        if settings is None:return failure(409,'负责人尚未设置签到地点，请联系负责人')
        if body.latitude is None or body.longitude is None or body.accuracy is None:
            return failure(422,'签到须授权获取当前位置，请重新定位后提交')
        if body.accuracy>settings['radius_meters']:
            return failure(422,'定位精度不足，请在信号较好的位置重新定位')
        if distance_meters(body.latitude,body.longitude,settings['latitude'],settings['longitude'])>settings['radius_meters']:
            return failure(403,'当前位置不在活动签到范围内')
        db.execute(
            "INSERT OR IGNORE INTO attendance (activity_id, member_id) VALUES (?, ?)",
            (activity["id"], member["id"]),
        )
    return success({"activityId": activity["id"]})


@router.get("/activities/{activityId}/attendance")
def attendance(activityId: int, request: Request, db: Database):
    actor, error = admin(request, db)
    if error is not None:
        return error
    activity = db.execute("SELECT organizer_id, department_id FROM activities WHERE id = ?", (activityId,)).fetchone()
    if not activity or not department_scope_allows(actor,activity['department_id'],public=True) or (actor["role"] != "president" and actor["id"] != activity["organizer_id"]
                        and not department_allowed(db, actor, activity["department_id"])):
        return failure(403, "无权查看签到记录")
    return success([dict(row) for row in db.execute(
        """SELECT a.id, a.member_id, m.display_name, m.department_id, a.create_time FROM attendance a
           JOIN members m ON m.id = a.member_id WHERE a.activity_id = ? ORDER BY a.id""", (activityId,)
    ) if department_scope_allows(actor,row['department_id'])])


@router.get("/tasks")
def list_tasks(request: Request, db: Database):
    actor, error, web = actor_for(request, db)
    if error is not None:
        return error
    now = int(time.time())
    return success([dict(row) for row in db.execute(
        """SELECT t.*, m.display_name AS assignee_name, a.id AS attachment_id, d.name AS department_name,
            (t.deadline < ? AND t.status != 'done') AS overdue,
            (t.deadline BETWEEN ? AND ? AND t.status != 'done') AS due_soon
           FROM tasks t JOIN members m ON m.id = t.assignee_id
           LEFT JOIN attachments a ON a.task_id = t.id
           LEFT JOIN departments d ON d.id = t.department_id
           WHERE t.assignee_id = ? OR (? = 1 AND
                 (? = 'president' OR t.creator_id = ? OR t.department_id =
                 (SELECT department_id FROM members WHERE id = ?)))
           ORDER BY t.deadline, t.id""",
        (now, now, now + 86400, actor["id"], web, actor["role"], actor["id"], actor["id"]),
    ) if department_scope_allows(actor,row['department_id'])])


@router.post("/tasks")
def create_task(body: TaskInput, request: Request, db: Database):
    actor, error = admin(request, db)
    if error is not None:
        return error
    if (body.assigneeId is None) == (body.departmentId is None) or body.deadline <= int(time.time()):
        return failure(422, "请选择一个派发对象并填写未来的截止时间")
    if not body.title.strip() or not body.requirements.strip():
        return failure(422, "请填写主题和交付要求")
    with write_transaction(db):
        if body.assigneeId is not None:
            assignees = list(db.execute("SELECT id, department_id FROM members WHERE id = ? AND active = 1", (body.assigneeId,)))
        else:
            assignees = list(db.execute(
                "SELECT id, department_id FROM members WHERE department_id = ? AND active = 1 AND role = 'member'",
                (body.departmentId,),
            ))
        if not assignees:
            return failure(422, "派发对象没有可用成员")
        if any(row['department_id'] is not None and not db.execute(
            'SELECT 1 FROM departments WHERE id = ? AND archived = 0', (row['department_id'],)
        ).fetchone() for row in assignees):
            return failure(409, '已归档部门不再接收新任务，请先调整成员所属部门')
        if actor["role"] != "president" and not all(
            department_allowed(db, actor, row["department_id"]) for row in assignees
        ):
            return failure(403, "无权向该成员或部门派发")
        if body.activityId is not None:
            activity = db.execute(
                "SELECT department_id FROM activities WHERE id = ? AND status = 'approved' AND deleted_at IS NULL", (body.activityId,)
            ).fetchone()
            if activity is None or any(
                activity["department_id"] is not None and row["department_id"] != activity["department_id"]
                for row in assignees
            ):
                return failure(422, "无法关联该活动")
        ids = []
        for row in assignees:
            ids.append(db.execute(
                """INSERT INTO tasks (creator_id, assignee_id, department_id, activity_id, title, requirements, deadline)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (actor["id"], row["id"], row["department_id"], body.activityId,
                 body.title.strip(), body.requirements.strip(), body.deadline),
            ).lastrowid)
        for memberId, taskId in zip((row["id"] for row in assignees), ids):
            notify(db, [memberId], f"收到新任务「{body.title}」", "tasks", taskId)
    return success({"ids": ids})


@router.post('/tasks/{taskId}/reminders')
def remind_task(taskId: int, request: Request, db: Database):
    """社长、任务创建者或所属部门部长催办未完成任务，10分钟内不重复发送。"""
    with write_transaction(db):
        actor,error=admin(request,db)
        if error is not None:return error
        task=db.execute('SELECT * FROM tasks WHERE id=?',(taskId,)).fetchone()
        from ..services.permissions import explicit_scope
        if task is not None and explicit_scope(actor,'tasks.review',task['department_id']) is False:
            return failure(403,'无权提醒此部门任务')
        if task is None or not (actor['role']=='president' or task['creator_id']==actor['id'] or department_allowed(db,actor,task['department_id'])):
            return failure(403,'无权提醒此任务')
        if task['status']=='done':return failure(409,'任务已完成，无需催办')
        if db.execute("SELECT 1 FROM task_reminder_actions WHERE task_id=? AND create_time>datetime('now','-10 minutes')",(taskId,)).fetchone():
            return failure(429,'该任务10分钟内已提醒，请稍后再发')
        actionId=db.execute('INSERT INTO task_reminder_actions(task_id,operator_id) VALUES(?,?)',(taskId,actor['id'])).lastrowid
        notify(db,[task['assignee_id']],f"请及时处理任务「{task['title']}」",'tasks',taskId,f'task:manual:{actionId}')
    return success({'message':'已生成任务提醒；成员绑定微信并授权订阅后会尝试发送微信消息'})


@router.put("/tasks/{taskId}/status")
def change_task(taskId: int, body: TaskChange, request: Request, db: Database):
    actor, error, web = actor_for(request, db)
    if error is not None:
        return error
    with write_transaction(db):
        task = db.execute("SELECT * FROM tasks WHERE id = ?", (taskId,)).fetchone()
        if not task:
            return failure(404, "任务不存在")
        if not department_scope_allows(actor,task['department_id']):return failure(403,'无权处理其他部门任务')
        status = task["status"]
        assignee = task["assignee_id"] == actor["id"]
        reviewer = web and (task["creator_id"] == actor["id"] or actor["role"] == "president" or
            (actor.get('permissions') is not None and 'tasks.review' in actor['permissions'] and department_allowed(db,actor,task['department_id'])))
        from ..services.permissions import explicit_scope
        if explicit_scope(actor,'tasks.review',task['department_id']) is False:reviewer=False
        if not assignee and not reviewer:
            return failure(403, "无权更新该任务")
        submission, review = task["submission"], task["review_note"]
        if assignee and status == "pending" and body.status == "doing":
            pass
        elif assignee and status in ("doing", "rejected") and body.status == "review":
            if not body.text.strip() and body.attachment is None:
                return failure(422, "请填写交付说明或添加附件")
            try:
                attachment = decode_attachment(body.attachment)
            except ValueError as error:
                return failure(422, str(error))
            save_attachment(db, "task_id", taskId, attachment)
            submission = body.text
            notify(db, [task["creator_id"]], f"任务「{task['title']}」等待验收", "tasks", taskId)
        elif reviewer and status == "review" and body.status in ("done", "rejected"):
            review = body.text
            notify(db, [task["assignee_id"]], f"任务「{task['title']}」" + ("已验收" if body.status == "done" else "需补交"), "tasks", taskId)
        else:
            return failure(409, "当前状态不支持该操作")
        db.execute(
            """UPDATE tasks SET status = ?, submission = ?, review_note = ?, update_time = CURRENT_TIMESTAMP
               WHERE id = ?""", (body.status, submission, review, taskId),
        )
    return success()


@router.get("/notifications")
def notifications(request: Request, db: Database, unreadOnly: bool = False):
    actor, error, web = actor_for(request, db)
    if error is not None:
        return error
    refresh_task_reminders(db, actor, web)
    refresh_activity_reminders(db)
    def visible_notice(row):
        if actor.get('originalRole',actor['role'])!='department_admin':return True
        table={'tasks':'tasks','activities':'activities','loans':'loans','reimbursements':'reimbursements'}.get(row['target_type'])
        if not table or not row['target_id']:return True
        item=db.execute('SELECT department_id FROM '+table+' WHERE id=?',(row['target_id'],)).fetchone()
        return bool(item and department_scope_allows(actor,item['department_id'],public=table=='activities'))
    return success([dict(row) for row in db.execute(
        """SELECT n.id, n.message, n.read_at, n.create_time, c.target_type, c.target_id
           FROM notifications n LEFT JOIN notification_context c ON c.id = n.id
           WHERE n.member_id = ? AND (? = 0 OR n.read_at IS NULL) ORDER BY n.id DESC""",
        (actor["id"], int(unreadOnly)),
    ) if visible_notice(row)])


class NotificationReadBatch(BaseModel):
    throughId: int = Field(ge=1)


@router.post('/notifications/read-batches')
def read_notifications(body: NotificationReadBatch, request: Request, db: Database):
    """将当前身份在点击时已加载的通知标为已读；不影响他人及随后到达的新通知。"""
    actor, error, _ = actor_for(request, db)
    if error is not None:
        return error
    with write_transaction(db):
        cursor = db.execute("""UPDATE notifications SET read_at=CURRENT_TIMESTAMP, update_time=CURRENT_TIMESTAMP
            WHERE member_id=? AND read_at IS NULL AND id<=?""", (actor['id'], body.throughId))
    return success({'count': cursor.rowcount})


@router.put("/notifications/{notificationId}")
def read_notification(notificationId: int, request: Request, db: Database):
    actor, error, _ = actor_for(request, db)
    if error is not None:
        return error
    with db:
        cursor = db.execute(
            """UPDATE notifications SET read_at = COALESCE(read_at, CURRENT_TIMESTAMP),
               update_time = CURRENT_TIMESTAMP WHERE id = ? AND member_id = ?""",
            (notificationId, actor["id"]),
        )
    return success() if cursor.rowcount else failure(404, "通知不存在")
