"""仅现任社长管理功能授权；保留原始角色，保存时校验范围并撤销旧会话。"""
import json
from typing import Literal
from fastapi import APIRouter,Request
from pydantic import BaseModel,Field
from .admin import Database,success,failure
from .membership import admin
from ..services.member_invitations import write_transaction
from ..services.permissions import catalog,byCode,expand_grants,profile_for,permission_source

router=APIRouter(prefix='/api')


class Grant(BaseModel):
    code:str
    scope:Literal['department','all']='department'


class PermissionInput(BaseModel):
    grants:list[Grant]=Field(default_factory=list,max_length=60)
    revision:int=Field(default=0,ge=0)
    managed:bool=True
    confirmed:bool=False
    reason:str=Field(min_length=1,max_length=1000)


@router.get('/permissions')
def permission_members(request:Request,db:Database):
    _,error=admin(request,db,president=True)
    if error is not None:return error
    rows=db.execute("""SELECT m.id,m.display_name,m.role,m.department_id,d.name AS department_name,
        EXISTS(SELECT 1 FROM member_credentials c WHERE c.id=m.id) AS has_member_account,
        EXISTS(SELECT 1 FROM admin_credentials c WHERE c.id=m.id) AS has_admin_account,
        p.revision,p.managed,p.grants_json FROM members m LEFT JOIN departments d ON d.id=m.department_id
        LEFT JOIN permission_profiles p ON p.id=m.id WHERE m.active=1 ORDER BY d.id,m.id""")
    return success({'catalog':[{'code':code,'label':label,'group':group,'globalOnly':globalOnly,'dependencies':dependencies} for code,label,group,globalOnly,dependencies in catalog],
        'members':[dict(row)|{'grants':json.loads(row['grants_json']) if row['grants_json'] else [],'grants_json':None,'permission_source':permission_source(db,row['id'],row['department_id'])} for row in rows],
        'locked':['社长身份及换届、权限分配','目录创建/删除、微信和地图密钥配置仅社长','活动删除仅真实社长/所属部门部长']})


@router.put('/permissions/{memberId}')
def save_permissions(memberId:int,body:PermissionInput,request:Request,db:Database):
    if not body.confirmed or not body.reason.strip():return failure(422,'请说明授权原因并二次确认')
    if len({item.code for item in body.grants})!=len(body.grants) or any(item.code not in byCode for item in body.grants):
        return failure(422,'权限代码无效或重复')
    with write_transaction(db):
        actor,error=admin(request,db,president=True)
        if error is not None:return error
        error=validate_target(db,memberId,body)
        if error is not None:return error
        store_permissions(db,actor,memberId,body)
    return success({'message':'权限已保存，目标账号需重新登录；原角色和成员记录未改动','effective':profile_for(db,memberId)})


def validate_target(db,memberId,body):
    target=db.execute('SELECT * FROM members WHERE id=? AND active=1',(memberId,)).fetchone()
    if target is None or target['role']=='president':return failure(409,'现任社长权限不能在此改动，请选择其他在职成员')
    prior=db.execute('SELECT * FROM permission_profiles WHERE id=?',(memberId,)).fetchone()
    if body.revision!=(prior['revision'] if prior else 0):return failure(409,'权限已变化，请刷新后重新确认')
    grants=[item.model_dump() for item in body.grants]
    if any(item['scope']=='department' for item in grants) and target['department_id'] is None:return failure(422,'无部门成员不能分配本部门范围')
    if any(byCode[item['code']][3] and item['scope']!='all' for item in grants):return failure(422,'此功能为共享或全社团功能，请明确选择全社团范围')
    if body.managed and grants and not db.execute('SELECT 1 FROM admin_credentials WHERE id=?',(memberId,)).fetchone():
        credential=db.execute('SELECT username FROM member_credentials WHERE id=?',(memberId,)).fetchone()
        if credential is None:return failure(409,'请先为全部目标成员开通账号，整批未授权')
        if db.execute('SELECT 1 FROM admin_credentials WHERE username=? AND id!=?',(credential['username'],memberId)).fetchone():return failure(409,'后台账号名称冲突，整批未授权')
    return None


def store_permissions(db,actor,memberId,body):
    prior=db.execute('SELECT * FROM permission_profiles WHERE id=?',(memberId,)).fetchone()
    grants=[item.model_dump() for item in body.grants]
    if body.managed and grants and not db.execute('SELECT 1 FROM admin_credentials WHERE id=?',(memberId,)).fetchone():
        credentials=db.execute('SELECT username,password_hash FROM member_credentials WHERE id=?',(memberId,)).fetchone()
        if credentials is None:return failure(409,'请先在成员管理开通成员账号，再分配后台功能')
        if db.execute('SELECT 1 FROM admin_credentials WHERE username=? AND id!=?',(credentials['username'],memberId)).fetchone():return failure(409,'后台账号名称冲突，请联系社长调整')
        db.execute('INSERT INTO admin_credentials(id,username,password_hash) VALUES(?,?,?)',(memberId,credentials['username'],credentials['password_hash']))
    encoded=json.dumps(grants,ensure_ascii=False)
    before=prior['grants_json'] if prior else '角色默认权限'
    db.execute("""INSERT INTO permission_profiles(id,revision,managed,grants_json,updated_by) VALUES(?,1,?,?,?)
        ON CONFLICT(id) DO UPDATE SET revision=revision+1,managed=excluded.managed,grants_json=excluded.grants_json,updated_by=excluded.updated_by,update_time=CURRENT_TIMESTAMP""",
        (memberId,int(body.managed),encoded,actor['id']))
    db.execute('INSERT INTO permission_audits(member_id,operator_id,before_json,after_json,reason) VALUES(?,?,?,?,?)',(memberId,actor['id'],before,encoded if body.managed else '恢复继承默认权限',body.reason.strip()))
    db.execute('DELETE FROM admin_sessions WHERE member_id=?',(memberId,))


