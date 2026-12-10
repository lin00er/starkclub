import os
import secrets
from pathlib import Path

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, HTMLResponse
from pydantic import BaseModel, Field

from ..services.member_invitations import write_transaction

from .admin import Database, failure, success
from .membership import admin
from .work import actor_for
from ..services.attachments import AttachmentInput, decode_attachment
from ..services.notifications import notify
from ..services.document_library import (presetCategories, templateCategories, validate_category,
                                         writable_folder, library_folders, preview_markup)

router = APIRouter(prefix="/api")
from ..services.approval_reviewers import assign_reviewer, selected_reviewer_allowed, validate_reviewer
fileTypes = {
    ".pdf": "application/pdf", ".txt": "text/plain", ".md": "text/plain",
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
}
previewTypes = {"application/pdf", "text/plain", "image/png", "image/jpeg"}
sizeLimit = 8 * 1024 * 1024


def storage_path(key):
    return Path(os.getenv("STACKCLUB_UPLOAD_DIR", str(Path(__file__).resolve().parents[1] / "uploads"))) / key


def visible_documents(db, actor, documentId=None, category=None, reviewAccess=False):
    """列表、预览和下载共用角色及部门规则。"""
    return db.execute(
        """SELECT d.*, COALESCE(a.department_id,d.department_id) AS scope_department,
           uploader.display_name AS owner_name, scope.name AS department_name
           FROM documents d LEFT JOIN activities a ON a.id = d.activity_id
           LEFT JOIN members uploader ON uploader.id=d.owner_id
           LEFT JOIN departments scope ON scope.id=COALESCE(a.department_id,d.department_id)
           WHERE (d.access = 'members' OR ? IN ('president','department_admin'))
             AND (COALESCE(a.department_id,d.department_id) IS NULL OR ? = 'president' OR COALESCE(a.department_id,d.department_id) =
                  (SELECT department_id FROM members WHERE id = ?))
             AND (? IS NULL OR d.id = ?) AND (? IS NULL OR d.category = ?)
             AND (?=0 OR COALESCE(a.department_id,d.department_id) IS NOT NULL OR (d.access='members' AND d.approval_status='approved'))
             AND d.deleted_at IS NULL AND (d.approval_status = 'approved' OR (? = 1 AND
                 (d.owner_id = ? OR ? = 'president' OR (? = 'department_admin' AND
                   COALESCE(a.department_id,d.department_id) = (SELECT department_id FROM members WHERE id=?)))))
             AND NOT EXISTS (SELECT 1 FROM activity_plan_versions pv WHERE pv.document_id=d.id AND EXISTS (
                 SELECT 1 FROM activity_plan_versions nv JOIN documents nd ON nd.id=nv.document_id
                 WHERE nv.activity_id=pv.activity_id AND nv.version_number>pv.version_number
                   AND nd.approval_status='approved' AND nd.deleted_at IS NULL))
             ORDER BY d.category, d.id DESC""",
        (actor["role"], actor["role"], actor["id"], documentId, documentId, category, category,actor.get('originalRole',actor['role'])=='department_admin',
         reviewAccess, actor['id'], actor['role'], actor['role'], actor['id']),
    )


@router.get("/documents")
def list_documents(request: Request, db: Database, category: str | None = None):
    actor, error, _ = actor_for(request, db)
    if error is not None:
        return error
    fields = ("id", "owner_id", "activity_id", "name", "category", "access",
              "content_type", "size", "create_time", "department_id", "folder_id", "is_template", 'approval_status')
    return success([{key: row[key] for key in fields} | {'department_id': row['scope_department']} for row in visible_documents(db, actor, category=category)])


def document_manage_allowed(db, actor, document,capability=None):
    from ..services.permissions import explicit_scope,requestCapability
    code=capability or requestCapability.get()
    if code not in ('documents.review','documents.delete'):code='documents.review'
    if code=='documents.review' and not selected_reviewer_allowed(actor,document):return False
    result=explicit_scope(actor,code,document['scope_department'])
    if result is not None:return result
    scope = document['scope_department']
    ownDepartment = db.execute('SELECT department_id FROM members WHERE id=?', (actor['id'],)).fetchone()[0]
    return actor['role'] == 'president' or (actor['role'] == 'department_admin' and scope is not None and ownDepartment == scope)


