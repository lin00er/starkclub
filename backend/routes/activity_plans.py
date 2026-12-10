"""活动策划案协作：不可覆盖的版本、文字定位批注、回复和修改意见附件。"""
import secrets
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Request, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from .admin import Database, cookieName, create_session, failure, success
from .member_auth import PasswordLogin, create_password_session, member_session
from .work import actor_for
from .documents import fileTypes, storage_path, sizeLimit
from ..services.admin_auth import digest, session_member
from ..services.attachments import AttachmentInput, decode_attachment
from ..services.knowledge import extract_text
from ..services.member_invitations import write_transaction
from ..services.plan_ai_review import review_plan
from ..services.notifications import notify
from ..services.approval_reviewers import assign_reviewer, selected_reviewer_allowed

router = APIRouter(prefix='/api')
planningCookie = 'stackclub_planning'
planSuffixes = {'.docx', '.pdf', '.txt', '.md'}


def planning_account(member):
    return dict(member) | {'planningOnly': True}


@router.post('/planning-sessions')
def planning_login(body: PasswordLogin, request: Request, response: Response, db: Database):
    """成员使用已发放的成员账号登录协作页，不签发管理端权限。"""
    result = create_password_session(body, db)
    if not isinstance(result, dict):
        return result
    token = result['data']['token']
    response.set_cookie(planningCookie, token, httponly=True, samesite='strict',
                        secure=request.url.scheme == 'https', max_age=8 * 3600)
    response.delete_cookie(cookieName)
    member = db.execute('SELECT id,role,department_id FROM members WHERE id=?', (result['data']['memberId'],)).fetchone()
    from ..services.platform_accounts import workspace_profile
    return success(workspace_profile(db, planning_account(member)))


@router.post('/workspace-sessions')
def workspace_login(body: PasswordLogin, request: Request, response: Response, db: Database):
    """统一账号密码登录：服务端按真实身份和当前授权签发后台或成员协作会话。"""
    result = create_session(body, request, response, db)
    if getattr(result, 'status_code', None) == 401:
        # 普通成员仍使用独立会话；不能由前端选择身份或提升后台权限。
        return planning_login(body, request, response, db)
    return result


@router.get('/workspace-sessions/current')
def workspace_session(request: Request, db: Database):
    from ..services.platform_accounts import workspace_profile
    try:
        account = session_member(db, request.cookies.get(cookieName, ''))
    except PermissionError:
        member = member_session(request, db)
        if not member:return failure(401, '请重新登录')
        account = planning_account(member)
    return success(workspace_profile(db, account))


@router.delete('/planning-sessions/current')
def planning_logout(request: Request, response: Response, db: Database):
    with db:
        db.execute('DELETE FROM member_sessions WHERE token_hash=?', (digest(request.cookies.get(planningCookie, '')),))
    response.delete_cookie(planningCookie)
    return success()


def scoped_activity(db, actor, activityId):
    """草稿也供本部门协作；社长可访问全部，跨部门及无部门成员不获隐式权限。"""
    return db.execute('''SELECT a.* FROM activities a WHERE a.deleted_at IS NULL AND a.id=? AND (?='president' OR
        (a.department_id IS NOT NULL AND a.department_id=(SELECT department_id FROM members WHERE id=?)))''',
        (activityId, actor['role'], actor['id'])).fetchone()


def reviewer(actor):
    from ..services.permissions import requestCapability
    if actor.get('permissions') is not None and actor.get('originalRole')!='president':
        code=requestCapability.get()
        return (code if code in ('plans.review','plans.delete') else 'plans.review') in actor['permissions']
    return actor['role'] in ('president', 'department_admin')


def allowed_feature(db,actor,activityId,code):
    from ..services.permissions import explicit_scope
    department=db.execute('SELECT department_id FROM activities WHERE id=?',(activityId,)).fetchone()
    result=explicit_scope(actor,code,department[0] if department else None)
    return reviewer(actor) if result is None else result


def version_for(db, actor, versionId):
    row = db.execute('''SELECT v.*,d.name,d.storage_key,d.content_type,d.deleted_at,d.approval_status,
        d.review_note,d.reviewed_by,d.reviewer_id,r.display_name AS reviewer_name,
        m.display_name AS author_name FROM activity_plan_versions v JOIN documents d ON d.id=v.document_id
        JOIN members m ON m.id=v.uploaded_by LEFT JOIN members r ON r.id=d.reviewed_by WHERE v.id=?''', (versionId,)).fetchone()
    if row is None or row['deleted_at'] or scoped_activity(db, actor, row['activity_id']) is None:
        return None
    return row


