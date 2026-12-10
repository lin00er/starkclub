"""物资废弃申请和审批：通过前不扣库存，通过时按未借出库存事务校验。"""
from typing import Literal
from fastapi import APIRouter,Request
from pydantic import BaseModel,Field
from .admin import Database,success,failure
from .office import ledger_actor,actor_department
from ..services.member_invitations import write_transaction
from ..services.notifications import notify
from ..services.approval_reviewers import assign_reviewer, selected_reviewer_allowed
from ..services.permissions import department_scope_allows

router=APIRouter(prefix='/api')


class DisposalRequest(BaseModel):
    reviewerId:int|None=None
    resourceId:int
    quantity:int=Field(ge=1,le=100000)
    reason:str=Field(min_length=1,max_length=1000)
    departmentId:int|None=None


def allowed(actor,row,review=False):
    if not department_scope_allows(actor,row['department_id']):return False
    if review and not selected_reviewer_allowed(actor,row):return False
    permissions=actor.get('permissions')
    if permissions is not None and actor.get('originalRole')!='president':
        code='disposals.review' if review else 'loans.read'
        scope=permissions.get(code)
        return bool(scope and (scope=='all' or actor['department_id'] is not None and row['department_id']==actor['department_id']))
    return actor['role']=='president' or actor.get('specialty')=='assets' or (not review and row['member_id']==actor['id'])


@router.post('/inventory-disposal-requests')
def request_disposal(body:DisposalRequest,request:Request,db:Database):
    with write_transaction(db):
        actor,error,_=ledger_actor(request,db,'assets',memberAllowed=True)
        if error is not None:return error
        department=actor_department(db,actor)
        if body.departmentId is not None:
            if actor['role']!='president' and body.departmentId!=department:return failure(403,'无权为其他部门申请废弃')
            department=body.departmentId
        if department is not None and not db.execute('SELECT 1 FROM departments WHERE id=? AND archived=0',(department,)).fetchone():return failure(422,'请选择有效部门')
        if not body.reason.strip():return failure(422,'请填写废弃原因')
        resource=db.execute("SELECT quantity-COALESCE((SELECT SUM(quantity) FROM loans WHERE resource_id=i.id AND status='approved'),0) AS available FROM inventory i WHERE id=?",(body.resourceId,)).fetchone()
        if resource is None or body.quantity>resource['available']:return failure(409,'申请数量超过当前未借出库存')
        itemId=db.execute('INSERT INTO inventory_disposal_requests(resource_id,member_id,department_id,quantity,reason) VALUES(?,?,?,?,?)',(body.resourceId,actor['id'],department,body.quantity,body.reason.strip())).lastrowid
        assign_reviewer(db,'disposals',itemId,body.reviewerId,department,actor['id'])
    return success({'id':itemId})


@router.get('/inventory-disposal-requests')
def disposal_requests(request:Request,db:Database):
    actor,error,_=ledger_actor(request,db,'assets',memberAllowed=True)
    if error is not None:return error
    rows=db.execute("""SELECT x.*,i.name AS resource_name,m.display_name,d.name AS department_name,r.display_name AS reviewer_name
        FROM inventory_disposal_requests x JOIN inventory i ON i.id=x.resource_id JOIN members m ON m.id=x.member_id
        LEFT JOIN departments d ON d.id=x.department_id LEFT JOIN members r ON r.id=x.reviewed_by ORDER BY x.id DESC""")
    return success([dict(row)|{'can_review':row['status']=='pending' and allowed(actor,row,True)} for row in rows if department_scope_allows(actor,row['department_id']) and (row['member_id']==actor['id'] or allowed(actor,row) or allowed(actor,row,True))])


class DisposalReview(BaseModel):
    ids:list[int]=Field(min_length=1,max_length=100)
    status:Literal['approved','rejected']
    reason:str=Field(default='',max_length=2000)


@router.post('/inventory-disposal-review-batches')
def approve_disposals(body:DisposalReview,request:Request,db:Database):
    if body.status=='rejected' and not body.reason.strip():return failure(422,'退回须填写理由')
    with write_transaction(db):
        actor,error,_=ledger_actor(request,db,'assets')
        if error is not None:return error
        ids=list(dict.fromkeys(body.ids))
        rows=[db.execute('SELECT * FROM inventory_disposal_requests WHERE id=?',(itemId,)).fetchone() for itemId in ids]
        if any(row is None or not allowed(actor,row,True) for row in rows):return failure(403,'包含无权审批的申请，整批未处理')
        if any(row['status']!='pending' for row in rows):return failure(409,'部分申请状态已变化，整批未处理')
        if body.status=='approved':
            totals={}
            for row in rows:totals[row['resource_id']]=totals.get(row['resource_id'],0)+row['quantity']
            for resourceId,quantity in totals.items():
                resource=db.execute("SELECT quantity-COALESCE((SELECT SUM(quantity) FROM loans WHERE resource_id=i.id AND status='approved'),0) AS available FROM inventory i WHERE id=?",(resourceId,)).fetchone()
                if resource is None or resource['available']<quantity:return failure(409,'合计废弃数量超过当前未借出库存，整批未处理')
        for row in rows:
            disposalId=None
            if body.status=='approved':
                db.execute('UPDATE inventory SET quantity=quantity-?,update_time=CURRENT_TIMESTAMP WHERE id=?',(row['quantity'],row['resource_id']))
                disposalId=db.execute('INSERT INTO inventory_disposals(resource_id,operator_id,quantity,reason) VALUES(?,?,?,?)',(row['resource_id'],actor['id'],row['quantity'],row['reason'])).lastrowid
            db.execute('UPDATE inventory_disposal_requests SET status=?,reviewed_by=?,review_note=?,disposal_id=?,update_time=CURRENT_TIMESTAMP WHERE id=?',(body.status,actor['id'],body.reason.strip(),disposalId,row['id']))
            notify(db,[row['member_id']],'物资废弃申请'+('已通过' if body.status=='approved' else '已退回：'+body.reason.strip()))
    return success({'count':len(ids)})
