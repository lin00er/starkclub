"""本人凭据维护、绑定微信找回和现任社长签发一次性重置码。"""
import hmac,re,secrets,time
from fastapi import APIRouter,Request,Response
from pydantic import BaseModel,Field
from .admin import Database,success,failure
from .office import any_member_actor
from .membership import admin
from .member_auth import exchange_code
from ..services.admin_auth import digest,password_hash
from ..services.member_invitations import write_transaction
from ..services.platform_accounts import (linked_platform_user, platform_database, require_user,
    verify_password, encode_password, revoke_linked_sessions, platformCookie)

router=APIRouter(prefix='/api')


def limited(db,request,action,memberId=None):
    # 仅保存散列标识，不信任转发头；在业务事务前落盘，失败请求同样限速。
    subject=digest(str(memberId) if memberId is not None else (request.client.host if request.client else 'unknown'))
    with db:
        count=db.execute("SELECT COUNT(*) FROM account_security_attempts WHERE subject_hash=? AND action=? AND create_time>datetime('now','-15 minutes')",(subject,action)).fetchone()[0]
        if count>=10:return failure(429,'操作过于频繁，请15分钟后重试')
        db.execute('INSERT INTO account_security_attempts(subject_hash,action) VALUES(?,?)',(subject,action))
    return None


def credentials(db,memberId):
    return [(table,db.execute('SELECT * FROM '+table+' WHERE id=?',(memberId,)).fetchone()) for table in ('admin_credentials','member_credentials')]


def account_row(db,request,memberId):
    platformUserId=linked_platform_user(db,memberId)
    if platformUserId is not None:
        with platform_database() as platform:
            return platform.execute('SELECT * FROM users WHERE id=?',(platformUserId,)).fetchone()
    # 用实际登录入口的凭据校验，不能用其他入口旧密码代替。
    table='member_credentials' if request.headers.get('Authorization') or request.cookies.get('stackclub_planning') and not request.cookies.get('stackclub_admin') else 'admin_credentials'
    row=db.execute('SELECT * FROM '+table+' WHERE id=?',(memberId,)).fetchone()
    if row is None:
        other='member_credentials' if table=='admin_credentials' else 'admin_credentials'
        row=db.execute('SELECT * FROM '+other+' WHERE id=?',(memberId,)).fetchone()
    return row


def matches(row,password):
    salt,expected=row['password_hash'].split(':') if row else ('0'*32,'0'*128)
    return hmac.compare_digest(password_hash(password,salt),expected) and row is not None


def revoke(db,memberId):
    for table in ('admin_sessions','member_sessions'):db.execute('DELETE FROM '+table+' WHERE member_id=?',(memberId,))


def replace_password(db,memberId,password):
    salt=secrets.token_hex(16);encoded=salt+':'+password_hash(password,salt)
    for table,row in credentials(db,memberId):
        if row:db.execute('UPDATE '+table+' SET password_hash=?,update_time=CURRENT_TIMESTAMP WHERE id=?',(encoded,memberId))
    revoke(db,memberId)
    db.execute('UPDATE account_reset_tokens SET used_at=?,update_time=CURRENT_TIMESTAMP WHERE member_id=? AND used_at IS NULL',(int(time.time()),memberId))


def audit(db,memberId,action,operatorId=None,requestHash=None):
    db.execute('INSERT INTO account_security_audits(member_id,operator_id,action,request_hash) VALUES(?,?,?,?)',(memberId,operatorId,action,requestHash))


def clear_cookies(response):
    response.delete_cookie('stackclub_admin');response.delete_cookie('stackclub_planning')


class AccountChange(BaseModel):
    currentPassword:str=Field(min_length=1,max_length=256)
    username:str|None=Field(default=None,min_length=3,max_length=80)
    newPassword:str|None=Field(default=None,min_length=8,max_length=128)
    confirmPassword:str|None=Field(default=None,max_length=128)


@router.get('/account-settings')
def current_account(request:Request,db:Database):
    actor,error,_=any_member_actor(request,db)
    if error is not None:return error
    row=account_row(db,request,actor['id'])
    if linked_platform_user(db,actor['id']) is not None:
        return success({'username':row['username'],'displayName':row['display_name'],'wechatBound':False,'platformAccount':True})
    member=db.execute('SELECT display_name,wechat_open_id FROM members WHERE id=?',(actor['id'],)).fetchone()
    return success({'username':row['username'] if row else None,'displayName':member['display_name'],'wechatBound':bool(member['wechat_open_id'])})