@router.get('/document-submissions')
def document_submissions(request: Request, db: Database):
    actor, error = admin(request, db)
    if error is not None:
        return error
    fields = ('id','name','category','folder_id','approval_status','review_note','owner_id','owner_name','department_name','is_template','create_time','access','activity_id','scope_department')
    return success([{key: row[key] for key in fields} | {'can_review': document_manage_allowed(db, actor, row,'documents.review'),
                    'can_delete': document_manage_allowed(db, actor, row,'documents.delete'),
                    'is_plan_version': bool(db.execute('SELECT 1 FROM activity_plan_versions WHERE document_id=?', (row['id'],)).fetchone())} for row in visible_documents(db, actor, reviewAccess=True)])


class DocumentDecision(BaseModel):
    approved: bool
    reason: str = Field(default='', max_length=2000)


class DocumentDeletionBatch(BaseModel):
    documentIds: list[int] = Field(min_length=1, max_length=100)
    confirmed: bool = False


@router.post('/document-deletion-batches')
def delete_documents(body: DocumentDeletionBatch, request: Request, db: Database):
    """按选中文件整批软删除，每个文件再次校验部门权限和版本保护。"""
    if not body.confirmed:
        return failure(422, '请先确认要删除的文件清单')
    ids = list(dict.fromkeys(body.documentIds))
    with write_transaction(db):
        actor, error = admin(request, db)
        if error is not None:
            return error
        rows = [visible_documents(db, actor, itemId, reviewAccess=True).fetchone() for itemId in ids]
        if any(row is None or not document_manage_allowed(db, actor, row) for row in rows):
            return failure(403, '部分文件不存在或无权删除，整批未处理')
        if any(db.execute('SELECT 1 FROM activity_plan_versions WHERE document_id=?', (itemId,)).fetchone() for itemId in ids):
            return failure(409, '包含策划案版本，请到策划案上传与预览页单独核对删除；整批未处理')
        db.executemany('UPDATE documents SET deleted_at=CURRENT_TIMESTAMP,reviewed_by=?,update_time=CURRENT_TIMESTAMP WHERE id=?', [(actor['id'], itemId) for itemId in ids])
        db.executemany('DELETE FROM knowledge_chunks WHERE document_id=?', [(itemId,) for itemId in ids])
    return success({'count': len(ids)})


@router.put('/documents/{documentId}/decision')
def review_document(documentId: int, body: DocumentDecision, request: Request, db: Database):
    actor, error = admin(request, db)
    if error is not None:
        return error
    with write_transaction(db):
        document = visible_documents(db, actor, documentId, reviewAccess=True).fetchone()
        if document is None or not document_manage_allowed(db, actor, document):
            return failure(403, '无权审批该文档')
        if db.execute('SELECT 1 FROM activity_plan_versions WHERE document_id=?',(documentId,)).fetchone():
            return failure(409,'策划案版本请到策划案批注与审核页处理')
        if document['approval_status'] != 'pending':
            return failure(409, '文档不在待审批状态')
        if not body.approved and not body.reason.strip():
            return failure(422, '请填写驳回理由')
        db.execute('UPDATE documents SET approval_status=?,review_note=?,reviewed_by=?,update_time=CURRENT_TIMESTAMP WHERE id=?',
                   ('approved' if body.approved else 'rejected', body.reason.strip(), actor['id'], documentId))
        notify(db,[document['owner_id']],f"文档「{document['name']}」"+('审核通过' if body.approved else '已驳回：'+body.reason.strip()),'activities' if document['activity_id'] else None,document['activity_id'])
    return success()


@router.delete('/documents/{documentId}')
def delete_document(documentId: int, request: Request, db: Database):
    """部长删除本部门、社长删除全部；软删除保留文件并立即撤出检索与下载。"""
    actor, error = admin(request, db)
    if error is not None:
        return error
    with write_transaction(db):
        document = visible_documents(db, actor, documentId, reviewAccess=True).fetchone()
        if document is None or not document_manage_allowed(db, actor, document):
            return failure(403, '仅社长或所属部门部长可删除此文件')
        if db.execute('SELECT 1 FROM activity_plan_versions WHERE document_id=?', (documentId,)).fetchone():
            return failure(409, '策划案版本请在策划案上传与预览页核对版本号后删除')
        db.execute('UPDATE documents SET deleted_at=CURRENT_TIMESTAMP,reviewed_by=?,update_time=CURRENT_TIMESTAMP WHERE id=?', (actor['id'], documentId))
        db.execute('DELETE FROM knowledge_chunks WHERE document_id=?', (documentId,))
    return success()