@router.get('/activity-plans')
def planning_activities(request: Request, db: Database):
    actor, error, _ = actor_for(request, db)
    if error is not None:
        return error
    rows = db.execute('''SELECT a.id,a.title,a.status,a.department_id,d.name AS department_name,
        (SELECT COUNT(*) FROM activity_plan_versions v WHERE v.activity_id=a.id) AS version_count
        FROM activities a LEFT JOIN departments d ON d.id=a.department_id WHERE a.deleted_at IS NULL AND (?='president' OR
        (a.department_id IS NOT NULL AND a.department_id=(SELECT department_id FROM members WHERE id=?))
        ) ORDER BY a.start_at DESC,a.id DESC''', (actor['role'], actor['id']))
    return success([dict(row) | {'can_review': allowed_feature(db,actor,row['id'],'plans.review')} for row in rows])


@router.get('/activities/{activityId}/plan-versions')
def plan_versions(activityId: int, request: Request, db: Database):
    actor, error, _ = actor_for(request, db)
    if error is not None:
        return error
    if scoped_activity(db, actor, activityId) is None:
        return failure(404, '活动不存在或无权访问')
    rows = db.execute('''SELECT v.id,v.version_number,v.base_version_id,v.revision_note,v.create_time,
        v.uploaded_by,m.display_name AS author_name,d.name,d.approval_status,d.deleted_at,
        (SELECT COUNT(*) FROM activity_plan_comments c WHERE c.version_id=v.id AND c.parent_id IS NULL AND c.status='open') AS open_comments
        FROM activity_plan_versions v JOIN documents d ON d.id=v.document_id JOIN members m ON m.id=v.uploaded_by
        WHERE v.activity_id=? ORDER BY v.version_number DESC''', (activityId,))
    return success([dict(row) | {'can_delete': allowed_feature(db,actor,activityId,'plans.delete') and not row['deleted_at']} for row in rows])


@router.post('/activities/{activityId}/plan-versions')
async def upload_plan_version(activityId: int, request: Request, db: Database, name: str,
                              revisionNote: str, baseVersionId: int | None = None, reviewerId:int|None=None):
    """整份新稿追加为新版本；使用基准版本防止并发上传覆盖，并归档为待审文档。"""
    actor, error, _ = actor_for(request, db)
    if error is not None:
        return error
    if scoped_activity(db, actor, activityId) is None:
        return failure(404, '活动不存在或无权上传')
    name, revisionNote = name.strip(), revisionNote.strip()
    suffix = Path(name).suffix.lower()
    if (suffix not in planSuffixes or len(name) > 180 or any(char in name for char in '/\\')
            or any(ord(char) < 32 for char in name) or not revisionNote or len(revisionNote) > 2000):
        return failure(422, '请上传 DOCX、文字 PDF、TXT 或 Markdown，并填写 1～2000 字的版本说明')
    key = secrets.token_hex(24)
    target = storage_path(key)
    target.parent.mkdir(parents=True, exist_ok=True)
    saved = False
    try:
        size = 0
        with target.open('xb') as output:
            async for chunk in request.stream():
                size += len(chunk)
                if size > sizeLimit:
                    return failure(413, '策划案超过 8 MB')
                output.write(chunk)
        try:
            text = extract_text(target, name).replace('\r\n', '\n').replace('\r', '\n')
            if not text.strip() or len(text) > 200000:
                raise ValueError('文字范围无效')
        except Exception:
            return failure(422, '无法提取策划案文字，请使用文字 PDF、DOCX、TXT 或 Markdown，正文不超过 20 万字；扫描件需先转文字')
        with write_transaction(db):
            activity = scoped_activity(db, actor, activityId)
            if activity is None:
                return failure(404, '活动不存在或无权上传')
            latest = db.execute('SELECT id,version_number FROM activity_plan_versions WHERE activity_id=? ORDER BY version_number DESC LIMIT 1', (activityId,)).fetchone()
            if baseVersionId != (latest['id'] if latest else None):
                return failure(409, '已有新的策划案版本，请刷新并以最新版本为基准重新上传')
            documentId = db.execute('''INSERT INTO documents(owner_id,activity_id,department_id,name,category,access,
                storage_key,content_type,size,approval_status) VALUES (?,?,?,?,'活动策划案','members',?,?,?,'pending')''',
                (actor['id'], activityId, activity['department_id'], name, key, fileTypes[suffix], size)).lastrowid
            versionId = db.execute('''INSERT INTO activity_plan_versions(activity_id,document_id,version_number,
                base_version_id,uploaded_by,revision_note,text_content) VALUES (?,?,?,?,?,?,?)''',
                (activityId, documentId, latest['version_number'] + 1 if latest else 1, baseVersionId, actor['id'], revisionNote, text)).lastrowid
            assign_reviewer(db,'plans',documentId,reviewerId,activity['department_id'],actor['id'])
        saved = True
        return success({'id': versionId, 'documentId': documentId, 'status': 'pending'})
    finally:
        if not saved:
            target.unlink(missing_ok=True)


