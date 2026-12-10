"""物资整单归还和批量审批；待审不释放库存，所有写入整批校验后提交。"""
from typing import Literal
from fastapi import APIRouter, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field
from urllib.parse import quote
from .admin import Database, failure, success
from .office import ledger_actor, loan_manage_allowed
from ..services.attachments import AttachmentInput, decode_loan_attachment
from ..services.member_invitations import write_transaction
from ..services.notifications import notify
from ..services.file_preview import preview_response
from ..services.approval_reviewers import assign_reviewer, validate_reviewer

router = APIRouter(prefix='/api')


class ReturnSubmission(BaseModel):
    reviewerId: int | None = None
    loanIds: list[int] = Field(min_length=1, max_length=100)
    note: str = Field(min_length=1, max_length=2000)
    attachments: list[AttachmentInput] = Field(min_length=1, max_length=5)


class ReturnReview(BaseModel):
    returnIds: list[int] = Field(min_length=1, max_length=100)
    status: Literal['approved', 'rejected']
    reason: str = Field(default='', max_length=2000)


class LoanReview(BaseModel):
    loanIds: list[int] = Field(min_length=1, max_length=100)
    status: Literal['approved', 'rejected']


def visible(db, actor, web, loan):
    from ..services.permissions import department_scope_allows
    return department_scope_allows(actor,loan['department_id']) and (loan['member_id'] == actor['id'] or (web and loan_manage_allowed(db, actor, loan)))


@router.post('/loan-return-submissions')
def submit_return(body: ReturnSubmission, request: Request, db: Database):
    """仅借用人可提交本人同部门的整单归还，凭证随整批保存。"""
    try:
        files = [decode_loan_attachment(item) for item in body.attachments]
        if sum(len(item[2]) for item in files) > 10 * 1024 * 1024:
            raise ValueError('凭证总计不能超过10 MB')
    except ValueError as error:
        return failure(422, str(error))
    if not body.note.strip():
        return failure(422, '请填写归还说明')
    ids = list(dict.fromkeys(body.loanIds))
    with write_transaction(db):
        actor, error, web = ledger_actor(request, db, 'assets', memberAllowed=True)
        if error is not None:
            return error
        rows = [db.execute('SELECT * FROM loans WHERE id=?', (itemId,)).fetchone() for itemId in ids]
        from ..services.permissions import department_scope_allows
        if any(row is None or row['member_id'] != actor['id'] or not department_scope_allows(actor,row['department_id']) for row in rows):
            return failure(403, '仅可申请归还本人借用的物资，整批未提交')
        if len({row['department_id'] for row in rows}) != 1:
            return failure(422, '同一批凭证仅用于同一部门，请按部门分别提交')
        if any(row['status'] != 'approved' or db.execute("SELECT 1 FROM loan_returns WHERE loan_id=? AND status='pending'", (row['id'],)).fetchone() for row in rows):
            return failure(409, '部分物资未借出、已归还或已有待审归还，整批未提交')
        validate_reviewer(db,'returns',body.reviewerId,rows[0]['department_id'],actor['id'])
        submissionId = db.execute('INSERT INTO loan_return_submissions(submitted_by,note) VALUES(?,?)', (actor['id'], body.note.strip())).lastrowid
        db.executemany('INSERT INTO loan_returns(submission_id,loan_id) VALUES(?,?)', [(submissionId, itemId) for itemId in ids])
        for returned in db.execute('SELECT id FROM loan_returns WHERE submission_id=?',(submissionId,)).fetchall():
            assign_reviewer(db,'returns',returned['id'],body.reviewerId,rows[0]['department_id'],actor['id'])
        db.executemany('INSERT INTO loan_return_files(submission_id,name,content_type,content) VALUES(?,?,?,?)', [(submissionId, *file) for file in files])
    return success({'id': submissionId, 'count': len(ids)})


@router.get('/loan-returns')
def list_returns(request: Request, db: Database):
    actor, error, web = ledger_actor(request, db, 'assets', memberAllowed=True)
    if error is not None:
        return error
    rows = db.execute('''SELECT r.*,l.member_id,l.department_id,l.quantity,l.status AS loan_status,
        i.name AS resource_name,d.name AS department_name,m.display_name,s.note,s.submitted_by,
        reviewer.display_name AS reviewer_name FROM loan_returns r JOIN loans l ON l.id=r.loan_id
        JOIN loan_return_submissions s ON s.id=r.submission_id JOIN inventory i ON i.id=l.resource_id
        JOIN members m ON m.id=l.member_id LEFT JOIN departments d ON d.id=l.department_id
        LEFT JOIN members reviewer ON reviewer.id=r.reviewed_by ORDER BY r.id DESC''')
    return success([dict(row) | {'files': [dict(file) for file in db.execute('SELECT id,name FROM loan_return_files WHERE submission_id=?', (row['submission_id'],))],
        'can_review': bool(web and row['status'] == 'pending' and loan_manage_allowed(db, actor, row,'returns.review'))} for row in rows if visible(db, actor, web, row)])


