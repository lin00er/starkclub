import json
from urllib.parse import quote

from fastapi import APIRouter, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field

from .admin import Database, failure, success
from .office import ledger_actor, any_member_actor
from ..services.reimbursement_access import expense_allowed
from .membership import admin, department_allowed, read_recruitment_fields
from .work import actor_for

router = APIRouter(prefix="/api")


class RecruitmentField(BaseModel):
    label: str = Field(min_length=1, max_length=80)
    required: bool = False


class RecruitmentForm(BaseModel):
    fields: list[RecruitmentField] = Field(max_length=20)


@router.get("/recruitment-forms/current")
def recruitment_form(db: Database):
    return success(read_recruitment_fields(db))


@router.put("/recruitment-forms/current")
def configure_recruitment_form(body: RecruitmentForm, request: Request, db: Database):
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    fields = [{"label": field.label.strip(), "required": field.required} for field in body.fields]
    names = {field["label"] for field in fields}
    if "" in names or len(names) != len(fields):
        return failure(422, "自定义字段名不能为空或重复")
    with db:
        db.execute(
            """INSERT INTO recruitment_fields(id, fields_json) VALUES (1, ?)
               ON CONFLICT(id) DO UPDATE SET fields_json = excluded.fields_json, update_time = CURRENT_TIMESTAMP""",
            (json.dumps(fields, ensure_ascii=False),),
        )
    return success()


@router.get("/attachments/{attachmentId}")
def download_attachment(attachmentId: int, request: Request, db: Database, preview: bool = False):
    row = db.execute(
        """SELECT a.*, t.assignee_id, t.creator_id, t.department_id AS task_department,
           r.member_id, r.department_id AS reimbursement_department
           FROM attachments a LEFT JOIN tasks t ON t.id = a.task_id
           LEFT JOIN reimbursements r ON r.id = a.reimbursement_id WHERE a.id = ?""", (attachmentId,),
    ).fetchone()
    if row is None:
        return failure(404, "附件不存在")
    if row["reimbursement_id"]:
        actor, error, web = any_member_actor(request, db)
    else:
        actor, error, web = actor_for(request, db)
    if error is not None:
        return error
    president = web and actor["role"] == "president"
    if row["application_id"]:
        from ..services.permissions import explicit_scope
        scope=explicit_scope(actor,'recruitment.manage',None)
        allowed=scope if scope is not None else president
    elif row["task_id"]:
        allowed = president or actor["id"] == row["assignee_id"] or (web and (
            actor["id"] == row["creator_id"] or department_allowed(db, actor, row["task_department"])
        ))
    else:
        allowed = expense_allowed(db, actor, {'member_id': row['member_id'], 'department_id': row['reimbursement_department']})
    if not allowed:
        return failure(404, "附件不存在或无权访问")
    from ..services.permissions import department_scope_allows
    if row['task_id'] and not department_scope_allows(actor,row['task_department']):return failure(404,'附件不存在或无权访问')
    if preview:
        from ..services.file_preview import preview_response
        return preview_response(row['name'], row['content_type'], row['content'])
    return Response(row["content"], media_type=row["content_type"], headers={
        "Content-Disposition": "attachment; filename*=UTF-8''" + quote(row["name"], safe=""),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
    })