@router.get('/document-categories')
def document_categories(request: Request, db: Database):
    actor, error, _ = actor_for(request, db)
    if error is not None:
        return error
    documents = list(visible_documents(db, actor))
    folders = library_folders(db, actor, documents)
    names = list(presetCategories) + sorted(({row['category'] for row in documents} | {row['category'] for row in folders}) - set(presetCategories))
    return success([{'name': name, 'preset': name in presetCategories,
                     'files': sum(row['category'] == name and not row['is_template'] for row in documents),
                     'templates': sum(row['category'] == name and bool(row['is_template']) for row in documents),
                     'supportsTemplates': name in templateCategories} for name in names])


@router.get('/document-folders')
def list_document_folders(request: Request, db: Database):
    actor, error, _ = actor_for(request, db)
    if error is not None:
        return error
    return success(library_folders(db, actor, list(visible_documents(db, actor, reviewAccess=True))))


class FolderInput(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    category: str = Field(min_length=1, max_length=80)
    parentId: int | None = None


@router.post('/document-folders')
def create_document_folder(body: FolderInput, request: Request, db: Database):
    """电脑端上传权限可新建本人目录，父目录继续校验上传范围；不授予文件读取权。"""
    name, category = body.name.strip(), body.category.strip()
    if not validate_category(category) or not name or any(char in name for char in '/\\') or any(ord(char) < 32 for char in name):
        return failure(422, '请填写有效的文件夹名称和类别，其他类别需填写具体名称')
    with write_transaction(db):
        actor, error = admin(request, db)
        if error is not None:
            return error
        profile = actor.get('permissions')
        if actor.get('originalRole', actor['role']) != 'president' and profile is not None and not profile.get('documents.upload'):
            return failure(403, '当前账号未获文档上传及文件夹创建权限')
        if body.parentId is not None and not writable_folder(db, actor, body.parentId, category):
            return failure(403, '父文件夹不存在、类别不符或无权创建子文件夹')
        parentId, depth = body.parentId, 0
        while parentId is not None:
            depth += 1
            row = db.execute('SELECT parent_id FROM document_folders WHERE id = ?', (parentId,)).fetchone()
            if depth >= 10 or row is None:
                return failure(422, '文件夹最多支持 10 层')
            parentId = row['parent_id']
        if db.execute('SELECT 1 FROM document_folders WHERE category = ? AND parent_id IS ? AND name = ? AND owner_id = ? AND deleted_at IS NULL',
                      (category, body.parentId, name, actor['id'])).fetchone():
            return failure(409, '当前目录中已有同名文件夹')
        folderId = db.execute('INSERT INTO document_folders(owner_id, parent_id, category, name) VALUES (?, ?, ?, ?)',
                              (actor['id'], body.parentId, category, name)).lastrowid
    return success({'id': folderId})


class FolderDeletion(BaseModel):
    name: str
    confirmed: bool = False


@router.post('/document-folders/{folderId}/deletion')
def delete_folder(folderId: int, body: FolderDeletion, request: Request, db: Database):
    """社长核对名称后软删除空目录，不递归删除文件或子目录。"""
    with write_transaction(db):
        _, error = admin(request, db, president=True)
        if error is not None:
            return error
        folder = db.execute('SELECT * FROM document_folders WHERE id=? AND deleted_at IS NULL', (folderId,)).fetchone()
        if folder is None:
            return failure(404, '目录不存在或已删除')
        if not body.confirmed or body.name != folder['name']:
            return failure(422, '请核对目录名称并二次确认')
        if db.execute('SELECT 1 FROM document_folders WHERE parent_id=? AND deleted_at IS NULL', (folderId,)).fetchone() or db.execute('SELECT 1 FROM documents WHERE folder_id=? AND deleted_at IS NULL', (folderId,)).fetchone():
            return failure(409, '仅可删除空目录，请先移走或处理目录内文件及子目录')
        db.execute('UPDATE document_folders SET deleted_at=CURRENT_TIMESTAMP,update_time=CURRENT_TIMESTAMP WHERE id=?', (folderId,))
    return success()


class MemberDocumentSubmission(BaseModel):
    """成员提交待审资料，不接受部门、模板、活动或可见范围等管理选项。"""
    model_config = {'extra': 'forbid'}
    category: str = Field(min_length=1, max_length=80)
    reviewerId: int = Field(gt=0)
    attachment: AttachmentInput


@router.post('/member-document-submissions')
def submit_member_document(body: MemberDocumentSubmission, request: Request, db: Database):
    """有效成员上传本人部门待审资料；审核与发布仍由文档审批接口处理。"""
    from .office import any_member_actor
    key, saved = secrets.token_hex(24), False
    target = storage_path(key)
    try:
        with write_transaction(db):
            actor, error, _ = any_member_actor(request, db)
            if error is not None:
                return error
            department = db.execute('SELECT department_id FROM members WHERE id=? AND active=1', (actor['id'],)).fetchone()
            departmentId = department['department_id'] if department else None
            if departmentId is None or not db.execute('SELECT 1 FROM departments WHERE id=? AND archived=0', (departmentId,)).fetchone():
                return failure(422, '请联系管理员设置有效的所属部门后上传资料')
            category = body.category.strip()
            if not validate_category(category):
                return failure(422, '请填写有效资料分类，其他类别需填写具体名称')
            try:
                name, contentType, content = decode_attachment(body.attachment)
            except ValueError as error:
                return failure(422, str(error))
            if len(content) > 3 * 1024 * 1024:
                return failure(413, '资料不能超过3 MB')
            validate_reviewer(db, 'documents', body.reviewerId, departmentId, actor['id'])
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)
            documentId = db.execute("""INSERT INTO documents
                (owner_id,name,category,access,storage_key,content_type,size,department_id,approval_status,is_template)
                VALUES (?,?,?,'members',?,?,?,?,'pending',0)""",
                (actor['id'], name, category, key, contentType, len(content), departmentId)).lastrowid
            assign_reviewer(db, 'documents', documentId, body.reviewerId, departmentId, actor['id'])
        saved = True
        return success({'id': documentId, 'status': 'pending'})
    finally:
        if not saved:
            target.unlink(missing_ok=True)


