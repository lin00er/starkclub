"""微信订阅消息发件队列；只向已绑定且有订阅额度的成员发送，不重发结果不明的请求。"""
import json
import os
import time
import threading
from datetime import datetime,timezone,timedelta
from urllib.parse import urlencode
from urllib.request import Request,HTTPRedirectHandler,build_opener
from .knowledge import secret_cipher
from .member_invitations import write_transaction

tokenLock=threading.Lock()
tokenCache={}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):return None


def wechat_credentials(db):
    row=db.execute('SELECT * FROM wechat_notification_settings WHERE id=1').fetchone()
    if row:
        return row['app_id'],secret_cipher().decrypt(row['app_secret'].encode()).decode()
    from ..club_context import legacy_wechat_setting
    return legacy_wechat_setting('STACKCLUB_WECHAT_APP_ID'),legacy_wechat_setting('STACKCLUB_WECHAT_APP_SECRET')


def request_json(url,payload=None):
    body=json.dumps(payload,ensure_ascii=False).encode() if payload is not None else None
    request=Request(url,data=body,headers={'Content-Type':'application/json'} if body else {})
    with build_opener(NoRedirect()).open(request,timeout=8) as response:
        return json.loads(response.read(1024*1024))


def access_token(appId,secret):
    with tokenLock:
        cached=tokenCache.get(appId)
        if cached and cached['until']>time.time() and cached['secret']==secret:return cached['token']
        result=request_json('https://api.weixin.qq.com/cgi-bin/token?'+urlencode({'grant_type':'client_credential','appid':appId,'secret':secret}))
        if not result.get('access_token'):raise ValueError('微信访问凭证获取失败')
        tokenCache[appId]={'token':result['access_token'],'secret':secret,'until':time.time()+min(int(result.get('expires_in',7200)),7200)-120}
        return result['access_token']


def enqueue_notification(db,notificationId):
    row=db.execute('SELECT * FROM wechat_notification_settings WHERE id=1 AND enabled=1').fetchone()
    if row:
        db.execute('INSERT OR IGNORE INTO wechat_message_jobs(notification_id,template_id) VALUES(?,?)',(notificationId,row['template_id']))


def template_data(settings,message):
    now=datetime.now(timezone(timedelta(hours=8)))
    values={'title':'社团事务提醒','detail':message,'time':now.strftime('%Y-%m-%d %H:%M'),'status':'请查看'}
    result={}
    for key,source in json.loads(settings['fields_json']).items():
        value=values[source]
        if key.startswith('time'):value=now.strftime('%Y-%m-%d %H:%M')
        elif key.startswith('date'):value=now.strftime('%Y-%m-%d')
        elif key.startswith('character_string'):value='StackClub'
        elif key.startswith('phrase'):value='请查看'
        else:value=value[:20]
        result[key]={'value':value}
    return result


def deliver_notifications(db):
    """每分钟运行。无配置/绑定/额度不发送；网络结果不明标记unknown，不自动重试。"""
    with write_transaction(db):
        db.execute("UPDATE wechat_message_jobs SET status='unknown',result_note='发送进程中断，结果待核实，不自动重发',update_time=CURRENT_TIMESTAMP WHERE status='sending' AND update_time<datetime('now','-5 minutes')")
        db.execute("UPDATE wechat_message_jobs SET status='skipped',result_note='消息超过24小时，未发送',update_time=CURRENT_TIMESTAMP WHERE status='pending' AND create_time<datetime('now','-1 day')")
    settings=db.execute('SELECT * FROM wechat_notification_settings WHERE id=1 AND enabled=1').fetchone()
    if settings is None:return
    jobs=db.execute("SELECT id FROM wechat_message_jobs WHERE status='pending' ORDER BY id LIMIT 30").fetchall()
    for job in jobs:
        with write_transaction(db):
            current=db.execute('SELECT * FROM wechat_notification_settings WHERE id=1 AND enabled=1').fetchone()
            if current is None:return
            row=db.execute("""SELECT j.*,n.member_id,n.message,m.wechat_open_id,m.active FROM wechat_message_jobs j
                JOIN notifications n ON n.id=j.notification_id JOIN members m ON m.id=n.member_id WHERE j.id=? AND j.status='pending'""",(job['id'],)).fetchone()
            if row is None:continue
            subscription=db.execute('SELECT * FROM wechat_subscriptions WHERE member_id=? AND template_id=?',(row['member_id'],row['template_id'])).fetchone()
            reason='配置模板已变化' if row['template_id']!=current['template_id'] else '成员已停用' if not row['active'] else '未绑定微信' if not row['wechat_open_id'] else '未授权或订阅额度不足' if not subscription or subscription['credits']<=0 else ''
            if reason:
                db.execute("UPDATE wechat_message_jobs SET status='skipped',result_note=?,update_time=CURRENT_TIMESTAMP WHERE id=?",(reason,job['id']))
                continue
            db.execute('UPDATE wechat_subscriptions SET credits=credits-1,update_time=CURRENT_TIMESTAMP WHERE id=?',(subscription['id'],))
            db.execute("UPDATE wechat_message_jobs SET status='sending',update_time=CURRENT_TIMESTAMP WHERE id=?",(job['id'],))
            settings=current
        try:
            appId,secret=wechat_credentials(db)
            token=access_token(appId,secret)
        except Exception:
            with write_transaction(db):
                db.execute("UPDATE wechat_message_jobs SET status='failed',result_note='微信访问凭证获取失败，请检查配置',update_time=CURRENT_TIMESTAMP WHERE id=?",(job['id'],))
                db.execute('UPDATE wechat_subscriptions SET credits=MIN(credits+1,30) WHERE id=?',(subscription['id'],))
            continue
        try:
            result=request_json('https://api.weixin.qq.com/cgi-bin/message/subscribe/send?access_token='+token,{
                'touser':row['wechat_open_id'],'template_id':row['template_id'],
                'page':'pages/home/index?notificationId='+str(row['notification_id']),
                'miniprogram_state':'formal','lang':'zh_CN','data':template_data(settings,row['message'])})
            code=result.get('errcode')
            state='sent' if code==0 else 'failed'
            note='微信已接受发送' if code==0 else '微信拒绝发送，错误码：'+str(code)
        except Exception:
            state,note='unknown','发送结果不明，不自动重试，请在微信核实'
        with write_transaction(db):
            db.execute('UPDATE wechat_message_jobs SET status=?,result_note=?,update_time=CURRENT_TIMESTAMP WHERE id=?',(state,note,job['id']))
            if state=='failed' and result.get('errcode')==43101:
                db.execute('UPDATE wechat_subscriptions SET credits=0 WHERE id=?',(subscription['id'],))
            elif state=='failed':
                db.execute('UPDATE wechat_subscriptions SET credits=MIN(credits+1,30) WHERE id=?',(subscription['id'],))
