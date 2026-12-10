"""社长签发单次入社邀请码；与既有微信绑定邀请码分别管理。"""
import secrets
import time

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field, ConfigDict

from .admin import Database, success, failure
from .membership import admin
from ..club_context import currentClub
from ..services.admin_auth import digest
from ..services.member_invitations import write_transaction
from ..services.platform_accounts import platform_database

router = APIRouter(prefix='/api')


class InvitationCreate(BaseModel):
    model_config = ConfigDict(extra='forbid')
    departmentId: int | None = None
    validHours: int = Field(default=24, ge=1, le=168)


def invitation_owner(db, request):
    actor, error = admin(request, db)
    if error is not None:
        return None, error
    original = db.execute('SELECT role FROM members WHERE id=? AND active=1', (actor['id'],)).fetchone()
    if not currentClub.get() or original is None or original['role'] != 'president':
        return None, failure(403, '仅当前社团的现任社长可管理入社邀请')
    return actor, None


@router.get('/club-invitations')
def list_invitations(request: Request, db: Database):
    _, error = invitation_owner(db, request)
    if error is not None:
        return error
    with platform_database() as platform:
        rows = platform.execute('''SELECT id,department_id,expires_at,consumed_by IS NOT NULL AS used,revoked_at IS NOT NULL AS revoked,create_time
            FROM invitations WHERE club_id=? ORDER BY id DESC LIMIT 100''', (currentClub.get()['id'],)).fetchall()
    return success([dict(row) for row in rows])


@router.post('/club-invitations')
def issue_invitation(body: InvitationCreate, request: Request, db: Database):
    actor, error = invitation_owner(db, request)
    if error is not None:
        return error
    if body.departmentId is not None and not db.execute('SELECT 1 FROM departments WHERE id=? AND archived=0', (body.departmentId,)).fetchone():
        return failure(422, '请选择当前社团的有效部门')
    code, expiresAt = secrets.token_urlsafe(24), int(time.time()) + body.validHours * 3600
    with platform_database() as platform, write_transaction(platform):
        invitationId = platform.execute('INSERT INTO invitations(club_id,department_id,issued_by,code_hash,expires_at) VALUES(?,?,?,?,?)',
            (currentClub.get()['id'], body.departmentId, actor['id'], digest(code), expiresAt)).lastrowid
    return success({'id': invitationId, 'code': code, 'expiresAt': expiresAt, 'message': '邀请码仅显示一次，每个邀请码可供一人使用'})


@router.delete('/club-invitations/{invitationId}')
def revoke_invitation(invitationId: int, request: Request, db: Database):
    _, error = invitation_owner(db, request)
    if error is not None:
        return error
    with platform_database() as platform, write_transaction(platform):
        row = platform.execute('SELECT id FROM invitations WHERE id=? AND club_id=?', (invitationId, currentClub.get()['id'])).fetchone()
        if row is None:
            return failure(404, '邀请不存在')
        platform.execute('UPDATE invitations SET revoked_at=?,update_time=CURRENT_TIMESTAMP WHERE id=? AND consumed_by IS NULL', (int(time.time()), invitationId))
    return success()
