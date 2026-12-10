"""功能授权与请求上下文：每次请求核对当前配置，角色身份不随功能授权改写。"""
import json,re
from contextvars import ContextVar

requestCapability=ContextVar('requestCapability',default=None)
# 部门范围始终为账号所属部门；全社团范围需要社长明确选择。
catalog=[
 ('departments.manage','部门维护','工作台',True,()),
 ('members.read','成员查看','成员',False,()),
 ('members.manage','成员导入和修改','成员',False,('members.read',)),
 ('members.accounts','开通成员账号','成员',False,('members.read',)),
 ('members.delete','移除成员','成员',True,('members.read',)),
 ('recruitment.manage','报名、简历审阅和录取','招新',True,('members.read','activities.read')),
 ('recruitment.site','公开招新页配置','招新',True,()),
 ('activities.read','活动日程和详情','活动',False,()),
 ('activities.manage','创建活动','活动',False,('activities.read','members.read')),
 ('activities.approve','活动立项审批','活动',True,('activities.read',)),
 ('checkins.manage','签到设置与记录','活动',False,('activities.read','members.read')),
 ('tasks.read','任务查看','任务',False,('members.read','activities.read')),
 ('tasks.assign','任务分配及常用分工','任务',False,('tasks.read',)),
 ('tasks.review','任务验收与催办','任务',False,('tasks.read',)),
 ('plans.read','策划案查看','策划案',False,('activities.read',)),
 ('plans.upload','上传策划案新版本','策划案',False,('plans.read',)),
 ('plans.review','策划案批注、审核、AI审阅','策划案',False,('plans.read',)),
 ('plans.delete','策划案版本删除','策划案',False,('plans.read',)),
 ('documents.read','文档查看','文档',False,('activities.read','members.read')),
 ('documents.upload','文档上传、位置设置及文件夹创建','文档',False,('documents.read',)),
 ('documents.review','文档审批','文档',False,('documents.read',)),
 ('documents.delete','文件批量删除','文档',False,('documents.read',)),
 ('inventory.read','共享物资库存查看','物资',True,()),
 ('inventory.manage','物资建账及导入','物资',True,('inventory.read',)),
 ('loans.read','借还记录查看','物资',False,('inventory.read','members.read')),
 ('loans.apply','物资借用申请','物资',False,('loans.read',)),
 ('loans.review','借用审批','物资',False,('loans.read',)),
 ('returns.apply','物资归还申请','物资',False,('loans.read',)),
 ('returns.review','归还审批','物资',False,('loans.read',)),
 ('disposals.apply','物资废弃申请','物资',False,('loans.read',)),
 ('disposals.review','物资废弃审批','物资',False,('loans.read',)),
 ('expenses.apply','报销申请','报销',False,('activities.read','members.read')),
 ('expenses.read','报销历史','报销',False,()),
 ('expenses.review','报销审核（禁止自审）','报销',False,('expenses.read',)),
 ('models.manage','聊天与检索模型配置','AI',True,('documents.read',)),
 ('assistant.use','AI助手业务查询','AI',False,('activities.read',)),
 ('club.settings','社团资料与既有投票维护','工作台',True,()),
 ('archive.export','导出换届核心归档','工作台',True,()),
]
byCode={item[0]:item for item in catalog}
fixedCodes={'governance','folders.manage','wechat.manage','maps.manage','activities.delete'}


def expand_grants(grants):
    result={}
    def add(code,scope):
        entry=byCode[code]
        if entry[3]:scope='all'
        if result.get(code)=='all' or result.get(code)==scope:return
        result[code]=scope
        for dependency in entry[4]:add(dependency,scope)
    for item in grants:add(item['code'],item['scope'])
    return result


def profile_for(db,memberId):
    row=db.execute('SELECT * FROM permission_profiles WHERE id=?',(memberId,)).fetchone()
    if row is not None and row['managed']:return expand_grants(json.loads(row['grants_json']))
    member=db.execute('SELECT department_id FROM members WHERE id=?',(memberId,)).fetchone()
    if member is None:return None
    default=db.execute('''SELECT * FROM permission_defaults WHERE enabled=1 AND (department_id=? OR department_id IS NULL)
        ORDER BY department_id IS NULL LIMIT 1''',(member['department_id'],)).fetchone()
    return expand_grants(json.loads(default['grants_json'])) if default else None