@router.get('/plan-versions/{versionId}')
def plan_version(versionId: int, request: Request, db: Database):
    actor, error, _ = actor_for(request, db)
    if error is not None:
        return error
    version = version_for(db, actor, versionId)
    if version is None:
        return failure(404, '版本不存在、已删除或无权访问')
    fields = ('id','activity_id','version_number','base_version_id','document_id','revision_note','text_content','create_time','author_name','name','approval_status','review_note','reviewed_by','reviewer_name')
    comments = db.execute('''SELECT c.id,c.parent_id,c.author_id,m.display_name AS author_name,c.content,
        c.start_offset,c.end_offset,c.quote,c.status,c.resolved_by,r.display_name AS resolved_name,
        c.file_name,c.create_time,c.update_time FROM activity_plan_comments c JOIN members m ON m.id=c.author_id
        LEFT JOIN members r ON r.id=c.resolved_by WHERE c.version_id=? ORDER BY c.id''', (versionId,))
    report = db.execute('''SELECT r.id,r.report,r.prompt,r.model_name,r.create_time,m.display_name AS requested_name
        FROM plan_ai_reviews r JOIN members m ON m.id=r.requested_by WHERE version_id=? ORDER BY r.id DESC LIMIT 1''', (versionId,)).fetchone()
    return success({key: version[key] for key in fields} | {'can_review': allowed_feature(db,actor,version['activity_id'],'plans.review') and selected_reviewer_allowed(actor,version), 'comments': [dict(row) for row in comments], 'ai_review': dict(report) if report else None})


class AiReviewInput(BaseModel):
    prompt: str = Field(default='',max_length=2000)


@router.post('/plan-versions/{versionId}/ai-reviews')
def ai_review_plan(versionId: int, request: Request, db: Database, body: AiReviewInput | None = None):
    """部长和社长显式发起，只发送有权访问的当前版本，返回后再次校验身份和删除状态。"""
    actor, error, _ = actor_for(request, db)
    if error is not None:
        return error
    version = version_for(db, actor, versionId)
    if version is None or not reviewer(actor):
        return failure(403, '仅所属部门部长或社长可发起AI审阅')
    settings = db.execute('SELECT * FROM model_settings WHERE id=1').fetchone()
    if settings is None:
        return failure(409, '请社长先在AI社团助手的模型API配置中保存聊天模型')
    if len(version['text_content']) > 60000:
        return failure(422, 'AI单次审阅支持6万字以内，请拆分策划案后上传；原文预览不受影响')
    if db.execute("SELECT 1 FROM plan_ai_reviews WHERE version_id=? AND create_time>datetime('now','-1 minute')", (versionId,)).fetchone():
        return failure(429, '此版本刚完成AI审阅，请稍后重试')
    activity = scoped_activity(db, actor, version['activity_id'])
    try:
        prompt=body.prompt.strip() if body else ''
        report = review_plan(settings, activity, version, prompt)
    except Exception:
        return failure(502, 'AI审阅暂时不可用，请检查聊天模型配置后重试')
    with write_transaction(db):
        current, error, _ = actor_for(request, db)
        if error is not None:
            return error
        if current['id'] != actor['id'] or not reviewer(current) or version_for(db, current, versionId) is None:
            return failure(403, '权限或版本状态已变化，本次审阅未保存')
        itemId = db.execute('INSERT INTO plan_ai_reviews(version_id,requested_by,model_name,report,prompt) VALUES(?,?,?,?,?)',
            (versionId, actor['id'], settings['model_name'], report,prompt)).lastrowid
        notify(db,[version['uploaded_by']],f"策划案V{version['version_number']}的AI辅助审阅已完成",'activities',version['activity_id'])
    return success({'id': itemId, 'report': report})