@router.post("/documents")
async def upload_document(request: Request, db: Database, name: str, category: str, access: str,
                          activityId: int | None = None, folderId: int | None = None, isTemplate: bool = False,
                          departmentId: int | None = None, reviewerId:int|None=None):
    actor, error = admin(request, db)
    if error is not None:
        return error
    name, category = name.strip(), category.strip()
    contentType = fileTypes.get(Path(name).suffix.lower())
    if not name or len(name) > 180 or "/" in name or "\\" in name or not contentType or any(ord(char) < 32 for char in name):
        return failure(422, "文件名或文件格式不受支持")
    if not validate_category(category) or access not in ("members", "admins"):
        return failure(422, "请检查分类与可见范围")
    if isTemplate and (category not in templateCategories or Path(name).suffix.lower() in ('.png', '.jpg', '.jpeg')):
        return failure(422, '仅会议记录和活动策划案支持上传文档模板')
    if folderId is not None and not writable_folder(db, actor, folderId, category):
        return failure(403, '文件夹不存在、类别不符或无权上传')
    ownDepartment = db.execute('SELECT department_id FROM members WHERE id=?', (actor['id'],)).fetchone()[0]
    if actor['role'] != 'president' and departmentId is not None and departmentId != ownDepartment:
        return failure(403, '无权上传其他部门文件')
    scopeDepartment = departmentId if actor['role'] == 'president' else ownDepartment
    if scopeDepartment is not None and not db.execute('SELECT 1 FROM departments WHERE id=?', (scopeDepartment,)).fetchone():
        return failure(422, '部门不存在')
    if activityId is not None:
        activity = db.execute("SELECT organizer_id, department_id FROM activities WHERE id = ?", (activityId,)).fetchone()
        if activity is None or (
            actor["role"] != "president" and actor["id"] != activity["organizer_id"]
        ):
            return failure(403, "无权归档该活动")
        scopeDepartment = activity['department_id']
    validate_reviewer(db,'documents',reviewerId,scopeDepartment,actor['id'])
    key = secrets.token_hex(24)
    target = storage_path(key)
    target.parent.mkdir(parents=True, exist_ok=True)
    saved = False
    try:
        size = 0
        with target.open("xb") as output:
            async for chunk in request.stream():
                size += len(chunk)
                if size > sizeLimit:
                    return failure(413, "文件超过 8 MB")
                output.write(chunk)
        if not size:
            return failure(422, "文件不能为空")
        with db:
            documentId = db.execute(
                """INSERT INTO documents (owner_id, name, category, access, storage_key,
                   content_type, size, activity_id, folder_id, is_template, department_id, approval_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')""",
                (actor["id"], name, category, access, key, contentType, size, activityId, folderId, isTemplate, scopeDepartment),
            ).lastrowid
            assign_reviewer(db,'documents',documentId,reviewerId,scopeDepartment,actor['id'])
        saved = True
        return success({"id": documentId, 'status': 'pending'})
    finally:
        if not saved:
            target.unlink(missing_ok=True)


