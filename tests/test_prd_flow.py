"""保留原有招新至换届的完整业务回归，所有数据写入临时目录。"""
import base64
import io
import os
import tempfile
import time
import unittest
from tests.loan_helpers import return_loan
import zipfile
from contextlib import closing
from unittest.mock import patch

from fastapi.testclient import TestClient
from openpyxl import Workbook

from backend.database import connect, initialize_database
from backend.main import app
from backend.services.admin_auth import bootstrap_president

def require(response, status=200):
    assert response.status_code == status, (response.status_code, response.text)
    return response.json()['data']

def run(clientFactory):
    initialize_database()
    with closing(connect()) as db:
        bootstrap_president(db, 'owner', 'integration-password')
    web = clientFactory()
    mobile = clientFactory()
    public = clientFactory()
    require(public.get('/api/health'))
    require(public.get('/api/members'), 401)
    require(web.post('/api/admin-sessions', json={'username':'owner','password':'integration-password'}))
    dept = require(web.post('/api/departments', json={'name':'运营'}))['id']
    secondDept = require(web.post('/api/departments', json={'name':'技术'}))['id']
    require(web.put('/api/clubs/current', json={'name':'社栈','achievements':['志愿活动']}))
    assert require(public.get('/api/clubs/current'))['achievements'] == ['志愿活动']
    require(web.put('/api/recruitment-forms/current', json={'fields':[{'label':'擅长领域','required':True}]}))
    apply = {'displayName':'甲','contact':'test-contact'}
    require(public.post('/api/applications', json=apply), 422)
    attach = {'name':'proof.txt','base64':base64.b64encode(b'proof').decode()}
    apply.update(answers={'擅长领域':'组织'},attachment=attach,departmentId=dept)
    code = require(public.post('/api/applications', json=apply))['lookupCode']
    row = require(web.get('/api/applications'))[0]
    require(public.get('/api/attachments/' + str(row['attachment_id'])), 401)
    assert web.get('/api/attachments/' + str(row['attachment_id'])).content == b'proof'
    base = '/api/applications/' + str(row['id'])
    screening=next(item for item in require(web.get('/api/recruitment-screenings')) if item['applicationId']==row['id'])
    require(web.put(f"/api/recruitment-screenings/{row['id']}/departments/{dept}",json={'status':'qualified','note':'人工核对组织经历','revision':screening['revision'],'materialHash':screening['materialHash'],'confirmed':True}))
    require(web.put(base, json={'status':'accepted'}))
    require(web.put(base, json={'status':'interviewed'}),409)
    assert require(public.post('/api/application-status', json={'code':code}))['status'] == 'accepted'
    memberPayload = {'displayName':'甲','departmentId':dept}
    memberId = require(web.post(base+'/members', json=memberPayload))['id']
    assert require(web.post(base+'/members', json=memberPayload))['id'] == memberId
    invite = require(web.post(f'/api/members/{memberId}/invitations'))['code']
    with patch('backend.routes.member_auth.exchange_code', return_value='wx-test'):
        token = require(mobile.post('/api/member-sessions',json={'code':'mock','invitation':invite}))['token']
    mobile.headers['Authorization'] = 'Bearer ' + token
    now = int(time.time())
    activityId = require(web.post('/api/activities',json={'title':'例会','location':'教室','startAt':now-15,
        'endAt':now+600,'checkInStart':now-15,'checkInEnd':now+300,'budgetCents':1000}))['id']
    activity = f'/api/activities/{activityId}'
    require(web.put(activity+'/decision',json={'approved':True}))
    require(web.put(activity+'/check-in-settings',json={'startAt':now-15,'endAt':now+300,'latitude':31.2,'longitude':121.5,'placeName':'教室','radiusMeters':500}))
    qr = require(web.post(activity+'/check-in-codes'))['checkInCode']
    for _ in range(2):
        require(mobile.post('/api/activities/check-ins', json={'code':qr,'latitude':31.2,'longitude':121.5,'accuracy':10}))
    assert len(require(web.get(activity+'/attendance'))) == 1
    taskId = require(web.post('/api/tasks',json={'title':'总结','requirements':'写摘要',
        'deadline':now+600,'assigneeId':memberId,'activityId':activityId}))['ids'][0]
    task = f'/api/tasks/{taskId}/status'
    assert require(mobile.get('/api/tasks'))[0]['due_soon']
    require(mobile.put(task,json={'status':'done'}),409)
    require(mobile.put(task,json={'status':'doing'}))
    require(mobile.put(task,json={'status':'review','attachment':attach}))
    require(web.put(task,json={'status':'done'}))
    assert require(web.get('/api/review-metrics'))[1]['completed_tasks'] == 1
    assert require(mobile.get('/api/notifications'))
    documentId = require(web.post('/api/documents',params={'name':'rules.txt','category':'制度','access':'admins'},
        content=b'example'))['id']
    url = f'/api/documents/{documentId}/content'
    require(web.put(f'/api/documents/{documentId}/decision', json={'approved':True}))
    require(mobile.get(url),404)
    assert web.get(url).content == b'example'
    require(web.post('/api/inventory',json={'name':'相机','quantity':1}))
    stock = require(mobile.get('/api/inventory'))[0]
    order = {'resourceId':stock['id'],'quantity':1,'purpose':'记录活动'}
    first = require(mobile.post('/api/loans', json=order))['id']
    second = require(mobile.post('/api/loans', json=order))['id']
    require(web.put(f'/api/loans/{first}/status',json={'status':'approved'}))
    require(web.put(f'/api/loans/{second}/status',json={'status':'approved'}),409)
    require(return_loan(mobile,first,web))
    require(web.put(f'/api/loans/{second}/status',json={'status':'approved'}))
    expense = require(mobile.post('/api/reimbursements',json={'amountCents':1200,'purpose':'场地',
        'activityId':activityId,'attachment':attach}))['id']
    assert require(web.get('/api/reimbursements'))[0]['over_budget']
    expenseApi = f'/api/reimbursements/{expense}/status'
    financeId = require(web.post('/api/members',json={'displayName':'财务','departmentId':dept}))['id']
    require(web.put(f'/api/members/{financeId}/manager-credentials',
        json={'username':'finance','password':'integration-password','assignment':'finance'}))
    finance = clientFactory()
    assert require(finance.post('/api/admin-sessions',json={'username':'finance','password':'integration-password'}))['specialty'] == 'finance'
    require(finance.get('/api/members'),403)
    require(finance.get('/api/loans'),403)
    assert require(finance.get('/api/reimbursements'))[0]['id'] == expense
    require(finance.put(expenseApi,json={'status':'approved'}))
    require(finance.post(expenseApi.removesuffix('/status')+'/payment',json={'confirmed':True}))
    require(web.post('/api/polls',json={'title':'下次时间','kind':'time','choices':['周一','周二'],'endsAt':now+600}))
    pollId = require(mobile.get('/api/polls'))[0]['id']
    require(mobile.post(f'/api/polls/{pollId}/votes',json={'choice':0}))
    require(mobile.post(f'/api/polls/{pollId}/votes',json={'choice':1}),409)
    with closing(connect()) as db, db:
        db.execute('UPDATE polls SET ends_at = 1 WHERE id = ?', (pollId,))
    assert require(web.get('/api/polls'))[0]['counts'] == [1,0]
    roster=Workbook()
    roster.active.append(['姓名','学号','联系方式','技能标签'])
    roster.active.append(['部长','0001',None,'组织'])
    data=io.BytesIO()
    roster.save(data)
    roster.close()
    importApi = f'/api/member-imports?departmentId={secondDept}'
    assert require(web.post(importApi,content=data.getvalue()))['count'] == 1
    require(web.post(importApi,content=data.getvalue()),409)
    managerId = next(row['id'] for row in require(web.get('/api/members')) if row['student_number']=='0001')
    require(web.put(f'/api/members/{managerId}/manager-credentials',json={'username':'manager','password':'integration-password'}))
    manager = clientFactory()
    require(manager.post('/api/admin-sessions',json={'username':'manager','password':'integration-password'}))
    require(manager.post(f'/api/members/{memberId}/invitations'),403)
    assert all(item['department_id']==secondDept for item in require(manager.get('/api/members')))
    archive = web.get('/api/club-archives/current')
    assert archive.status_code == 200
    with zipfile.ZipFile(io.BytesIO(archive.content)) as package:
        assert 'club-data.json' in package.namelist()
        assert package.read(f'documents/{documentId}.txt') == b'example'
    require(web.post('/api/club-handovers',json={'memberId':managerId,'confirmed':True}))
    require(web.get('/api/admin-sessions/current'),401)
    require(manager.get('/api/admin-sessions/current'),401)
    assert require(manager.post('/api/admin-sessions',json={'username':'manager','password':'integration-password'}))['role']=='president'
    print('原有招新、绑定、活动、任务、文件、通知及社团事务流程通过')


class PrdFlowTests(unittest.TestCase):
    def test_full_business_flow(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, {
            'STACKCLUB_DB_PATH': os.path.join(temp, 'stackclub.sqlite3'),
            'STACKCLUB_UPLOAD_DIR': os.path.join(temp, 'uploads'),
        }):
            clients = []
            def createClient():
                client = TestClient(app)
                clients.append(client)
                return client
            try:
                run(createClient)
            finally:
                for client in clients:
                    client.close()


if __name__ == '__main__':
    unittest.main()