class VersionDeletion(BaseModel):
    confirmed: bool = False
    confirmation: str
    reason: str = Field(min_length=1, max_length=1000)
    expectedStatus: Literal['pending', 'approved', 'rejected']


@router.post('/plan-versions/{versionId}/deletion')
def delete_plan_version(versionId: int, body: VersionDeletion, request: Request, db: Database):
    """部长仅本部门、社长全部；核对版本和状态，软删除并保留版本引用及审计。"""
    with write_transaction(db):
        actor, error, _ = actor_for(request, db)
        if error is not None:
            return error
        version = version_for(db, actor, versionId)
        if version is None or not reviewer(actor):
            return failure(403, '仅所属部门部长或社长可删除该版本')
        if not body.confirmed or body.confirmation != 'V' + str(version['version_number']) or not body.reason.strip():
            return failure(422, '请准确输入版本号并填写删除原因')
        if body.expectedStatus != version['approval_status']:
            return failure(409, '版本审核状态已变化，请刷新并重新确认')
        db.execute('INSERT INTO plan_version_deletions(version_id,deleted_by,reason) VALUES(?,?,?)', (versionId, actor['id'], body.reason.strip()))
        db.execute('UPDATE documents SET deleted_at=CURRENT_TIMESTAMP,update_time=CURRENT_TIMESTAMP WHERE id=?', (version['document_id'],))
        db.execute('DELETE FROM knowledge_chunks WHERE document_id=?', (version['document_id'],))
    return success()


class PlanDecision(BaseModel):
    approved: bool
    reason: str = Field(default='', max_length=2000)


@router.put('/plan-versions/{versionId}/decision')
def review_plan_version(versionId: int, body: PlanDecision, request: Request, db: Database):
    with write_transaction(db):
        actor, error, _ = actor_for(request, db)
        if error is not None:
            return error
        version = version_for(db, actor, versionId)
        if version is None or not allowed_feature(db,actor,version['activity_id'],'plans.review') or not selected_reviewer_allowed(actor,version):
            return failure(403, '仅所属部门部长或社长可审核策划案')
        if version['approval_status'] != 'pending':
            return failure(409, '版本已经审核，请刷新')
        if not body.approved and not body.reason.strip():
            return failure(422, '请填写驳回原因')
        db.execute('UPDATE documents SET approval_status=?,review_note=?,reviewed_by=?,update_time=CURRENT_TIMESTAMP WHERE id=?',
            ('approved' if body.approved else 'rejected', body.reason.strip(), actor['id'], version['document_id']))
        notify(db,[version['uploaded_by']],f"策划案V{version['version_number']}"+('审核通过' if body.approved else '已驳回：'+body.reason.strip()),'activities',version['activity_id'])
    return success()


@router.get('/plan-versions/{versionId}/content')
def plan_content(versionId: int, request: Request, db: Database, preview: bool = False):
    actor, error, _ = actor_for(request, db)
    if error is not None:
        return error
    version = version_for(db, actor, versionId)
    if version is None or not storage_path(version['storage_key']).is_file():
        return failure(404, '版本文件不存在或无权访问')
    if preview:
        from ..services.file_preview import preview_response
        return preview_response(version['name'], version['content_type'], storage_path(version['storage_key']).read_bytes())
    return FileResponse(storage_path(version['storage_key']), filename=version['name'], media_type=version['content_type'],
                        headers={'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'})


class PlanComment(BaseModel):
    content: str = Field(min_length=1, max_length=5000)
    parentId: int | None = None
    startOffset: int | None = Field(default=None, ge=0)
    endOffset: int | None = Field(default=None, ge=0)
    quote: str = Field(default='', max_length=5000)
    attachment: AttachmentInput | None = None