class DocumentMetadata(BaseModel):
    category: str = Field(min_length=1, max_length=80)
    access: str
    folderId: int | None = None
    isTemplate: bool | None = None


@router.put("/documents/{documentId}")
def update_document(documentId: int, body: DocumentMetadata, request: Request, db: Database):
    actor, error = admin(request, db)
    if error is not None:
        return error
    category = body.category.strip()
    if not validate_category(category) or body.access not in ("members", "admins"):
        return failure(422, "请检查分类与可见范围")
    with write_transaction(db):
        row = visible_documents(db, actor, documentId, reviewAccess=True).fetchone()
        if row is None or (actor["role"] != "president" and actor["id"] != row["owner_id"]):
            return failure(404, "文件不存在或无权修改")
        if db.execute('SELECT 1 FROM activity_plan_versions WHERE document_id=?', (documentId,)).fetchone():
            return failure(409, '策划案版本的内容和分类保留原样，请在策划案与批注页上传新版本')
        folderId = body.folderId if 'folderId' in body.model_fields_set else (row['folder_id'] if category == row['category'] else None)
        isTemplate = body.isTemplate if body.isTemplate is not None else row['is_template']
        if isTemplate and category not in templateCategories:
            return failure(422, '模板只能属于会议记录或活动策划案')
        if folderId is not None and not writable_folder(db, actor, folderId, category):
            return failure(403, '文件夹不存在、类别不符或无权移动')
        db.execute(
            """UPDATE documents SET category = ?, access = ?, folder_id = ?, is_template = ?, update_time = CURRENT_TIMESTAMP
               WHERE id = ?""", (category, body.access, folderId, isTemplate, documentId),
        )
        if isTemplate:
            db.execute('DELETE FROM knowledge_chunks WHERE document_id = ?', (documentId,))
        db.execute("UPDATE documents SET approval_status='pending',review_note='',reviewed_by=NULL WHERE id=?", (documentId,))
        db.execute('DELETE FROM knowledge_chunks WHERE document_id=?', (documentId,))
    return success()


@router.get("/documents/{documentId}/content")
def download_document(documentId: int, request: Request, db: Database, preview: bool = False):
    actor, error, _ = actor_for(request, db)
    if error is not None:
        return error
    document = visible_documents(db, actor, documentId, reviewAccess=True).fetchone()
    if document is None:
        return failure(404, "文件不存在或无权访问")
    target = storage_path(document["storage_key"])
    if not target.is_file():
        return failure(404, "文件内容不存在")
    inline = preview and document["content_type"] in previewTypes
    return FileResponse(
        target, media_type=document["content_type"], filename=document["name"],
        content_disposition_type="inline" if inline else "attachment",
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )


@router.get('/documents/{documentId}/preview')
def preview_document(documentId: int, request: Request, db: Database):
    """与下载复用鉴权；PDF/图片原生打开，其他格式返回无脚本的文字或表格预览。"""
    actor, error, _ = actor_for(request, db)
    if error is not None:
        return error
    document = visible_documents(db, actor, documentId, reviewAccess=True).fetchone()
    if document is None:
        return failure(404, '文件不存在或无权访问')
    target = storage_path(document['storage_key'])
    if not target.is_file():
        return failure(404, '文件内容不存在')
    if document['content_type'] in ('application/pdf', 'image/png', 'image/jpeg'):
        return download_document(documentId, request, db, preview=True)
    if document['name'].lower().endswith('.docx'):
        from ..services.file_preview import preview_response
        return preview_response(document['name'],document['content_type'],target.read_bytes())
    try:
        content = preview_markup(target, document['name'])
    except Exception:
        return failure(422, '无法预览该文件，请下载原文件查看')
    return HTMLResponse(content, headers={'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'; sandbox"})
