"""报销申请与审批的身份规则，读取和附件下载使用同一口径。"""


def can_review(db, actor):
    if actor.get('permissions') is not None and actor.get('originalRole')!='president':
        return 'expenses.review' in actor['permissions']
    if actor['role'] == 'president':
        return True
    permission = db.execute('SELECT enabled FROM reimbursement_reviewers WHERE id = ?', (actor['id'],)).fetchone()
    if permission is not None:
        return bool(permission['enabled'])
    # 历史财务角色由社长签发，兼容已有授权；显式撤销记录优先。
    return db.execute("SELECT 1 FROM specialist_roles WHERE id = ? AND specialty = 'finance'", (actor['id'],)).fetchone() is not None


def expense_allowed(db, actor, row, reviewing=False):
    from .permissions import department_scope_allows
    if not department_scope_allows(actor,row['department_id']):return False
    from .approval_reviewers import selected_reviewer_allowed
    if reviewing and not selected_reviewer_allowed(actor, row):return False
    if not reviewing and row['member_id'] == actor['id']:
        return True
    if reviewing and row['member_id'] == actor['id']:
        return False
    from .permissions import explicit_scope
    scope=explicit_scope(actor,'expenses.review' if reviewing else 'expenses.read',row['department_id'])
    if scope is not None:return scope
    if actor['role'] == 'president':
        return True
    departmentId = db.execute('SELECT department_id FROM members WHERE id = ?', (actor['id'],)).fetchone()[0]
    return can_review(db, actor) and departmentId is not None and departmentId == row['department_id']
