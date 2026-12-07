"""物资废弃与社长分配报销审核权限。"""
from urllib.parse import quote
from pathlib import Path

from fastapi import APIRouter, Request
from fastapi.responses import Response, FileResponse
from pydantic import BaseModel, Field

from .admin import Database, failure, success
from .membership import admin
from .office import any_member_actor, ledger_actor
from ..services.member_invitations import write_transaction
from ..services.reimbursement_access import can_review, expense_allowed

router = APIRouter(prefix='/api')


@router.get('/inventory-examples')
def inventory_example(request: Request, db: Database):
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    target = Path(__file__).resolve().parents[2] / 'outputs' / 'stackclub-20261125' / '测试物资导入.xlsx'
    return FileResponse(target, filename='测试物资导入.xlsx', media_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')


class DisposalInput(BaseModel):
    resourceId: int
    quantity: int = Field(gt=0, le=100000)
    reason: str = Field(min_length=1, max_length=1000)


class ReviewerInput(BaseModel):
    enabled: bool


def disposal_actor(request, db):
    actor, error, _ = ledger_actor(request, db, 'assets')
    if error is None and actor['role'] != 'president' and actor.get('specialty') != 'assets':
        error = failure(403, '仅社长或物资管理员可登记废弃')
    return actor, error


@router.get('/inventory-disposals')
def list_disposals(request: Request, db: Database):
    _, error = disposal_actor(request, db)
    if error is not None:
        return error
    return success([dict(row) for row in db.execute('''SELECT x.id,x.quantity,x.reason,x.create_time,
        i.name AS resource_name,m.display_name AS operator_name FROM inventory_disposals x
        JOIN inventory i ON i.id=x.resource_id JOIN members m ON m.id=x.operator_id ORDER BY x.id DESC''')])


@router.post('/inventory-disposals')
def dispose_inventory(body: DisposalInput, request: Request, db: Database):
    actor, error = disposal_actor(request, db)
    if error is not None:
        return error
    return failure(410,'直接废弃入口已停用，请提交物资废弃申请，审批通过后才扣减库存')


@router.get('/reimbursement-permissions/current')
def current_reimbursement_permission(request: Request, db: Database):
    actor, error, _ = any_member_actor(request, db)
    if error is not None:
        return error
    return success({'canReview': can_review(db, actor), 'canAssign': actor['role'] == 'president'})


@router.get('/reimbursement-reviewers')
def list_reviewers(request: Request, db: Database):
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    rows = list(db.execute('''SELECT m.id,m.role,m.display_name,d.name AS department_name,m.department_id
        FROM members m LEFT JOIN departments d ON d.id=m.department_id WHERE m.active=1 ORDER BY m.id'''))
    return success([dict(row) | {'enabled': can_review(db, dict(row))} for row in rows])


@router.put('/reimbursement-reviewers/{memberId}')
def assign_reviewer(memberId: int, body: ReviewerInput, request: Request, db: Database):
    actor, error = admin(request, db, president=True)
    if error is not None:
        return error
    with write_transaction(db):
        target = db.execute('SELECT role,department_id FROM members WHERE id=? AND active=1', (memberId,)).fetchone()
        if not target or target['role'] == 'president' or (body.enabled and target['department_id'] is None):
            return failure(422, '请选择有部门归属的在职成员，社长权限无需另行分配')
        db.execute('''INSERT INTO reimbursement_reviewers(id,granted_by,enabled) VALUES (?,?,?)
            ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,granted_by=excluded.granted_by,update_time=CURRENT_TIMESTAMP''',
                   (memberId, actor['id'], body.enabled))
    return success()


@router.get('/reimbursement-files/{fileId}')
def reimbursement_file(fileId: int, request: Request, db: Database, preview: bool = False):
    actor, error, _ = any_member_actor(request, db)
    if error is not None:
        return error
    row = db.execute('''SELECT f.*,r.member_id,r.department_id FROM reimbursement_files f
                        JOIN reimbursements r ON r.id=f.reimbursement_id WHERE f.id=?''', (fileId,)).fetchone()
    if row is None or not expense_allowed(db, actor, row):
        return failure(404, '附件不存在或无权访问')
    if preview:
        from ..services.file_preview import preview_response
        return preview_response(row['name'], row['content_type'], row['content'])
    inline = preview and row['content_type'] in ('application/pdf','image/png','image/jpeg')
    return Response(row['content'], media_type=row['content_type'], headers={
        'Content-Disposition': ('inline' if inline else 'attachment') + "; filename*=UTF-8''" + quote(row['name'], safe=''),
        'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'})
