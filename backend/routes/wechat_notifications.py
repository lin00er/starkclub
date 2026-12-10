"""社长配置微信订阅模板；成员主动订阅。密钥不回传，发送记录仅社长可见。"""
import json,re,os
from typing import Literal
from fastapi import APIRouter,Request
from pydantic import BaseModel,Field
from .admin import Database,success,failure
from .membership import admin
from .member_auth import member_session
from ..services.knowledge import secret_cipher
from ..services.member_invitations import write_transaction
from ..club_context import legacy_wechat_setting

router=APIRouter(prefix='/api')
defaultFields={'thing1':'title','thing2':'detail','time3':'time'}


class WechatSettings(BaseModel):
    appId:str=Field(min_length=3,max_length=80)
    appSecret:str=Field(default='',max_length=500)
    templateId:str=Field(min_length=3,max_length=150)
    fields:dict[str,Literal['title','detail','time','status']]=Field(min_length=1,max_length=5)
    enabled:bool=False


@router.get('/wechat-notification-settings')
def get_settings(request:Request,db:Database):
    _,error=admin(request,db,president=True)
    if error is not None:return error
    row=db.execute('SELECT * FROM wechat_notification_settings WHERE id=1').fetchone()
    return success({'appId':row['app_id'] if row else legacy_wechat_setting('STACKCLUB_WECHAT_APP_ID'),'hasSecret':bool(row and row['app_secret']),
        'templateId':row['template_id'] if row else '','fields':json.loads(row['fields_json']) if row else defaultFields,'enabled':bool(row and row['enabled']),
        'jobs':[dict(item) for item in db.execute('SELECT j.id,j.status,j.result_note,j.create_time,n.member_id FROM wechat_message_jobs j JOIN notifications n ON n.id=j.notification_id ORDER BY j.id DESC LIMIT 100')]})


@router.put('/wechat-notification-settings')
def save_settings(body:WechatSettings,request:Request,db:Database):
    if not re.fullmatch(r'[a-zA-Z0-9_-]+',body.appId) or not re.fullmatch(r'[a-zA-Z0-9_-]+',body.templateId) or any(not re.fullmatch(r'(thing|time|date|phrase|character_string)\d+',key) for key in body.fields):
        return failure(422,'请检查AppID、模板ID和微信模板的关键词字段')
    with write_transaction(db):
        _,error=admin(request,db,president=True)
        if error is not None:return error
        prior=db.execute('SELECT * FROM wechat_notification_settings WHERE id=1').fetchone()
        priorId=prior['app_id'] if prior else legacy_wechat_setting('STACKCLUB_WECHAT_APP_ID')
        if priorId and priorId!=body.appId and db.execute('SELECT 1 FROM members WHERE wechat_open_id IS NOT NULL').fetchone():
            return failure(409,'已有成员绑定原小程序，不能直接更换AppID')
        secret=secret_cipher().encrypt(body.appSecret.strip().encode()).decode() if body.appSecret.strip() else prior['app_secret'] if prior else ''
        if not secret:
            inherited=legacy_wechat_setting('STACKCLUB_WECHAT_APP_SECRET')
            secret=secret_cipher().encrypt(inherited.encode()).decode() if inherited else ''
        if not secret:return failure(422,'首次配置请填写小程序AppSecret')
        db.execute("""INSERT INTO wechat_notification_settings(id,app_id,app_secret,template_id,fields_json,enabled) VALUES(1,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET app_id=excluded.app_id,app_secret=excluded.app_secret,template_id=excluded.template_id,fields_json=excluded.fields_json,enabled=excluded.enabled,update_time=CURRENT_TIMESTAMP""",
            (body.appId,secret,body.templateId,json.dumps(body.fields),body.enabled))
    return success()


@router.get('/wechat-subscription-options')
def subscription_options(request:Request,db:Database):
    member=member_session(request,db)
    if member is None:return failure(401,'请先登录小程序')
    row=db.execute('SELECT template_id FROM wechat_notification_settings WHERE id=1 AND enabled=1').fetchone()
    bound=bool(db.execute('SELECT wechat_open_id FROM members WHERE id=?',(member['id'],)).fetchone()[0])
    return success({'templateIds':[row['template_id']] if row else [],'bound':bound})


class Subscription(BaseModel):
    templateId:str=Field(max_length=150)
    accepted:bool


@router.post('/wechat-subscriptions')
def subscribe(body:Subscription,request:Request,db:Database):
    with write_transaction(db):
        member=member_session(request,db)
        if member is None:return failure(401,'请先登录小程序')
        row=db.execute('SELECT * FROM wechat_notification_settings WHERE id=1 AND enabled=1').fetchone()
        if row is None or body.templateId!=row['template_id']:return failure(409,'订阅模板已变化，请重新获取')
        if not db.execute('SELECT wechat_open_id FROM members WHERE id=?',(member['id'],)).fetchone()[0]:return failure(409,'请先通过微信成员登录绑定微信')
        db.execute("""INSERT INTO wechat_subscriptions(member_id,template_id,credits) VALUES(?,?,?)
            ON CONFLICT(member_id,template_id) DO UPDATE SET credits=CASE WHEN excluded.credits=0 THEN 0 ELSE MIN(credits+1,30) END,update_time=CURRENT_TIMESTAMP""",
            (member['id'],body.templateId,int(body.accepted)))
    return success({'message':'订阅结果已记录；实际发送仍以微信授权额度为准'})