@router.post('/plan-versions/{versionId}/comments')
def add_plan_comment(versionId: int, body: PlanComment, request: Request, db: Database):
    actor, error, _ = actor_for(request, db)
    if error is not None:
        return error
    target, saved = None, False
    try:
        with write_transaction(db):
            version = version_for(db, actor, versionId)
            if version is None:
                return failure(404, '版本不存在或无权访问')
            if not body.content.strip():
                return failure(422, '评论内容不能为空')
            if body.parentId is None and not reviewer(actor):
                return failure(403, '仅本部门部长和社长可提出修改意见或文字批注，成员可以回复意见')
            if body.parentId is not None:
                parent = db.execute('SELECT * FROM activity_plan_comments WHERE id=? AND version_id=? AND parent_id IS NULL', (body.parentId, versionId)).fetchone()
                if parent is None:
                    return failure(422, '请回复当前版本中的一条修改意见')
                if body.startOffset is not None or body.endOffset is not None or body.quote:
                    return failure(422, '回复不能重新绑定文字位置')
            elif body.startOffset is not None or body.endOffset is not None or body.quote:
                start, end = body.startOffset, body.endOffset
                if (start is None or end is None or not 0 <= start < end <= len(version['text_content'])
                        or not body.quote.strip() or version['text_content'][start:end] != body.quote):
                    return failure(422, '选中文字与该版本内容不一致，请重新选择')
            attachment = None
            if body.attachment:
                if not reviewer(actor):
                    return failure(403, '仅本部门部长和社长可上传修改意见附件')
                try:
                    attachment = decode_attachment(body.attachment)
                except ValueError as error:
                    return failure(422, str(error))
            key = secrets.token_hex(24) if attachment else None
            if attachment:
                target = storage_path(key)
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(attachment[2])
            commentId = db.execute('''INSERT INTO activity_plan_comments(version_id,parent_id,author_id,content,
                start_offset,end_offset,quote,file_name,storage_key,content_type,size) VALUES (?,?,?,?,?,?,?,?,?,?,?)''',
                (versionId, body.parentId, actor['id'], body.content.strip(), body.startOffset, body.endOffset, body.quote,
                 attachment[0] if attachment else None, key, attachment[1] if attachment else None, len(attachment[2]) if attachment else None)).lastrowid
            recipients=[version['uploaded_by']] if body.parentId is None else [parent['author_id']]
            notify(db,[item for item in recipients if item!=actor['id']],f"策划案V{version['version_number']}有新的"+('批注意见' if body.parentId is None else '回复'),'activities',version['activity_id'])
        saved = True
        return success({'id': commentId})
    finally:
        if target and not saved:
            target.unlink(missing_ok=True)


class CommentStatus(BaseModel):
    status: Literal['open', 'resolved']


@router.put('/plan-comments/{commentId}/status')
def resolve_plan_comment(commentId: int, body: CommentStatus, request: Request, db: Database):
    actor, error, _ = actor_for(request, db)
    if error is not None:
        return error
    with write_transaction(db):
        comment = db.execute('SELECT * FROM activity_plan_comments WHERE id=? AND parent_id IS NULL', (commentId,)).fetchone()
        if comment is None or version_for(db, actor, comment['version_id']) is None or not reviewer(actor):
            return failure(403, '仅本部门部长和社长可标记意见解决状态')
        db.execute('UPDATE activity_plan_comments SET status=?,resolved_by=?,update_time=CURRENT_TIMESTAMP WHERE id=?',
                   (body.status, actor['id'] if body.status == 'resolved' else None, commentId))
        version=version_for(db,actor,comment['version_id'])
        notify(db,[version['uploaded_by']],f"策划案V{version['version_number']}批注"+('已解决' if body.status=='resolved' else '已重新打开'),'activities',version['activity_id'])
    return success()


@router.get('/plan-comments/{commentId}/content')
def comment_file(commentId: int, request: Request, db: Database, preview: bool = False):
    actor, error, _ = actor_for(request, db)
    if error is not None:
        return error
    comment = db.execute('SELECT * FROM activity_plan_comments WHERE id=?', (commentId,)).fetchone()
    if comment is None or not comment['storage_key'] or version_for(db, actor, comment['version_id']) is None:
        return failure(404, '修改意见附件不存在或无权访问')
    path = storage_path(comment['storage_key'])
    if not path.is_file():
        return failure(404, '附件内容不存在')
    if preview:
        from ..services.file_preview import preview_response
        return preview_response(comment['file_name'], comment['content_type'], path.read_bytes())
    return FileResponse(path, filename=comment['file_name'], media_type=comment['content_type'],
                        headers={'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'})