@router.post('/loan-return-review-batches')
def review_returns(body: ReturnReview, request: Request, db: Database):
    if body.status == 'rejected' and not body.reason.strip():
        return failure(422, '退回归还须填写原因')
    ids = list(dict.fromkeys(body.returnIds))
    with write_transaction(db):
        actor, error, _ = ledger_actor(request, db, 'assets')
        if error is not None:
            return error
        rows = [db.execute('''SELECT r.*,l.member_id,l.department_id,l.status AS loan_status
            FROM loan_returns r JOIN loans l ON l.id=r.loan_id WHERE r.id=?''', (itemId,)).fetchone() for itemId in ids]
        if any(row is None or not loan_manage_allowed(db, actor, row) for row in rows):
            return failure(403, '部分归还无权审批，整批未处理')
        if any(row['status'] != 'pending' or row['loan_status'] != 'approved' for row in rows):
            return failure(409, '归还状态已变化，请刷新；整批未处理')
        for row in rows:
            db.execute('UPDATE loan_returns SET status=?,reviewed_by=?,review_note=?,update_time=CURRENT_TIMESTAMP WHERE id=?', (body.status, actor['id'], body.reason.strip(), row['id']))
            if body.status == 'approved':
                db.execute("UPDATE loans SET status='returned',update_time=CURRENT_TIMESTAMP WHERE id=?", (row['loan_id'],))
            notify(db, [row['member_id']], '物资归还' + ('已通过' if body.status == 'approved' else '被退回：' + body.reason.strip()), 'loans', row['loan_id'])
    return success({'count': len(ids)})


@router.post('/loan-review-batches')
def review_loans(body: LoanReview, request: Request, db: Database):
    ids = list(dict.fromkeys(body.loanIds))
    with write_transaction(db):
        actor, error, _ = ledger_actor(request, db, 'assets')
        if error is not None:
            return error
        rows = [db.execute('SELECT * FROM loans WHERE id=?', (itemId,)).fetchone() for itemId in ids]
        if any(row is None or not loan_manage_allowed(db, actor, row) for row in rows):
            return failure(403, '部分借用无权审批，整批未处理')
        if any(row['status'] != 'pending' for row in rows):
            return failure(409, '部分申请已处理，请刷新；整批未处理')
        if body.status == 'approved':
            required = {}
            for row in rows:
                required[row['resource_id']] = required.get(row['resource_id'], 0) + row['quantity']
            for resourceId, quantity in required.items():
                available = db.execute("SELECT quantity-COALESCE((SELECT SUM(quantity) FROM loans WHERE resource_id=i.id AND status='approved'),0) FROM inventory i WHERE id=?", (resourceId,)).fetchone()[0]
                if quantity > available:
                    return failure(409, '合计借用数量超过当前库存，整批未处理')
        for row in rows:
            db.execute('UPDATE loans SET status=?,update_time=CURRENT_TIMESTAMP WHERE id=?', (body.status, row['id']))
            notify(db, [row['member_id']], '物资借用' + ('已批准' if body.status == 'approved' else '已退回'), 'loans', row['id'])
    return success({'count': len(ids)})


@router.get('/loan-return-files/{fileId}')
def return_file(fileId: int, request: Request, db: Database, preview: bool = False):
    actor, error, web = ledger_actor(request, db, 'assets', memberAllowed=True)
    if error is not None:
        return error
    row = db.execute('SELECT * FROM loan_return_files WHERE id=?', (fileId,)).fetchone()
    loans = [] if row is None else db.execute('SELECT l.* FROM loans l JOIN loan_returns r ON r.loan_id=l.id WHERE r.submission_id=?', (row['submission_id'],)).fetchall()
    if row is None or not any(visible(db, actor, web, loan) for loan in loans):
        return failure(404, '凭证不存在或无权访问')
    if preview:
        return preview_response(row['name'], row['content_type'], row['content'])
    return Response(row['content'], media_type=row['content_type'], headers={'Content-Disposition': "attachment; filename*=UTF-8''" + quote(row['name'], safe=''), 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'})
