"""本人相关业务集合，不返回其他成员的私密文件或申请，不需要文档知识库。"""
from fastapi import APIRouter,Request
from .admin import Database,success
from .work import actor_for

router=APIRouter(prefix='/api')


@router.get('/my-todos')
def my_todos(request:Request,db:Database):
    from .office import any_member_actor
    actor,error,_=any_member_actor(request,db)
    if error is not None:return error
    memberId=actor['id']
    activities=[dict(row) for row in db.execute("""SELECT DISTINCT a.id,a.title,a.status,a.start_at,a.end_at,a.location,a.organizer_id,a.department_id
        FROM activities a WHERE a.deleted_at IS NULL AND (a.organizer_id=? OR EXISTS(SELECT 1 FROM tasks t WHERE t.activity_id=a.id AND t.assignee_id=?)) ORDER BY a.start_at DESC""",(memberId,memberId))]
    loans=[dict(row) for row in db.execute("""SELECT l.id,i.name AS title,l.status,l.quantity,l.return_deadline,l.department_id FROM loans l
        JOIN inventory i ON i.id=l.resource_id WHERE l.member_id=? ORDER BY l.id DESC""",(memberId,))]
    returns=[dict(row) for row in db.execute("""SELECT r.id,r.loan_id,i.name AS title,r.status,l.quantity,r.review_note,l.department_id FROM loan_returns r
        JOIN loan_return_submissions s ON s.id=r.submission_id JOIN loans l ON l.id=r.loan_id JOIN inventory i ON i.id=l.resource_id
        WHERE s.submitted_by=? OR l.member_id=? ORDER BY r.id DESC""",(memberId,memberId))]
    tasks=[dict(row) for row in db.execute('SELECT id,title,status,deadline,activity_id,requirements,review_note,department_id FROM tasks WHERE assignee_id=? ORDER BY deadline',(memberId,))]
    documents=[dict(row) for row in db.execute('SELECT d.id,d.name AS title,d.approval_status AS status,d.review_note,d.deleted_at,d.create_time,COALESCE(a.department_id,d.department_id) AS department_id FROM documents d LEFT JOIN activities a ON a.id=d.activity_id WHERE d.owner_id=? ORDER BY d.id DESC',(memberId,))]
    expenses=[dict(row) for row in db.execute('SELECT id,purpose AS title,reference_no,status,amount_cents,review_note,department_id FROM reimbursements WHERE member_id=? ORDER BY id DESC',(memberId,))]
    disposals=[dict(row) for row in db.execute('SELECT x.id,i.name AS title,x.status,x.quantity,x.review_note,x.department_id FROM inventory_disposal_requests x JOIN inventory i ON i.id=x.resource_id WHERE x.member_id=? ORDER BY x.id DESC',(memberId,))]
    # 审批待办使用同一业务权限规则读取，保持功能范围隔离。
    from ..services.permissions import requestCapability,effective_actor
    from ..services.reimbursement_access import expense_allowed
    from .office import loan_manage_allowed
    from .documents import document_manage_allowed
    from .disposal_requests import allowed
    pending=[]
    def permitted(code):
        profile=actor.get('permissions')
        return actor['role']=='president' or profile is None or code in profile
    for code,kind in [('loans.review','借用审批'),('returns.review','归还审批'),('documents.review','文档审批'),('expenses.review','报销审核'),('disposals.review','废弃审批')]:
        if not permitted(code):continue
        token=requestCapability.set(code)
        try:
            scoped=effective_actor(db,actor)
            if code=='loans.review':
                for row in db.execute("SELECT l.*,i.name AS title FROM loans l JOIN inventory i ON i.id=l.resource_id WHERE l.status='pending'"):
                    if loan_manage_allowed(db,scoped,row):pending.append({'kind':kind,'id':row['id'],'title':row['title'],'path':'/inventory/approvals?kind=loan'})
            elif code=='returns.review':
                for row in db.execute("""SELECT r.*,l.member_id,l.department_id,i.name AS title FROM loan_returns r JOIN loans l ON l.id=r.loan_id JOIN inventory i ON i.id=l.resource_id WHERE r.status='pending'"""):
                    if loan_manage_allowed(db,scoped,row):pending.append({'kind':kind,'id':row['id'],'title':row['title'],'path':'/inventory/approvals?kind=return'})
            elif code=='documents.review':
                for row in db.execute("""SELECT d.*,COALESCE(a.department_id,d.department_id) AS scope_department FROM documents d LEFT JOIN activities a ON a.id=d.activity_id WHERE d.approval_status='pending' AND d.deleted_at IS NULL"""):
                    if not db.execute('SELECT 1 FROM activity_plan_versions WHERE document_id=?',(row['id'],)).fetchone() and document_manage_allowed(db,scoped,row):pending.append({'kind':kind,'id':row['id'],'title':row['name'],'path':'/documents/approvals'})
            elif code=='expenses.review':
                for row in db.execute("SELECT * FROM reimbursements WHERE status='pending'"):
                    if expense_allowed(db,scoped,row,True):pending.append({'kind':kind,'id':row['id'],'title':row['purpose'],'path':'/reimbursements/review?id='+str(row['id'])})
            else:
                for row in db.execute("SELECT x.*,i.name AS title FROM inventory_disposal_requests x JOIN inventory i ON i.id=x.resource_id WHERE x.status='pending'"):
                    if allowed(scoped,row,True):pending.append({'kind':kind,'id':row['id'],'title':row['title'],'path':'/inventory/approvals?kind=disposal'})
        finally:requestCapability.reset(token)
    from ..services.approval_reviewers import selected_reviewer_allowed
    for code,kind in [('activities.approve','活动立项审批'),('plans.review','策划案审核')]:
        if not permitted(code):continue
        token=requestCapability.set(code)
        try:
            scoped=effective_actor(db,actor)
            if code=='activities.approve':
                if scoped['role']=='president':
                    for row in db.execute("SELECT * FROM activities WHERE status='pending' AND deleted_at IS NULL"):
                        if selected_reviewer_allowed(scoped,row):pending.append({'kind':kind,'id':row['id'],'title':row['title'],'path':'/activities/details?id='+str(row['id'])})
            else:
                from .activity_plans import allowed_feature,scoped_activity
                for row in db.execute("SELECT v.*,d.reviewer_id FROM activity_plan_versions v JOIN documents d ON d.id=v.document_id WHERE d.approval_status='pending' AND d.deleted_at IS NULL"):
                    if scoped_activity(db,scoped,row['activity_id']) is not None and allowed_feature(db,scoped,row['activity_id'],code) and selected_reviewer_allowed(scoped,row):
                        pending.append({'kind':kind,'id':row['id'],'title':'策划案 V'+str(row['version_number']),'path':'/activities/plan-review?activityId='+str(row['activity_id'])})
        finally:requestCapability.reset(token)
    history=[dict(row) for row in db.execute("""SELECT '文档审核' AS kind,id,name AS title,approval_status AS status,update_time,COALESCE((SELECT department_id FROM activities WHERE id=documents.activity_id),department_id) AS department_id FROM documents WHERE reviewed_by=?
        UNION ALL SELECT '报销审核',id,purpose,status,update_time,department_id FROM reimbursements WHERE reviewed_by=?
        UNION ALL SELECT '归还审批',id,'物资归还',status,update_time,(SELECT department_id FROM loans WHERE id=loan_returns.loan_id) FROM loan_returns WHERE reviewed_by=?
        UNION ALL SELECT '废弃审批',id,'物资废弃',status,update_time,department_id FROM inventory_disposal_requests WHERE reviewed_by=? ORDER BY update_time DESC""",(memberId,memberId,memberId,memberId))]
    from ..services.permissions import department_scope_allows
    activities=[row for row in activities if department_scope_allows(actor,row['department_id'],public=True)]
    loans=[row for row in loans if department_scope_allows(actor,row['department_id'])]
    returns=[row for row in returns if department_scope_allows(actor,row['department_id'])]
    tasks=[row for row in tasks if department_scope_allows(actor,row['department_id'])]
    documents=[row for row in documents if department_scope_allows(actor,row['department_id'])]
    expenses=[row for row in expenses if department_scope_allows(actor,row['department_id'])]
    disposals=[row for row in disposals if department_scope_allows(actor,row['department_id'])]
    history=[row for row in history if department_scope_allows(actor,row['department_id'])]
    return success({'activities':activities,'loans':loans,'returns':returns,'tasks':tasks,'documents':documents,'expenses':expenses,'disposals':disposals,'pendingReviews':pending,'reviewHistory':history})
