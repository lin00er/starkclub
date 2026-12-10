import json
import os
import asyncio
import logging
from contextlib import asynccontextmanager
from contextlib import closing, suppress

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError

from .database import initialize_database, connect
from .services.notifications import refresh_activity_reminders
from .routes.accounts import router as accounts_router
from .routes.admin import router as admin_router
from .routes.membership import router as membership_router
from .routes.member_auth import router as member_auth_router
from .routes.work import router as work_router
from .routes.documents import router as documents_router
from .routes.office import router as office_router
from .routes.handover import router as handover_router
from .routes.attachments import router as attachments_router
from .routes.imports import router as imports_router
from .routes.roster import router as roster_router
from .routes.recruitment import router as recruitment_router
from .routes.knowledge import router as knowledge_router
from .routes.administration import router as administration_router
from .routes.retrieval import router as retrieval_router
from .routes.activity_plans import router as activity_plans_router
from .routes.admin import Database, failure
from .routes.batches import router as batches_router
from .routes.recruitment_site import router as recruitment_site_router
from .routes.loan_returns import router as loan_returns_router
from .routes.task_presets import router as task_presets_router
from .routes.check_ins import router as check_ins_router
from .routes.wechat_notifications import router as wechat_notifications_router
from .routes.preview_assets import router as preview_assets_router
from .routes.permissions import router as permissions_router
from .routes.disposal_requests import router as disposal_requests_router
from .routes.my_todos import router as my_todos_router
from .routes.maps import router as maps_router
from .routes.assistant_conversations import router as assistant_conversations_router
from .services.notifications import refresh_due_tasks
from .services.wechat_notifications import deliver_notifications
from .services.permissions import PermissionDenied
from .routes.approval_reviewers import router as approval_reviewers_router
from .routes.resume_screenings import router as resume_screenings_router
from .routes.platform import router as platform_router
from .routes.club_invitations import router as club_invitations_router
from .club_middleware import ClubScopeMiddleware
from .services.platform_accounts import PlatformError, all_clubs, use_club


@asynccontextmanager
async def lifespan(app):
    initialize_database()
    for club in all_clubs():
        if (club['directory'] / 'club.sqlite3').is_file():
            with use_club(club):
                initialize_database()
    async def remind_activities():
        def refresh():
            for club in [None, *all_clubs()]:
                try:
                    with use_club(club), closing(connect()) as db:
                        refresh_activity_reminders(db)
                        refresh_due_tasks(db)
                        deliver_notifications(db)
                except Exception:
                    logging.getLogger(__name__).warning('社团提醒生成失败，将在下次检查时重试')
        while True:
            try:
                await asyncio.to_thread(refresh)
            except Exception:
                logging.getLogger(__name__).warning('活动站内提醒生成失败，将在下次检查时重试')
            await asyncio.sleep(60)
    reminderTask = asyncio.create_task(remind_activities())
    try:
        yield
    finally:
        reminderTask.cancel()
        with suppress(asyncio.CancelledError):
            await reminderTask


app = FastAPI(title="StackClub 社栈", lifespan=lifespan)
app.add_middleware(ClubScopeMiddleware)


@app.exception_handler(PlatformError)
async def platform_error(request: Request, error: PlatformError):
    return failure(error.status, error.message)


app.include_router(platform_router)
app.include_router(club_invitations_router)


@app.exception_handler(PermissionDenied)
async def denied(request:Request,error:PermissionDenied):
    return failure(403,str(error))
app.include_router(accounts_router)
app.include_router(approval_reviewers_router)
app.include_router(resume_screenings_router)
app.include_router(admin_router)
app.include_router(assistant_conversations_router)
app.include_router(membership_router)
app.include_router(member_auth_router)
app.include_router(work_router)
app.include_router(documents_router)
app.include_router(office_router)
app.include_router(handover_router)
app.include_router(attachments_router)
app.include_router(imports_router)
app.include_router(roster_router)
app.include_router(recruitment_router)
app.include_router(knowledge_router)
app.include_router(administration_router)
app.include_router(retrieval_router)
app.include_router(activity_plans_router)
app.include_router(batches_router)
app.include_router(recruitment_site_router)
app.include_router(loan_returns_router)
app.include_router(task_presets_router)
app.include_router(check_ins_router)
app.include_router(wechat_notifications_router)
app.include_router(preview_assets_router)
app.include_router(permissions_router)
app.include_router(disposal_requests_router)
app.include_router(my_todos_router)
app.include_router(maps_router)


@app.exception_handler(RequestValidationError)
async def invalid_request(request: Request, error: RequestValidationError):
    return failure(422, "请求参数不完整或格式不正确")


@app.get("/api/health")
def health() -> dict:
    """返回 API 服务状态，无需登录。"""
    return {"code": 0, "msg": "success", "data": {"status": "ok"}}


@app.get("/api/clubs/current")
def current_club(db: Database) -> dict:
    """返回试点社团的公开介绍，无需登录。"""
    row = db.execute("SELECT name, description, achievements FROM club_settings WHERE id = 1").fetchone()
    if row:
        return {"code": 0, "msg": "success", "data": {
            "name": row["name"], "description": row["description"], "achievements": json.loads(row["achievements"]),
        }}
    return {
        "code": 0,
        "msg": "success",
        "data": {
            "name": os.getenv("STACKCLUB_CLUB_NAME", "StackClub 试点社团"),
            "description": os.getenv("STACKCLUB_CLUB_DESCRIPTION", ""),
        },
    }
