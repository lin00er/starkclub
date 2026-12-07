"""获取当前申请范围内可选审核人，供管理端和成员端共用。"""
from fastapi import APIRouter, Request
from .admin import Database, success, failure
from .office import any_member_actor, actor_department
from ..services.approval_reviewers import reviewKinds, eligible_reviewer
from ..services.permissions import explicit_scope

router = APIRouter(prefix='/api')


@router.get('/approval-reviewers')
def approval_reviewers(request: Request, db: Database, kind: str, departmentId: int | None = None, activityId: int | None = None):
    actor, error, _ = any_member_actor(request, db)
    if error is not None:
        return error
    if kind not in reviewKinds:
        return failure(422, '申请类型不受支持')
    department = departmentId if departmentId is not None else actor_department(db, actor)
    if activityId is not None:
        activity = db.execute('SELECT department_id FROM activities WHERE id=? AND deleted_at IS NULL', (activityId,)).fetchone()
        if activity is None:
            return failure(404, '活动不存在')
        department = activity['department_id']
    scope = explicit_scope(actor, reviewKinds[kind][1], department)
    if actor.get('originalRole', actor['role']) != 'president' and (scope is False or department != actor_department(db, actor) and scope is not True):
        return failure(403, '无权为该部门选择审核人')
    candidates = db.execute('''SELECT m.*,s.specialty,d.name AS department_name FROM members m
        LEFT JOIN specialist_roles s ON s.id=m.id LEFT JOIN departments d ON d.id=m.department_id
        WHERE m.active=1 AND (EXISTS(SELECT 1 FROM admin_credentials WHERE id=m.id) OR EXISTS(SELECT 1 FROM member_credentials WHERE id=m.id)) ORDER BY m.id''')
    return success([{'id':row['id'],'display_name':row['display_name'],'department_name':row['department_name']} for row in candidates if eligible_reviewer(db,dict(row),kind,department,actor['id'])])
