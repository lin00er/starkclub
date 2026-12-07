"""社长和部长配置个人常用分工，不修改已派发任务或其他账号的预设。"""
from typing import Literal
from fastapi import APIRouter, Request
from pydantic import BaseModel, Field
from .admin import Database, failure, success
from .membership import admin
from ..services.member_invitations import write_transaction
from ..services.task_presets import defaults

router = APIRouter(prefix='/api')


class PresetInput(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    requirements: str = Field(min_length=1, max_length=5000)
    category: str = Field(default='我的分工', min_length=1, max_length=40)
    description: str = Field(default='', max_length=200)
    icon: Literal['✦', '▧', '▣', '✓', '◎', '↗'] = '✦'
    color: Literal['violet', 'orange', 'teal', 'blue', 'pink'] = 'violet'
    enabled: bool = True
    revision: int | None = Field(default=None, ge=1)


def fields(body):
    return (body.title.strip(), body.requirements.strip(), body.category.strip(), body.description.strip(), body.icon, body.color, int(body.enabled))


@router.post('/task-preset-libraries')
def initialize_presets(request: Request, db: Database):
    """首次打开任务分配初始化个人示例；重复访问不覆盖编辑或重新创建已删除条目。"""
    with write_transaction(db):
        actor, error = admin(request, db)
        if error is not None:
            return error
        cursor = db.execute('INSERT OR IGNORE INTO task_preset_libraries(owner_id) VALUES(?)', (actor['id'],))
        if cursor.rowcount and not db.execute('SELECT 1 FROM task_presets WHERE owner_id=?', (actor['id'],)).fetchone():
            db.executemany('INSERT INTO task_presets(owner_id,title,requirements,category,description,icon,color) VALUES(?,?,?,?,?,?,?)', [(actor['id'], *item) for item in defaults])
    return success([dict(row) for row in db.execute('SELECT * FROM task_presets WHERE owner_id=? ORDER BY id', (actor['id'],))])


@router.get('/task-presets')
def list_presets(request: Request, db: Database):
    actor, error = admin(request, db)
    if error is not None:
        return error
    return success([dict(row) for row in db.execute('SELECT * FROM task_presets WHERE owner_id=? ORDER BY id', (actor['id'],))])


@router.post('/task-presets')
def create_preset(body: PresetInput, request: Request, db: Database):
    with write_transaction(db):
        actor, error = admin(request, db)
        if error is not None:
            return error
        if not all(fields(body)[:3]):
            return failure(422, '请填写分工名称、交付要求和分组')
        if db.execute('SELECT COUNT(*) FROM task_presets WHERE owner_id=?', (actor['id'],)).fetchone()[0] >= 50:
            return failure(409, '每个账号最多保存50个自定义分工')
        itemId = db.execute('INSERT INTO task_presets(owner_id,title,requirements,category,description,icon,color,enabled) VALUES(?,?,?,?,?,?,?,?)', (actor['id'], *fields(body))).lastrowid
    return success({'id': itemId})


@router.put('/task-presets/{presetId}')
def update_preset(presetId: int, body: PresetInput, request: Request, db: Database):
    with write_transaction(db):
        actor, error = admin(request, db)
        if error is not None:
            return error
        row = db.execute('SELECT * FROM task_presets WHERE id=? AND owner_id=?', (presetId, actor['id'])).fetchone()
        if row is None:
            return failure(404, '分工不存在或无权修改')
        if body.revision != row['revision']:
            return failure(409, '分工已在其他页面修改，请刷新后重试')
        if not all(fields(body)[:3]):
            return failure(422, '请填写分工名称、交付要求和分组')
        db.execute('UPDATE task_presets SET title=?,requirements=?,category=?,description=?,icon=?,color=?,enabled=?,revision=revision+1,update_time=CURRENT_TIMESTAMP WHERE id=?', (*fields(body), presetId))
    return success()


@router.delete('/task-presets/{presetId}')
def delete_preset(presetId: int, request: Request, db: Database, revision: int):
    with write_transaction(db):
        actor, error = admin(request, db)
        if error is not None:
            return error
        row = db.execute('SELECT * FROM task_presets WHERE id=? AND owner_id=?', (presetId, actor['id'])).fetchone()
        if row is None:
            return failure(404, '分工不存在或无权删除')
        if revision != row['revision']:
            return failure(409, '分工已被修改，请刷新并重新确认')
        db.execute('DELETE FROM task_presets WHERE id=?', (presetId,))
    return success()