def permission_source(db,memberId,departmentId):
    if db.execute('SELECT 1 FROM permission_profiles WHERE id=? AND managed=1',(memberId,)).fetchone():return '个人自定义'
    row=db.execute('SELECT department_id FROM permission_defaults WHERE enabled=1 AND (department_id=? OR department_id IS NULL) ORDER BY department_id IS NULL LIMIT 1',(departmentId,)).fetchone()
    return ('全员默认' if row['department_id'] is None else '部门默认') if row else '角色默认'


def explicit_scope(actor,code,departmentId):
    """返回None表示沿用角色规则，布尔值表示自定义授权的结果。"""
    if not department_scope_allows(actor,departmentId):return False
    profile=actor.get('permissions')
    if profile is None or actor.get('originalRole')=='president':return None
    scope=profile.get(code)
    return bool(scope and (scope=='all' or departmentId is not None and departmentId==actor.get('department_id')))


def department_scope_allows(actor,departmentId,public=False):
    """真实部长始终以当前所属部门为上限；公开资源须由调用方明确声明。"""
    if actor.get('originalRole',actor.get('role'))!='department_admin':return True
    return bool(public and departmentId is None or departmentId is not None and departmentId==actor.get('department_id'))


def effective_actor(db,actor):
    actor=dict(actor)
    permissions=profile_for(db,actor['id'])
    actor['originalRole']=actor.get('originalRole',actor['role'])
    actor['role']=actor['originalRole']
    actor['department_id']=db.execute('SELECT department_id FROM members WHERE id=?',(actor['id'],)).fetchone()[0]
    if actor['originalRole']=='department_admin':
        actor['specialty']=None
        if permissions is not None:
            permissions={code:('all' if code=='inventory.read' else 'department') for code in permissions if code in byCode and (not byCode[code][3] or code=='inventory.read')}
    actor['permissions']=permissions
    code=requestCapability.get()
    if actor['role']=='president':return actor
    if permissions is not None:
        actor['specialty']=None
        if code in fixedCodes:return actor
        if code and code in permissions:
            # 只在本次已核准的功能内复用原有全社团/本部门查询；原始角色另存，换届等入口永不使用此代入。
            actor['role']='president' if permissions[code]=='all' and actor['originalRole']!='department_admin' else 'department_admin'
    return actor