@router.put('/account-settings')
def change_account(body:AccountChange,request:Request,response:Response,db:Database):
    actor,error,_=any_member_actor(request,db)
    if error is not None:return error
    error=limited(db,request,'change',actor['id'])
    if error is not None:return error
    if body.username is None and body.newPassword is None:return failure(422,'请填写新账号名或新密码')
    if body.newPassword is not None and (body.newPassword!=body.confirmPassword or not body.newPassword.strip()):return failure(422,'两次新密码必须一致且不能全为空白')
    username=body.username.strip() if body.username is not None else None
    if username is not None and not re.fullmatch(r'[A-Za-z0-9_\-.]{3,80}',username):return failure(422,'账号名需为3～80位字母、数字、下划线、横线或点')
    platformUserId=linked_platform_user(db,actor['id'])
    if platformUserId is not None:
        with platform_database() as platform,write_transaction(platform):
            user=require_user(platform,request)
            if user['id']!=platformUserId:return failure(403,'请使用当前成员关联的个人账号登录')
            if not verify_password(user['password_hash'],body.currentPassword):return failure(403,'当前密码不正确')
            if username and platform.execute('SELECT 1 FROM users WHERE username=? COLLATE NOCASE AND id!=?',(username,platformUserId)).fetchone():return failure(409,'该账号名已被使用')
            if username:platform.execute('UPDATE users SET username=?,update_time=CURRENT_TIMESTAMP WHERE id=?',(username,platformUserId))
            if body.newPassword is not None:platform.execute('UPDATE users SET password_hash=?,update_time=CURRENT_TIMESTAMP WHERE id=?',(encode_password(body.newPassword),platformUserId))
            ids=[row[0] for row in platform.execute('SELECT id FROM sessions WHERE user_id=?',(platformUserId,))]
            revoke_linked_sessions(platform,ids)
        clear_cookies(response)
        response.delete_cookie(platformCookie)
        return success({'message':'个人账号已更新，所有社团及设备需重新登录'})
    with write_transaction(db):
        actor,error,_=any_member_actor(request,db)
        if error is not None:return error
        row=account_row(db,request,actor['id'])
        if not matches(row,body.currentPassword):return failure(403,'当前密码不正确')
        if username:
            if any(db.execute('SELECT 1 FROM '+table+' WHERE username=? COLLATE NOCASE AND id!=?',(username,actor['id'])).fetchone() for table in ('admin_credentials','member_credentials')):return failure(409,'该账号名已被使用')
            for table,credential in credentials(db,actor['id']):
                if credential:db.execute('UPDATE '+table+' SET username=?,update_time=CURRENT_TIMESTAMP WHERE id=?',(username,actor['id']))
        if body.newPassword is not None:replace_password(db,actor['id'],body.newPassword)
        else:
            revoke(db,actor['id'])
            db.execute('UPDATE account_reset_tokens SET used_at=?,update_time=CURRENT_TIMESTAMP WHERE member_id=? AND used_at IS NULL',(int(time.time()),actor['id']))
        audit(db,actor['id'],'change_credentials',actor['id'])
    clear_cookies(response)
    return success({'message':'账号设置已更新，请使用新凭据重新登录'})


class RecoveryPassword(BaseModel):
    newPassword:str=Field(min_length=8,max_length=128)
    confirmPassword:str=Field(max_length=128)


class WechatRecovery(RecoveryPassword):
    code:str=Field(min_length=1,max_length=128)


@router.post('/account-recoveries/wechat')
def recover_wechat(body:WechatRecovery,request:Request,response:Response,db:Database):
    error=limited(db,request,'wechat-recovery')
    if error is not None:return error
    if body.newPassword!=body.confirmPassword or not body.newPassword.strip():return failure(422,'请确认两次新密码一致且不能全为空白')
    try:openId=exchange_code(body.code)
    except RuntimeError as error:return failure(503,str(error))
    except ValueError as error:return failure(403,str(error))
    with write_transaction(db):
        member=db.execute('SELECT id FROM members WHERE wechat_open_id=? AND active=1',(openId,)).fetchone()
        if member is None:return failure(403,'此微信未绑定在职成员，请联系社长核验并重置')
        if linked_platform_user(db,member['id']) is not None:return failure(409,'此成员使用平台个人账号，请通过个人账号设置修改密码')
        rows=[row for _,row in credentials(db,member['id']) if row]
        if not rows:return failure(409,'尚未开通系统账号，请联系社长')
        used=digest('wechat-recovery:'+body.code)
        if db.execute('SELECT 1 FROM account_security_audits WHERE request_hash=?',(used,)).fetchone():return failure(409,'此微信凭证已使用，请重新验证')
        audit(db,member['id'],'wechat_recovery',requestHash=used)
        replace_password(db,member['id'],body.newPassword)
    clear_cookies(response)
    return success({'username':rows[0]['username'],'memberUsername':next((row['username'] for table,row in credentials(db,rows[0]['id']) if table=='member_credentials' and row),None),'message':'密码已重设，请重新登录'})


