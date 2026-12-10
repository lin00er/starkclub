"""向指定本地演示库添加虚拟简历，可通过实际接口运行AI及模拟人工复核。"""
import argparse
import base64
import json
import os
import secrets
import sqlite3
import time
from datetime import datetime
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request,urlopen

from .services.admin_auth import digest


demoGroups=[
    ('演示·宣传部','必备：能独立使用Canva或Photoshop制作海报\n必备：能提供可编辑的海报源文件\n优先：有印刷交接经验',[
        ('宣传01','我独立使用Canva从空白画布完成迎新海报的排版、配色和导出，保存了可编辑源文件。暂时没有印刷交接经历。'),
        ('宣传02','我参加过海报小组，负责收集文案和图片。尚未独立设计海报，暂时无法提供可编辑源文件。'),
    ]),
    ('演示·技术部','必备：能独立使用Python清洗CSV报名数据\n必备：能处理CSV重复行和空值\n优先：有Git版本管理经验',[
        ('技术01','我独立编写Python脚本清洗报名CSV，完成重复行去重、空值补齐并导出结果。使用Git提交代码并保留修改记录。'),
        ('技术02','我目前不会Python，没有独立编写过CSV清洗脚本，只会在Excel中手动筛选表格。还没有处理重复行和空值的经历。'),
    ]),
    ('演示·策划部','必备：独立负责过至少两场活动的现场签到\n必备：能说明签到名单核验和入场记录的具体做法\n优先：有现场突发情况协调经验',[
        ('策划01','我独立负责迎新晚会和读书交流会两场活动的现场签到，逐一核验报名名单并登记入场时间。读书会停电时，我协调志愿者转移签到点并继续登记。'),
        ('策划02','我参加过几次校园活动，帮忙布置过场地，愿意学习现场签到。暂时没有可提供的签到负责记录。'),
    ]),
]


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database',type=Path,required=True)
    parser.add_argument('--run-ai',action='store_true',help='调用当前共享聊天模型，只发送虚拟资料')
    parser.add_argument('--simulate-human',action='store_true',help='为两条虚拟资料保存明确标记的模拟人工复核')
    args=parser.parse_args()
    target=args.database.resolve()
    if not target.is_file():parser.error('演示数据库不存在')
    os.environ['STACKCLUB_DB_PATH']=str(target)
    stamp=datetime.now().strftime('%Y%m%d-%H%M%S')
    db=sqlite3.connect(target);db.row_factory=sqlite3.Row
    backup=target.with_name('preview-before-resume-demo-'+stamp+'.sqlite3')
    with sqlite3.connect(backup) as saved:db.backup(saved)
    owner=db.execute("SELECT c.id FROM admin_credentials c JOIN members m ON m.id=c.id WHERE m.role='president' AND m.active=1 ORDER BY c.id LIMIT 1").fetchone()
    if owner is None:parser.error('请先初始化社长账号')
    # 仅供本次本机演示运行的短会话，结束时撤销，不创建账号或改动用户密码。
    token=secrets.token_urlsafe(32)
    with db:db.execute('INSERT INTO admin_sessions(member_id,token_hash,expires_at) VALUES(?,?,?)',(owner['id'],digest(token),int(time.time())+600))

    def api(path,body=None,method=None):
        request=Request('http://127.0.0.1:8000/api'+path,data=json.dumps(body,ensure_ascii=False).encode() if body is not None else None,
                        method=method or ('POST' if body is not None else 'GET'),headers={'Content-Type':'application/json','Cookie':'stackclub_admin='+token})
        try:
            with urlopen(request,timeout=180) as response:payload=json.load(response)
        except HTTPError as error:
            payload=json.load(error)
            raise RuntimeError(path+'：'+str(payload.get('msg','请求失败'))) from None
        if payload['code']!=0:raise RuntimeError(path+'：'+payload['msg'])
        return payload['data']

    try:
        # 确认服务与指定数据库一致，避免把测试资料写入另一套服务。
        identity=api('/admin-sessions/current')
        if identity['id']!=owner['id']:raise RuntimeError('本地服务账号与指定数据库不一致')
        groups=[]
        for name,requirements,cases in demoGroups:
            department=db.execute('SELECT id,recruitment_requirements FROM departments WHERE name=? AND archived=0',(name,)).fetchone()
            if department is None:raise RuntimeError('未找到指定演示部门：'+name)
            if not department['recruitment_requirements'].strip():
                api('/departments/'+str(department['id'])+'/recruitment-requirements',{'requirements':requirements},'PUT')
            ids=[]
            for code,text in cases:
                display='虚拟演示·'+code
                prior=db.execute('SELECT id,introduction FROM applications WHERE display_name=?',(display,)).fetchone()
                if prior and not prior['introduction'].startswith('【虚拟简历，仅供系统审阅演示】'):
                    raise RuntimeError('同名报名未标记为虚拟演示，已停止：'+display)
                if prior is None:
                    fields=api('/recruitment-forms/current')
                    answers={field['label']:'虚拟测试回答，无真实个人资料' for field in fields if field.get('required')}
                    api('/applications',{'displayName':display,'contact':'虚拟测试，无真实联系方式','introduction':'【虚拟简历，仅供系统审阅演示】'+text,
                        'departmentIds':[department['id']],'answers':answers,'attachment':{'name':display+'.txt','base64':base64.b64encode(('【虚拟测试简历】\n'+text).encode()).decode()}})
                    prior=db.execute('SELECT id FROM applications WHERE display_name=?',(display,)).fetchone()
                ids.append(prior['id'])
            groups.append({'departmentId':department['id'],'name':name,'ids':ids})
        for group in groups:
            if args.run_ai:
                api('/recruitment-screening-batches',{'departmentId':group['departmentId'],'applicationIds':group['ids']})
                print('AI审阅已保存：'+group['name'],flush=True)
        if args.simulate_human:
            samples=[(groups[0],groups[0]['ids'][0],'qualified','已核对虚拟原文中独立设计与可编辑源文件描述；优先项缺失不否决。'),
                     (groups[1],groups[1]['ids'][1],'pending','原文明确缺少Python清洗经历，暂不放行，记录为待判并等待补充作品后再次核对。')]
            rows=api('/recruitment-screenings')
            for group,itemId,status,note in samples:
                row=next(item for item in rows if item['applicationId']==itemId and item['departmentId']==group['departmentId'])
                if row['humanStatus']:continue
                api('/recruitment-screenings/'+str(itemId)+'/departments/'+str(group['departmentId']),{
                    'status':status,'note':'【模拟人工复核，仅用于虚拟资料演示】'+note,'confirmed':True,'revision':row['revision'],'materialHash':row['materialHash']},'PUT')
        allIds={itemId for group in groups for itemId in group['ids']}
        rows=[row for row in api('/recruitment-screenings') if row['applicationId'] in allIds]
        report={'synthetic':True,'createdAt':stamp,'backup':backup.name,'groups':groups,'rows':rows}
        output=target.with_name('resume-system-demo-'+stamp+'.json')
        output.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
        print(json.dumps({'departments':len(groups),'resumes':len(rows),'humanReviewed':sum(bool(row['humanStatus']) for row in rows),'report':str(output)},ensure_ascii=False))
    finally:
        with db:db.execute('DELETE FROM admin_sessions WHERE token_hash=?',(digest(token),))
        db.close()


if __name__=='__main__':main()
