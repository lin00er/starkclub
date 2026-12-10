import json
import time
import zipfile
from datetime import datetime, date, timezone, timedelta

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from ..services.attachments import AttachmentInput, decode_attachment, save_attachment, decode_loan_attachment
from ..services.admin_auth import digest, session_member
from ..services.member_invitations import write_transaction
from ..services.notifications import notify
from .admin import Database, cookieName, failure, success
from .membership import admin, department_allowed
from .work import actor_for
from .roster import workbook_rows, upload
from ..services.reimbursement_access import can_review, expense_allowed
from ..services.approval_reviewers import assign_reviewer, validate_reviewer, selected_reviewer_allowed
from ..services.permissions import department_scope_allows

router = APIRouter(prefix="/api")


class Settings(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    description: str = Field(default="", max_length=5000)
    achievements: list[str] = Field(default_factory=list, max_length=30)


class InventoryInput(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    quantity: int = Field(ge=0, le=100000)
    location: str = Field(default="", max_length=200)
    stockedAt: str = Field(default="", max_length=40)


class LoanInput(BaseModel):
    reviewerId: int | None = None
    resourceId: int
    quantity: int = Field(gt=0, le=100000)
    purpose: str = Field(min_length=1, max_length=1000)
    departmentId: int | None = None
    returnDeadline: int | None = None
    attachments: list[AttachmentInput] = Field(default_factory=list, max_length=5)


class ExpenseInput(BaseModel):
    reviewerId: int | None = None
    attachment: AttachmentInput | None = None
    attachments: list[AttachmentInput] = Field(default_factory=list, max_length=5)
    amountCents: int = Field(gt=0, le=100000000)
    purpose: str = Field(min_length=1, max_length=1000)
    activityId: int | None = None
    departmentId: int | None = None
    expenseStartDate: date | None = None
    expenseEndDate: date | None = None


class Decision(BaseModel):
    status: str
    reason: str = Field(default='', max_length=2000)


class PollInput(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    kind: str
    choices: list[str] = Field(min_length=2, max_length=20)
    endsAt: int


class Vote(BaseModel):
    choice: int


@router.put("/clubs/current")
def update_settings(body: Settings, request: Request, db: Database):
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    if not body.name.strip() or any(not item.strip() or len(item) > 300 for item in body.achievements):
        return failure(422, "请检查社团名称与成果")
    with db:
        db.execute(
            """INSERT INTO club_settings (id, name, description, achievements) VALUES (1, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description,
               achievements = excluded.achievements, update_time = CURRENT_TIMESTAMP""",
            (body.name.strip(), body.description, json.dumps(body.achievements, ensure_ascii=False)),
        )
    return success()


def ledger_actor(request, db, specialty, memberAllowed=False):
    if memberAllowed:
        from .member_auth import member_session

        member = member_session(request, db)
        if member is not None:
            from ..services.permissions import effective_actor
            return effective_actor(db,member), None, False
    try:
        actor = session_member(db, request.cookies.get(cookieName, ""))
    except PermissionError as error:
        return None, failure(401, str(error)), False
    if actor["role"] == "member" and actor["specialty"] != specialty:
        return None, failure(403, "无权访问该台账"), False
    return actor, None, True


def any_member_actor(request, db):
    """申请业务接受所有有效成员会话和后台会话，审核另行校验。"""
    from .member_auth import member_session
    member = member_session(request, db)
    if member is not None:
        from ..services.permissions import effective_actor
        return effective_actor(db,member), None, False
    try:
        return session_member(db, request.cookies.get(cookieName, '')), None, True
    except PermissionError as error:
        return None, failure(401, str(error)), False


@router.get("/inventory")
def list_inventory(request: Request, db: Database):
    _, error, _ = ledger_actor(request, db, "assets", memberAllowed=True)
    if error is not None:
        return error
    rows = db.execute(
        """SELECT i.*, i.quantity - COALESCE((SELECT SUM(quantity) FROM loans
           WHERE resource_id = i.id AND status = 'approved'), 0) AS available FROM inventory i ORDER BY i.id"""
    )
    return success([dict(row) for row in rows])


@router.post("/inventory")
def set_inventory(body: InventoryInput, request: Request, db: Database):
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    name = body.name.strip()
    if not name:
        return failure(422, "请填写物资名称")
    try:
        if body.stockedAt:
            datetime.fromisoformat(body.stockedAt)
    except ValueError:
        return failure(422, "入库时间格式不正确")
    with write_transaction(db):
        borrowed = db.execute(
            """SELECT COALESCE(SUM(l.quantity), 0) FROM loans l JOIN inventory i ON i.id = l.resource_id
               WHERE i.name = ? AND l.status = 'approved'""", (name,),
        ).fetchone()[0]
        if body.quantity < borrowed:
            return failure(409, "库存低于当前已借出数量")
        db.execute(
            """INSERT INTO inventory(name, quantity, location, stocked_at) VALUES (?, ?, ?, ?)
               ON CONFLICT(name) DO UPDATE SET quantity = excluded.quantity, location = excluded.location,
               stocked_at = excluded.stocked_at, update_time = CURRENT_TIMESTAMP""",
            (name, body.quantity, body.location.strip(), body.stockedAt),
        )
    return success()


@router.post("/inventory-imports")
async def import_inventory(request: Request, db: Database):
    """社长按四列 Excel 导入新物资，整批校验通过后入库，同名记录不覆盖。"""
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    try:
        with workbook_rows(await upload(request), ('物资名称', '数量', '地点', '入库时间')) as rows:
            records = []
            errors = []
            seen = set()
            for rowNumber, (name, quantity, location, stockedAt) in rows:
                try:
                    item = InventoryInput(name=name, quantity=int(quantity), location=location, stockedAt=stockedAt)
                    if not name or not location or not stockedAt:
                        raise ValueError('四列均为必填')
                    datetime.fromisoformat(stockedAt)
                    if name in seen:
                        raise ValueError('文件内物资名称重复')
                    seen.add(name)
                    records.append(item)
                except ValueError:
                    errors.append({'row': rowNumber, 'message': '请检查名称、非负整数数量、地点和有效入库时间，名称不可重复'})
    except (ValueError, KeyError, OSError, zipfile.BadZipFile) as error:
        return failure(422, str(error))
    with write_transaction(db):
        for rowNumber, row in rows:
            if db.execute('SELECT 1 FROM inventory WHERE name = ?', (row[0],)).fetchone():
                errors.append({'row': rowNumber, 'message': '同名物资已存在，请在台账中修改'})
        if errors:
            from fastapi.responses import JSONResponse
            return JSONResponse({'code': 422, 'msg': '导入校验失败，整批未入库', 'data': {'errors': errors}}, status_code=422)
        db.executemany('INSERT INTO inventory(name, quantity, location, stocked_at) VALUES (?, ?, ?, ?)',
                       [(item.name, item.quantity, item.location, item.stockedAt) for item in records])
    return success({'count': len(records)})


def actor_department(db, actor):
    return db.execute("SELECT department_id FROM members WHERE id = ?", (actor["id"],)).fetchone()[0]


def loan_manage_allowed(db, actor, row, capability=None):
    """物资管理员管理全社团借用，部长仅管理本部门；列表和审批使用同一规则。"""
    from ..services.permissions import explicit_scope,requestCapability
    from ..services.permissions import department_scope_allows
    if row is not None and not department_scope_allows(actor,row['department_id']):return False
    code=capability or requestCapability.get() or 'loans.read'
    if row is not None and code in ('loans.review','returns.review') and not selected_reviewer_allowed(actor,row):return False
    if row is not None:
        result=explicit_scope(actor,code,row['department_id'])
        if result is not None:return result
    return row is not None and (actor['role'] == 'president' or actor.get('specialty') == 'assets'
        or (actor['role'] == 'department_admin' and row['department_id'] is not None
            and row['department_id'] == actor_department(db, actor)))


def available_inventory(db,resourceId):
    """借用提交和审批共用可用库存口径，待审申请不预占库存。"""
    row=db.execute("""SELECT quantity-COALESCE((SELECT SUM(quantity) FROM loans
        WHERE resource_id=i.id AND status='approved'),0) AS available FROM inventory i WHERE id=?""",(resourceId,)).fetchone()
    return row['available'] if row else None


@router.post("/loans")
def request_loan(body: LoanInput, request: Request, db: Database):
    actor, error, _ = ledger_actor(request, db, 'assets', memberAllowed=True)
    if error is not None:
        return error
    try:
        files = [decode_loan_attachment(item) for item in body.attachments]
        if any(len(item[2]) > 3 * 1024 * 1024 for item in files) or sum(len(item[2]) for item in files) > 10 * 1024 * 1024:
            return failure(422, '凭据最多5个，每个3 MB，总计10 MB')
    except ValueError as error:
        return failure(422, str(error))
    with write_transaction(db):
        departmentId = body.departmentId if body.departmentId is not None else actor_department(db, actor)
        if departmentId is not None and not department_allowed(db, actor, departmentId, activeOnly=True):
            return failure(403, '无权为该部门借用物资')
        if body.returnDeadline is not None and body.returnDeadline <= int(time.time()):
            return failure(422, '归还截止日期必须晚于当前时间')
        available=available_inventory(db,body.resourceId)
        if available is None or available<body.quantity or not body.purpose.strip():
            return failure(422, "物资不存在、可用库存不足或借用用途为空")
        itemId = db.execute(
            "INSERT INTO loans(resource_id, member_id, department_id, quantity, purpose, return_deadline) VALUES (?, ?, ?, ?, ?, ?)",
            (body.resourceId, actor["id"], departmentId, body.quantity, body.purpose.strip(), body.returnDeadline),
        ).lastrowid
        db.executemany('INSERT INTO loan_files(loan_id,name,content_type,content) VALUES(?,?,?,?)',
                       [(itemId, *item) for item in files])
        assign_reviewer(db,'loans',itemId,body.reviewerId,departmentId,actor['id'])
    return success({"id": itemId})


class LoanBatchItem(BaseModel):
    resourceId:int
    quantity:int=Field(gt=0,le=100000)


class LoanBatch(BaseModel):
    reviewerId:int|None=None
    items:list[LoanBatchItem]=Field(min_length=1,max_length=100)
    purpose:str=Field(min_length=1,max_length=1000)
    departmentId:int|None=None
    returnDeadline:int|None=None
    attachments:list[AttachmentInput]=Field(default_factory=list,max_length=5)


@router.post('/loan-application-batches')
def request_loan_batch(body:LoanBatch,request:Request,db:Database):
    """共用用途、期限与凭据，整批校验并原子创建；审批时再占用库存。"""
    actor,error,_=ledger_actor(request,db,'assets',memberAllowed=True)
    if error is not None:return error
    if len({item.resourceId for item in body.items})!=len(body.items):return failure(422,'同一物资请合并为一行')
    try:
        files=[decode_loan_attachment(item) for item in body.attachments]
        if any(len(item[2])>3*1024*1024 for item in files) or sum(len(item[2]) for item in files)>10*1024*1024:return failure(422,'凭据每个最多3 MB，总计10 MB')
        if sum(len(item[2]) for item in files)*len(body.items)>30*1024*1024:return failure(422,'凭据复制总量超过30 MB，请减少物资行数或缩小附件')
    except ValueError as error:return failure(422,str(error))
    with write_transaction(db):
        departmentId=body.departmentId if body.departmentId is not None else actor_department(db,actor)
        if departmentId is not None and not department_allowed(db,actor,departmentId,activeOnly=True):return failure(403,'无权为该部门借用物资')
        if not body.purpose.strip() or body.returnDeadline is not None and body.returnDeadline<=int(time.time()):return failure(422,'请填写用途及未来的归还截止时间')
        for item in body.items:
            available=available_inventory(db,item.resourceId)
            if available is None or item.quantity>available:return failure(422,'物资不存在或申请数量超过可用库存，整批未提交')
        ids=[]
        validate_reviewer(db,'loans',body.reviewerId,departmentId,actor['id'])
        for item in body.items:
            loanId=db.execute('INSERT INTO loans(resource_id,member_id,department_id,quantity,purpose,return_deadline) VALUES(?,?,?,?,?,?)',(item.resourceId,actor['id'],departmentId,item.quantity,body.purpose.strip(),body.returnDeadline)).lastrowid
            db.executemany('INSERT INTO loan_files(loan_id,name,content_type,content) VALUES(?,?,?,?)',[(loanId,*file) for file in files]);ids.append(loanId)
            assign_reviewer(db,'loans',loanId,body.reviewerId,departmentId,actor['id'])
    return success({'ids':ids,'count':len(ids)})


@router.post("/reimbursements")
def request_expense(body: ExpenseInput, request: Request, db: Database):
    actor, error, _ = any_member_actor(request, db)
    if error is not None:
        return error
    departmentId = actor_department(db, actor)
    if body.departmentId is not None:
        if actor['role'] != 'president' or not db.execute('SELECT 1 FROM departments WHERE id=? AND archived=0', (body.departmentId,)).fetchone():
            return failure(403, '仅社长可选择有效的报销归属部门')
        departmentId = body.departmentId
    if actor['role'] == 'president' and departmentId is None:
        return failure(422, '社长报销请选择归属部门，由该部门已授权的其他审核人审核')
    if not body.purpose.strip():
        return failure(422, "请填写报销用途")
    if bool(body.expenseStartDate) != bool(body.expenseEndDate):
        return failure(422, '事务起止日期须同时填写')
    # 兼容旧客户端；新页面必填日期，旧客户端未提供时明确按申请当天记录。
    startDate = body.expenseStartDate or datetime.now(timezone(timedelta(hours=8))).date()
    endDate = body.expenseEndDate or startDate
    if endDate < startDate:
        return failure(422, '事务结束日期不能早于开始日期')
    try:
        attachment = decode_attachment(body.attachment)
        attachments = [decode_attachment(item) for item in body.attachments]
        if len(attachments) + bool(attachment) > 5 or sum(len(item[2]) for item in attachments) + (len(attachment[2]) if attachment else 0) > 10 * 1024 * 1024:
            raise ValueError('每单最多 5 个附件、总计 10 MB')
    except ValueError as error:
        return failure(422, str(error))
    with write_transaction(db):
        if body.activityId is not None and not db.execute(
            """SELECT 1 FROM activities WHERE id = ? AND status = 'approved' AND deleted_at IS NULL
               AND (department_id IS NULL OR department_id = ?)""", (body.activityId, departmentId),
        ).fetchone():
            return failure(422, "无法关联该活动")
        itemId = db.execute(
            """INSERT INTO reimbursements(member_id, department_id, activity_id, amount_cents, purpose,expense_start_date,expense_end_date)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (actor["id"], departmentId, body.activityId, body.amountCents, body.purpose.strip(),startDate.isoformat(),endDate.isoformat()),
        ).lastrowid
        referenceNo = f"{startDate:%Y%m%d}-{endDate:%Y%m%d}-D{departmentId or 0:03d}-{itemId:06d}"
        db.execute('UPDATE reimbursements SET reference_no=? WHERE id=?', (referenceNo, itemId))
        save_attachment(db, "reimbursement_id", itemId, attachment)
        db.executemany('INSERT INTO reimbursement_files(reimbursement_id, name, content_type, content) VALUES (?, ?, ?, ?)',
                       [(itemId, *item) for item in attachments])
        assign_reviewer(db,'expenses',itemId,body.reviewerId,departmentId,actor['id'])
    return success({"id": itemId})


def scoped_ledger(db, actor, web, table):
    expenseJoin = """LEFT JOIN attachments a ON a.reimbursement_id = x.id
                     LEFT JOIN activities act ON act.id = x.activity_id""" if table == "reimbursements" else ""
    expenseColumns = """,
        a.id AS attachment_id, act.budget_cents,
        CASE WHEN act.id IS NOT NULL AND act.budget_cents > 0 AND
         (SELECT COALESCE(SUM(r.amount_cents), 0) FROM reimbursements r WHERE r.activity_id = act.id
          AND (r.status IN ('approved','paid') OR (r.id = x.id AND r.status = 'pending'))) > act.budget_cents
         THEN 1 ELSE 0 END AS over_budget""" if table == "reimbursements" else ", i.name AS resource_name, d.name AS department_name"
    if table == 'loans':
        expenseJoin = 'JOIN inventory i ON i.id = x.resource_id LEFT JOIN departments d ON d.id = x.department_id'
    return success([dict(row) for row in db.execute(
        f"""SELECT x.*, m.display_name {expenseColumns}
            FROM {table} x JOIN members m ON m.id = x.member_id {expenseJoin}
            WHERE x.member_id = ? OR (? = 1 AND (? = 'president' OR
            x.department_id = (SELECT department_id FROM members WHERE id = ?))) ORDER BY x.id DESC""",
        (actor["id"], web, actor["role"], actor["id"]),
    )])


@router.get("/loans")
def list_loans(request: Request, db: Database):
    actor, error, web = ledger_actor(request, db, "assets", memberAllowed=True)
    if error is not None:
        return error
    rows = db.execute('''SELECT l.*,m.display_name,i.name AS resource_name,d.name AS department_name
        FROM loans l JOIN members m ON m.id=l.member_id JOIN inventory i ON i.id=l.resource_id
        LEFT JOIN departments d ON d.id=l.department_id WHERE l.member_id=? OR (?=1 AND
        (?='president' OR ?='assets' OR (?='department_admin' AND l.department_id=
        (SELECT department_id FROM members WHERE id=?)))) ORDER BY l.id DESC''',
        (actor['id'], web, actor['role'], actor.get('specialty'), actor['role'], actor['id']))
    return success([dict(row) | {'files': [dict(file) for file in db.execute('SELECT id,name,content_type FROM loan_files WHERE loan_id=?', (row['id'],))],
                                'can_review': bool(web and row['status'] == 'pending' and loan_manage_allowed(db, actor, row,'loans.review')),
                                'return_pending': bool(db.execute("SELECT 1 FROM loan_returns WHERE loan_id=? AND status='pending'", (row['id'],)).fetchone()),
                                'can_return': bool(row['status'] == 'approved' and row['member_id'] == actor['id']
                                    and not db.execute("SELECT 1 FROM loan_returns WHERE loan_id=? AND status='pending'", (row['id'],)).fetchone())} for row in rows if department_scope_allows(actor,row['department_id'])])


@router.get('/loan-files/{fileId}')
def loan_file(fileId: int, request: Request, db: Database, preview: bool = False):
    """申请人、社长、物资管理员或本部门部长可访问借用凭据。"""
    from fastapi.responses import Response
    from urllib.parse import quote
    from ..services.file_preview import preview_response
    actor, error, web = ledger_actor(request, db, 'assets', memberAllowed=True)
    if error is not None:
        return error
    row = db.execute('''SELECT f.*,l.member_id,l.department_id FROM loan_files f
                        JOIN loans l ON l.id=f.loan_id WHERE f.id=?''', (fileId,)).fetchone()
    if row is None or not department_scope_allows(actor,row['department_id']) or not (row['member_id'] == actor['id'] or (web and loan_manage_allowed(db, actor, row))):
        return failure(404, '凭据不存在或无权访问')
    if preview:
        return preview_response(row['name'], row['content_type'], row['content'])
    return Response(row['content'], media_type=row['content_type'], headers={
        'Content-Disposition': "attachment; filename*=UTF-8''" + quote(row['name'], safe=''),
        'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'})


@router.get("/reimbursements")
def list_expenses(request: Request, db: Database):
    actor, error, web = any_member_actor(request, db)
    if error is not None:
        return error
    rows = []
    for row in db.execute('''SELECT r.*, m.display_name, d.name AS department_name,
        a.id AS attachment_id, a.name AS attachment_name, act.title AS activity_title,
        act.budget_cents, reviewer.display_name AS reviewer_name, assigned.display_name AS assigned_reviewer_name,
        CASE WHEN act.budget_cents > 0 AND (SELECT COALESCE(SUM(x.amount_cents),0) FROM reimbursements x
          WHERE x.activity_id = act.id AND (x.status IN ('approved','paid') OR (x.id=r.id AND x.status='pending'))) > act.budget_cents
          THEN 1 ELSE 0 END AS over_budget
        FROM reimbursements r JOIN members m ON m.id=r.member_id
        LEFT JOIN departments d ON d.id=r.department_id LEFT JOIN attachments a ON a.reimbursement_id=r.id
        LEFT JOIN activities act ON act.id=r.activity_id LEFT JOIN members reviewer ON reviewer.id=r.reviewed_by
        LEFT JOIN members assigned ON assigned.id=r.reviewer_id ORDER BY r.id DESC'''):
        if expense_allowed(db, actor, row):
            item = dict(row)
            item['can_review'] = row['status'] == 'pending' and expense_allowed(db, actor, row, reviewing=True)
            item['can_pay'] = row['status'] in ('approved','paid') and expense_allowed(db, actor, row, reviewing=True)
            item['files'] = [dict(file) for file in db.execute('SELECT id,name,content_type FROM reimbursement_files WHERE reimbursement_id=?', (row['id'],))]
            rows.append(item)
    return success(rows)


def decide_ledger(db, request, itemId, status, table, reason=''):
    actor, error, _ = any_member_actor(request, db) if table == 'reimbursements' else ledger_actor(request, db, 'assets')
    if error is not None:
        return error
    with write_transaction(db):
        row = db.execute(f"SELECT * FROM {table} WHERE id = ?", (itemId,)).fetchone()
        allowed = row is not None and (expense_allowed(db, actor, row, reviewing=True) if table == 'reimbursements' else
            loan_manage_allowed(db, actor, row))
        if not allowed:
            return failure(403, "无权审批该申请")
        if table == 'reimbursements' and status == 'rejected' and not reason.strip():
            return failure(422, '驳回报销必须填写理由')
        if row["status"] == "pending":
            allowed = {"approved", "rejected"}
        elif row["status"] == "approved":
            allowed = {"returned"} if table == "loans" else {"paid"}
        else:
            allowed = set()
        if status not in allowed:
            return failure(409, "申请状态不支持该操作")
        if table == "loans" and status == "approved":
            available = db.execute(
                """SELECT quantity - COALESCE((SELECT SUM(quantity) FROM loans
                   WHERE resource_id = ? AND status = 'approved'), 0) FROM inventory WHERE id = ?""",
                (row["resource_id"], row["resource_id"]),
            ).fetchone()[0]
            if row["quantity"] > available:
                return failure(409, "当前库存不足")
        db.execute(f"UPDATE {table} SET status = ?, update_time = CURRENT_TIMESTAMP WHERE id = ?", (status, itemId))
        if table == 'reimbursements' and row['status'] == 'pending':
            db.execute('UPDATE reimbursements SET review_note=?, reviewed_by=? WHERE id=?', (reason.strip(), actor['id'], itemId))
        if table == 'reimbursements' and status == 'paid':
            db.execute('UPDATE reimbursements SET paid_by=?,paid_at=CURRENT_TIMESTAMP WHERE id=?',(actor['id'],itemId))
        state = {"approved": "已批准", "rejected": "已退回", "returned": "已登记归还", "paid": "已登记付款"}
        notify(db, [row["member_id"]], ("借用" if table == "loans" else "报销") + "申请" + state[status], table, itemId)
    return success()


@router.put("/loans/{itemId}/status")
def decide_loan(itemId: int, body: Decision, request: Request, db: Database):
    if body.status == 'returned':
        return failure(409, '请先提交归还凭证，通过归还审批后恢复库存')
    return decide_ledger(db, request, itemId, body.status, "loans")


@router.put("/reimbursements/{itemId}/status")
def decide_expense(itemId: int, body: Decision, request: Request, db: Database):
    if body.status == 'paid':return failure(410,'请到付款登记页面登记已付款')
    return decide_ledger(db, request, itemId, body.status, "reimbursements", body.reason)


class PaymentRegistration(BaseModel):
    confirmed: bool = False


@router.post('/reimbursements/{itemId}/payment')
def register_payment(itemId:int,body:PaymentRegistration,request:Request,db:Database):
    """仅对已审核通过的报销登记线下付款，不执行支付。"""
    if not body.confirmed:return failure(422,'请确认该单已在线下付款')
    return decide_ledger(db,request,itemId,'paid','reimbursements')


@router.get("/polls")
def list_polls(request: Request, db: Database):
    _, error, _ = actor_for(request, db)
    if error is not None:
        return error
    now = int(time.time())
    results = []
    for row in db.execute("SELECT id, title, kind, choices_json, ends_at FROM polls ORDER BY id DESC"):
        choices = json.loads(row["choices_json"])
        item = {"id": row["id"], "title": row["title"], "kind": row["kind"],
                "choices": choices, "endsAt": row["ends_at"], "closed": row["ends_at"] <= now}
        if item["closed"]:
            counts = dict(db.execute(
                "SELECT choice, COUNT(*) FROM poll_votes WHERE poll_id = ? GROUP BY choice", (row["id"],)
            ).fetchall())
            item["counts"] = [counts.get(index, 0) for index in range(len(choices))]
        results.append(item)
    return success(results)


@router.post("/polls")
def create_poll(body: PollInput, request: Request, db: Database):
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    choices = [item.strip() for item in body.choices]
    if (body.kind not in ("time", "opinion") or body.endsAt <= int(time.time()) or not body.title.strip()
        or len(set(choices)) != len(choices) or any(not item or len(item) > 160 for item in choices)):
        return failure(422, "请检查题目、结束时间和选项")
    with db:
        db.execute("INSERT INTO polls(title, kind, choices_json, ends_at) VALUES (?, ?, ?, ?)",
                   (body.title.strip(), body.kind, json.dumps(choices, ensure_ascii=False), body.endsAt))
    return success()


@router.post("/polls/{pollId}/votes")
def vote(pollId: int, body: Vote, request: Request, db: Database):
    actor, error, _ = actor_for(request, db)
    if error is not None:
        return error
    with write_transaction(db):
        row = db.execute("SELECT choices_json, ends_at FROM polls WHERE id = ?", (pollId,)).fetchone()
        if not row or row["ends_at"] <= int(time.time()) or not 0 <= body.choice < len(json.loads(row["choices_json"])):
            return failure(409, "投票已结束或选项无效")
        cursor = db.execute(
            """INSERT OR IGNORE INTO poll_votes(poll_id, voter_key, choice)
               VALUES (?, ?, ?)""", (pollId, digest(f"{pollId}:{actor['id']}"), body.choice),
        )
        if not cursor.rowcount:
            return failure(409, "你已经投过票")
    return success()


@router.get("/review-metrics")
def review_metrics(request: Request, db: Database):
    actor, error = admin(request, db)
    if error is not None:
        return error
    rows = db.execute(
        """SELECT m.id, m.display_name,
           (SELECT COUNT(*) FROM attendance a WHERE a.member_id = m.id) AS attendance_count,
           (SELECT COUNT(*) FROM tasks t WHERE t.assignee_id = m.id AND t.status = 'done') AS completed_tasks
           FROM members m WHERE ? = 'president' OR m.department_id =
                (SELECT department_id FROM members WHERE id = ?) ORDER BY m.id""",
        (actor["role"], actor["id"]),
    )
    return success([dict(row) for row in rows])