class ResetIssue(BaseModel):
    memberId:int
    currentPassword:str=Field(min_length=1,max_length=256)
    reason:str=Field(min_length=1,max_length=1000)
    confirmed:bool=False


@router.get('/account-reset-targets')
def reset_targets(request:Request,db:Database):
    _,error=admin(request,db,president=True)
    if error is not None:return error
    return success([dict(row) for row in db.execute("""SELECT m.id,m.display_name,m.department_id,d.name AS department_name FROM members m
        LEFT JOIN departments d ON d.id=m.department_id WHERE m.active=1 AND m.role!='president'
        AND (EXISTS(SELECT 1 FROM admin_credentials WHERE id=m.id) OR EXISTS(SELECT 1 FROM member_credentials WHERE id=m.id)) ORDER BY d.id,m.id""") if linked_platform_user(db,row['id']) is None])


@router.post('/account-reset-codes')
def issue_reset(body:ResetIssue,request:Request,db:Database):
    actor,error=admin(request,db,president=True)
    if error is not None:return error
    error=limited(db,request,'issue-reset',actor['id'])
    if error is not None:return error
    if not body.confirmed or not body.reason.strip():return failure(422,'请核验身份、填写原因并二次确认')
    with write_transaction(db):
        actor,error=admin(request,db,president=True)
        if error is not None:return error
        if not matches(account_row(db,request,actor['id']),body.currentPassword):return failure(403,'社长当前密码不正确')
        target=db.execute("SELECT id FROM members WHERE id=? AND active=1 AND role!='president'",(body.memberId,)).fetchone()
        if target is None or not any(row for _,row in credentials(db,body.memberId)):return failure(409,'请选择已开通账号的其他在职成员')
        if linked_platform_user(db,body.memberId) is not None:return failure(409,'社团不能重置平台个人账号密码')
        code=secrets.token_urlsafe(24);expires=int(time.time())+900
        revoke(db,body.memberId)
        db.execute('UPDATE account_reset_tokens SET used_at=?,update_time=CURRENT_TIMESTAMP WHERE member_id=? AND used_at IS NULL',(int(time.time()),body.memberId))
        db.execute('INSERT INTO account_reset_tokens(member_id,issued_by,token_hash,expires_at,reason) VALUES(?,?,?,?,?)',(body.memberId,actor['id'],digest(code),expires,body.reason.strip()))
        audit(db,body.memberId,'issue_reset',actor['id'])
    return success({'code':code,'expiresAt':expires,'message':'重置码仅显示一次，15分钟有效，请核验身份后交给本人'})


class CodeRecovery(RecoveryPassword):
    resetCode:str=Field(min_length=1,max_length=128)


@router.post('/account-recoveries/reset-code')
def recover_code(body:CodeRecovery,request:Request,response:Response,db:Database):
    error=limited(db,request,'code-recovery')
    if error is not None:return error
    if body.newPassword!=body.confirmPassword or not body.newPassword.strip():return failure(422,'请确认两次新密码一致且不能全为空白')
    with write_transaction(db):
        row=db.execute("""SELECT t.* FROM account_reset_tokens t JOIN members m ON m.id=t.member_id WHERE t.token_hash=?
            AND t.used_at IS NULL AND t.expires_at>? AND m.active=1""",(digest(body.resetCode.strip()),int(time.time()))).fetchone()
        if row is None:return failure(403,'重置码无效、已使用或已过期')
        if linked_platform_user(db,row['member_id']) is not None:return failure(409,'社团不能重置平台个人账号密码')
        rows=[credential for _,credential in credentials(db,row['member_id']) if credential]
        if not rows:return failure(409,'账号不可用，请联系社长')
        replace_password(db,row['member_id'],body.newPassword)
        audit(db,row['member_id'],'code_recovery')
    clear_cookies(response)
    return success({'username':rows[0]['username'],'memberUsername':next((row['username'] for table,row in credentials(db,rows[0]['id']) if table=='member_credentials' and row),None),'message':'密码已重设，请重新登录'})
