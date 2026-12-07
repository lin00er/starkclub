"""批量操作先校验全体对象，再在同一事务提交，避免部分成功。"""
from fastapi import APIRouter, Request
from pydantic import BaseModel, Field
from typing import Literal

from .admin import Database, failure, success
from .membership import admin
from ..services.member_invitations import write_transaction
from ..services.notifications import notify

router = APIRouter(prefix='/api')


class MemberIds(BaseModel):
    memberIds: list[int] = Field(min_length=1, max_length=100)


class ApplicationBatch(BaseModel):
    applicationIds: list[int] = Field(min_length=1, max_length=100)
    status: Literal['interviewed', 'accepted', 'rejected']
    interviewNote: str = Field(default='', max_length=3000)


class ReviewerBatch(MemberIds):
    enabled: bool


def archive_members(db, memberIds):
    for memberId in memberIds:
        db.execute("""INSERT INTO roster_details(id,archived) VALUES(?,1)
            ON CONFLICT(id) DO UPDATE SET archived=1,update_time=CURRENT_TIMESTAMP""", (memberId,))
        db.execute('UPDATE members SET active=0,update_time=CURRENT_TIMESTAMP WHERE id=?', (memberId,))
        for table in ('member_sessions', 'admin_sessions'):
            db.execute(f'DELETE FROM {table} WHERE member_id=?', (memberId,))
        db.execute('UPDATE member_invitations SET revoked_at=unixepoch() WHERE member_id=? AND consumed_at IS NULL', (memberId,))


@router.post('/member-archive-batches')
def archive_batch(body: MemberIds, request: Request, db: Database):
    """仅社长移除成员；保留档案、业务记录并撤销会话和邀请码。"""
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    ids = list(dict.fromkeys(body.memberIds))
    with write_transaction(db):
        _, error = admin(request, db, president=True)
        if error is not None:
            return error
        for memberId in ids:
            row = db.execute('SELECT role FROM members WHERE id=?', (memberId,)).fetchone()
            if not row or row['role'] == 'president':
                return failure(409, '所选成员包含现任社长或不存在的成员，整批未移除')
        archive_members(db, ids)
    return success({'count': len(ids)})


@router.post('/application-review-batches')
def review_batch(body: ApplicationBatch, request: Request, db: Database):
    """按原招新管理权限批量处理待决定报名，兼容历史面试状态。"""
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    transitions = {'interviewed': {'applied'}, 'accepted': {'applied', 'interviewed'}, 'rejected': {'applied', 'interviewed'}}
    ids = list(dict.fromkeys(body.applicationIds))
    with write_transaction(db):
        _, error = admin(request, db, president=True)
        if error is not None:
            return error
        rows = []
        for itemId in ids:
            row = db.execute('SELECT * FROM applications WHERE id=?', (itemId,)).fetchone()
            if row is None or row['status'] not in transitions[body.status]:
                return failure(409, '所选报名状态已变化或不支持该操作，整批未更新')
            from ..services.resume_screening import qualified_departments
            if not qualified_departments(db,itemId):return failure(409,'部分候选人尚未人工确认简历合格，整批未处理')
            rows.append(row)
        presidents = [row[0] for row in db.execute("SELECT id FROM members WHERE role='president' AND active=1")]
        for row in rows:
            if body.status=='accepted':
                import json
                db.execute('UPDATE applications SET screened_department_ids=? WHERE id=?',(json.dumps(qualified_departments(db,row['id'])),row['id']))
            db.execute('UPDATE applications SET status=?,interview_note=?,update_time=CURRENT_TIMESTAMP WHERE id=?',
                       (body.status, body.interviewNote.strip() or row['interview_note'], row['id']))
            if body.status == 'accepted':
                notify(db, presidents, f"入册待办：{row['display_name']}已录取，请录入部门花名册。", 'applications', row['id'])
    return success({'count': len(ids)})


@router.post('/reimbursement-reviewer-batches')
def reviewers_batch(body: ReviewerBatch, request: Request, db: Database):
    """仅社长批量授予或撤销本部门报销审核资格，不能覆盖社长身份。"""
    actor, error = admin(request, db, president=True)
    if error is not None:
        return error
    ids = list(dict.fromkeys(body.memberIds))
    with write_transaction(db):
        actor, error = admin(request, db, president=True)
        if error is not None:
            return error
        for memberId in ids:
            row = db.execute('SELECT role,department_id,active FROM members WHERE id=?', (memberId,)).fetchone()
            if not row or not row['active'] or row['role'] == 'president' or (body.enabled and row['department_id'] is None):
                return failure(422, '所选成员包含不可授权对象，整批未更新')
        db.executemany("""INSERT INTO reimbursement_reviewers(id,granted_by,enabled) VALUES(?,?,?)
            ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,granted_by=excluded.granted_by,update_time=CURRENT_TIMESTAMP""",
                       [(memberId, actor['id'], body.enabled) for memberId in ids])
    return success({'count': len(ids)})