def resolve_capability(path,method):
    p=path.removeprefix('/api/')
    get=method=='GET'
    if p in ('permissions','permission-catalog','permission-batches') or p.startswith(('permissions/','permission-defaults','club-invitations')) or 'manager-credentials' in p or p in ('club-handovers','department-handovers','account-reset-targets','account-reset-codes'):return 'governance'
    if p.startswith(('account-settings','account-recoveries')):return None
    if p.startswith('wechat-notification-settings'):return 'wechat.manage'
    if p.startswith('map-settings'):return 'maps.manage'
    if p.startswith(('map-config','map-geocodes','amap-proxy')):return 'checkins.manage'
    if p=='my-todos' or p.startswith(('admin-sessions','workspace-sessions','planning-sessions','member-sessions','member-password-sessions','wechat-subscription','preview-assets','notifications')):return None
    if p=='document-folders' and method=='POST':return 'documents.upload'
    if p.startswith('document-folders') and not get:return 'folders.manage'
    if p.startswith('document-folders') or p=='document-categories':return 'documents.read'
    if p=='document-submissions':return 'documents.read'
    if p=='member-document-submissions':return 'documents.upload'
    if p=='document-deletion-batches' or (p.startswith('documents/') and method=='DELETE'):return 'documents.delete'
    if re.fullmatch(r'documents/\d+/decision',p):return 'documents.review'
    if p=='documents':return 'documents.read' if get else 'documents.upload'
    if p.startswith('documents/'):return 'documents.read' if get else 'documents.upload'
    if p.startswith(('model-settings','retrieval-settings')):return 'models.manage'
    if p=='knowledge-indexes':return 'models.manage'
    if p=='knowledge-questions':return 'assistant.use'
    if p.startswith(('assistant-conversations','assistant-preferences')):return 'assistant.use'
    if p=='recruitment-applications' and method=='POST':return None
    if p.startswith('recruitment-page') or p=='application-status' or (p=='applications' and method=='POST') or (p=='recruitment-forms/current' and get):return None
    if p.startswith(('recruitment-site','recruitment-departments','recruitment-albums','recruitment-photos')):return 'recruitment.site'
    if p.startswith(('applications','application-review-batches','recruitment-')):return 'recruitment.manage'
    if p=='department-dashboard' or p=='department-imports' or (p.startswith('departments') and not get):return 'departments.manage'
    if p=='departments' or p=='members' and get:return 'members.read'
    if p=='attendance-records' or re.fullmatch(r'activities/\d+/attendance',p):return 'checkins.manage'
    if p.startswith('member-archive') or (p.startswith('members/') and method=='DELETE' and '/invitations/' not in p):return 'members.delete'
    if p=='member-account-batches' or '/invitations' in p:return 'members.accounts'
    if p.startswith(('member-import','roster-import')) or p=='members' or p.startswith('members/'):return 'members.manage'
    if p=='activity-plans':return 'plans.read'
    if re.fullmatch(r'activities/\d+/plan-versions',p):return 'plans.read' if get else 'plans.upload'
    if p.startswith('plan-'):
        if p.endswith('/deletion'):return 'plans.delete'
        return 'plans.read' if get else 'plans.review'
    if p=='check-in-management' or p.endswith(('/check-in-codes','/check-in-settings')):return 'checkins.manage'
    if p=='activities/check-ins':return None
    if p.endswith('/deletion') and p.startswith('activities/'):return 'activities.delete'
    if p.startswith('activities/') and p.endswith('/decision'):return 'activities.approve'
    if p in ('activities','activity-batches'):return 'activities.read' if get else 'activities.manage'
    if p.startswith('tasks/') and p.endswith('/reminders'):return 'tasks.review'
    if p.startswith('tasks/') and p.endswith('/status'):return 'tasks.review'
    if p=='tasks':return 'tasks.read' if get else 'tasks.assign'
    if p.startswith('task-preset'):return 'tasks.assign'
    if p.startswith('inventory-disposal-request'):return 'disposals.apply' if method=='POST' and p=='inventory-disposal-requests' else 'loans.read'
    if p=='inventory-disposal-review-batches':return 'disposals.review'
    if p.startswith('inventory-disposals'):return 'disposals.review'
    if p=='inventory':return 'inventory.read' if get else 'inventory.manage'
    if p.startswith('inventory-'):return 'inventory.manage'
    if p=='loan-review-batches' or re.fullmatch(r'loans/\d+/status',p):return 'loans.review'
    if p=='loans':return 'loans.read' if get else 'loans.apply'
    if p=='loan-application-batches':return 'loans.apply'
    if p=='loan-return-submissions':return 'returns.apply'
    if p=='loan-return-review-batches':return 'returns.review'
    if p.startswith(('loan-returns','loan-files','loan-return-files')):return 'loans.read'
    if p in ('reimbursement-reviewer-batches',) or p.startswith('reimbursement-reviewers'):return 'governance'
    if p=='reimbursement-permissions/current':return None
    if p.startswith('reimbursement-files'):return 'expenses.read'
    if re.fullmatch(r'reimbursements/\d+/status',p):return 'expenses.review'
    if re.fullmatch(r'reimbursements/\d+/payment',p):return 'expenses.review'
    if p=='reimbursements':return 'expenses.read' if get else 'expenses.apply'
    if p=='clubs/current':return None if get else 'club.settings'
    if p=='club-archives/current':return 'archive.export'
    if p=='polls':return None if get else 'club.settings'
    if p.startswith(('attachments/','polls/')):return None
    if p=='review-metrics':return 'members.read'
    return None


class PermissionDenied(Exception):
    pass


def check_request(db,request,code):
    from .admin_auth import session_member
    try:actor=session_member(db,request.cookies.get('stackclub_admin',''))
    except PermissionError:
        from ..routes.member_auth import member_session
        member=member_session(request,db)
        if member is None or profile_for(db,member['id']) is None:return
        actor=effective_actor(db,member)
    if actor['originalRole']=='president':return
    profile=actor.get('permissions')
    if code in fixedCodes:
        if code=='activities.delete' and actor['originalRole']=='department_admin':return
        if code=='governance' and request.url.path.endswith('/department-handovers') and actor['originalRole']=='department_admin':return
        raise PermissionDenied('此操作保留社长权限或指定角色权限，不能通过功能授权代行')
    if profile is not None and code and code not in profile:
        if request.method=='POST' and re.fullmatch(r'/api/plan-versions/\d+/comments',request.url.path) and 'plans.upload' in profile:
            requestCapability.set('plans.upload')
            return
        match=re.fullmatch(r'/api/tasks/(\d+)/status',request.url.path)
        if match and db.execute('SELECT 1 FROM tasks WHERE id=? AND assignee_id=?',(int(match[1]),actor['id'])).fetchone():return
        raise PermissionDenied('当前账号未获此功能权限，请联系社长分配')
