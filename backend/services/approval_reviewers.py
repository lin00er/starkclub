"""申请指定审核人：不授予权限，始终叠加原有功能、部门和禁止自审规则。"""
from .permissions import effective_actor, explicit_scope, requestCapability, PermissionDenied

reviewKinds = {
    'activities': ('activities.approve', 'activities.manage', 'activities'),
    'plans': ('plans.review', 'plans.upload', 'documents'),
    'documents': ('documents.review', 'documents.upload', 'documents'),
    'loans': ('loans.review', 'loans.apply', 'loans'),
    'returns': ('returns.review', 'returns.apply', 'loan_returns'),
    'disposals': ('disposals.review', 'disposals.apply', 'inventory_disposal_requests'),
    'expenses': ('expenses.review', 'expenses.apply', 'reimbursements'),
}


def selected_reviewer_allowed(actor, row):
    selected = row['reviewer_id'] if 'reviewer_id' in row.keys() else None
    return selected is None or actor.get('originalRole', actor['role']) == 'president' or selected == actor['id']


def eligible_reviewer(db, candidate, kind, departmentId, submitterId):
    if kind == 'expenses' and candidate['id'] == submitterId or not candidate['active']:
        return False
    code = reviewKinds[kind][0]
    token = requestCapability.set(code)
    try:
        actor = effective_actor(db, candidate)
        if actor['originalRole'] == 'president':
            return True
        scope = explicit_scope(actor, code, departmentId)
        if scope is not None:
            return scope
        if kind == 'activities':
            return False
        if kind == 'expenses':
            from .reimbursement_access import can_review
            return can_review(db, actor) and departmentId is not None and departmentId == actor['department_id']
        if kind in ('loans', 'returns', 'disposals') and actor.get('specialty') == 'assets':
            return True
        return actor['originalRole'] == 'department_admin' and departmentId is not None and departmentId == actor['department_id'] and kind != 'disposals'
    finally:
        requestCapability.reset(token)


def validate_reviewer(db, kind, reviewerId, departmentId, submitterId):
    if reviewerId is None:
        return
    candidate = db.execute('''SELECT m.*,s.specialty FROM members m LEFT JOIN specialist_roles s ON s.id=m.id
        WHERE m.id=? AND (EXISTS(SELECT 1 FROM admin_credentials WHERE id=m.id) OR EXISTS(SELECT 1 FROM member_credentials WHERE id=m.id))''', (reviewerId,)).fetchone()
    if candidate is None or not eligible_reviewer(db, dict(candidate), kind, departmentId, submitterId):
        raise PermissionDenied('所选审核人无有效审核权限、超出部门范围或为申请人本人，请重新选择')


def assign_reviewer(db, kind, itemId, reviewerId, departmentId, submitterId):
    validate_reviewer(db, kind, reviewerId, departmentId, submitterId)
    if reviewerId is None:
        return
    db.execute('UPDATE ' + reviewKinds[kind][2] + ' SET reviewer_id=? WHERE id=?', (reviewerId, itemId))
    from .notifications import notify
    target = {'expenses':'reimbursements','loans':'loans','activities':'activities'}.get(kind)
    notify(db, [reviewerId], '有新的申请待你审核', target, itemId if target else None)