class PermissionTarget(BaseModel):
    memberId:int
    revision:int=Field(ge=0)


class PermissionBatch(BaseModel):
    targets:list[PermissionTarget]=Field(min_length=1,max_length=100)
    grant:Grant
    reason:str=Field(min_length=1,max_length=1000)
    confirmed:bool=False


@router.post('/permission-batches')
def grant_batch(body:PermissionBatch,request:Request,db:Database):
    """社长将一项权限授予多位成员，保留已有自定义授权；任一冲突整批拒绝。"""
    if not body.confirmed or not body.reason.strip():return failure(422,'请说明原因并再次确认')
    if body.grant.code not in byCode or len({item.memberId for item in body.targets})!=len(body.targets):return failure(422,'权限或成员清单无效')
    with write_transaction(db):
        actor,error=admin(request,db,president=True)
        if error is not None:return error
        changes=[]
        for item in body.targets:
            prior=db.execute('SELECT * FROM permission_profiles WHERE id=?',(item.memberId,)).fetchone()
            grants=json.loads(prior['grants_json']) if prior and prior['managed'] else []
            merged={grant['code']:grant['scope'] for grant in grants}
            # 新增本部门授权不能隐式收窄既有全社团授权。
            merged[body.grant.code]='all' if merged.get(body.grant.code)=='all' else body.grant.scope
            change=PermissionInput(grants=[Grant(code=code,scope=scope) for code,scope in merged.items()],revision=item.revision,reason=body.reason,confirmed=True)
            error=validate_target(db,item.memberId,change)
            if error is not None:return error
            changes.append((item.memberId,change))
        for memberId,change in changes:store_permissions(db,actor,memberId,change)
    return success({'count':len(changes),'message':'批量授权已保存，目标账号需重新登录'})


class DefaultInput(PermissionInput):
    enabled:bool=True


@router.get('/permission-defaults')
def get_defaults(request:Request,db:Database):
    """现任社长查看全员及部门默认策略。"""
    _,error=admin(request,db,president=True)
    if error is not None:return error
    rows=[dict(row) for row in db.execute('SELECT * FROM permission_defaults')]
    for row in rows:row['grants']=json.loads(row.pop('grants_json'))
    return success({'policies':rows,'departments':[dict(row) for row in db.execute('SELECT id,name FROM departments WHERE archived=0 ORDER BY id')]})


@router.put('/permission-defaults/{scope}')
def save_default(scope:str,body:DefaultInput,request:Request,db:Database):
    """保存有版本保护的默认策略，个人自定义优先；空启用策略代表不授予功能。"""
    if scope!='global' and (not scope.isdecimal() or int(scope)<1):return failure(422,'默认权限范围无效')
    departmentId=None if scope=='global' else int(scope)
    if not body.confirmed or not body.reason.strip():return failure(422,'请说明原因并二次确认')
    grants=[item.model_dump() for item in body.grants]
    if len({item.code for item in body.grants})!=len(grants) or any(item.code not in byCode for item in body.grants):return failure(422,'权限代码无效或重复')
    if any(byCode[item.code][3] and item.scope!='all' for item in body.grants):return failure(422,'共享功能请明确选择全社团范围')
    with write_transaction(db):
        actor,error=admin(request,db,president=True)
        if error is not None:return error
        if departmentId is not None and not db.execute('SELECT 1 FROM departments WHERE id=? AND archived=0',(departmentId,)).fetchone():return failure(409,'部门不存在或已归档')
        prior=db.execute('SELECT * FROM permission_defaults WHERE department_id IS ?',(departmentId,)).fetchone()
        if body.revision!=(prior['revision'] if prior else 0):return failure(409,'默认策略已变化，请刷新重新确认')
        encoded=json.dumps(grants,ensure_ascii=False)
        if prior:
            db.execute('UPDATE permission_defaults SET enabled=?,revision=revision+1,grants_json=?,updated_by=?,update_time=CURRENT_TIMESTAMP WHERE id=?',(int(body.enabled),encoded,actor['id'],prior['id']))
        else:db.execute('INSERT INTO permission_defaults(department_id,enabled,grants_json,updated_by) VALUES(?,?,?,?)',(departmentId,int(body.enabled),encoded,actor['id']))
        before=json.dumps({'enabled':bool(prior['enabled']),'grants':json.loads(prior['grants_json'])},ensure_ascii=False) if prior else '{}'
        after=json.dumps({'enabled':body.enabled,'grants':grants},ensure_ascii=False)
        db.execute('INSERT INTO permission_default_audits(department_id,operator_id,before_json,after_json,reason) VALUES(?,?,?,?,?)',(departmentId,actor['id'],before,after,body.reason.strip()))
        # 所有受影响后台账号重新登录；真实社长和个人自定义策略保持独立。
        db.execute("""DELETE FROM admin_sessions WHERE member_id IN (SELECT m.id FROM members m
            WHERE m.role!='president' AND (? IS NULL OR m.department_id=?)
            AND NOT EXISTS(SELECT 1 FROM permission_profiles p WHERE p.id=m.id AND p.managed=1))""",(departmentId,departmentId))
    return success({'message':'默认权限已保存；继承此策略的后台账号需重新登录，个人自定义不受影响'})
