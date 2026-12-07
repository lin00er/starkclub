"""使用临时 SQLite 和文件目录验证 MVP 权限、账号及状态流，不启动网络服务。"""
import base64
import io
import json
import os
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from unittest.mock import patch
from urllib.error import URLError

from fastapi.testclient import TestClient
from openpyxl import Workbook

from backend.database import connect, initialize_database
from backend.main import app
from backend.routes.member_auth import issue_session
from backend.services.admin_auth import bootstrap_president


def confirm_resume(test,applicationId,departmentId):
    """旧业务流程夹具先走人工简历审查；未选部门的历史测试资料显式补齐归属。"""
    with closing(connect()) as db,db:
        row=db.execute('SELECT department_id FROM applications WHERE id=?',(applicationId,)).fetchone()
        if row[0] is None and not db.execute('SELECT 1 FROM application_departments WHERE application_id=?',(applicationId,)).fetchone():
            db.execute('UPDATE applications SET department_id=? WHERE id=?',(departmentId,applicationId))
    record=next(item for item in test.ok(test.owner.get('/api/recruitment-screenings')) if item['applicationId']==applicationId and item['departmentId']==departmentId)
    test.ok(test.owner.put(f'/api/recruitment-screenings/{applicationId}/departments/{departmentId}',json={
        'status':'qualified','note':'人工核对演示资料与岗位要求','revision':record['revision'],'materialHash':record['materialHash'],'confirmed':True}))


class RegressionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.env = patch.dict(os.environ, {
            'STACKCLUB_DB_PATH': os.path.join(self.temp.name, 'test.sqlite3'),
            'STACKCLUB_UPLOAD_DIR': os.path.join(self.temp.name, 'uploads'),
            'STACKCLUB_RECRUITMENT_MODEL_URL': '', 'STACKCLUB_RECRUITMENT_MODEL': '',
        })
        self.env.start()
        self.addCleanup(self.env.stop)
        initialize_database()
        self.owner = self.client()
        self.guest = self.client()
        with closing(connect()) as db:
            bootstrap_president(db, 'owner', 'integration-password')
        self.ok(self.owner.post('/api/admin-sessions', json={'username': 'owner', 'password': 'integration-password'}))
        self.departments = [self.ok(self.owner.post('/api/departments', json={'name': name}))['id'] for name in ('技术', '运营')]
        self.memberIds = [self.member('成员甲', self.departments[0]), self.member('成员乙', self.departments[1])]
        self.mobile = [self.member_client(memberId) for memberId in self.memberIds]
        self.managers = []
        for index, departmentId in enumerate(self.departments):
            memberId = self.member(f'部长{index}', departmentId)
            username = f'manager{index}'
            self.ok(self.owner.put(f'/api/members/{memberId}/manager-credentials', json={
                'username': username, 'password': 'integration-password',
            }))
            manager = self.client()
            self.ok(manager.post('/api/admin-sessions', json={'username': username, 'password': 'integration-password'}))
            self.managers.append(manager)

    def client(self):
        client = TestClient(app)
        self.addCleanup(client.close)
        return client

    def member(self, name, departmentId, **extra):
        return self.ok(self.owner.post('/api/members', json={'displayName': name, 'departmentId': departmentId, **extra}))['id']

    def member_client(self, memberId):
        client = self.client()
        with closing(connect()) as db:
            token = issue_session(db, memberId)['data']['token']
        client.headers['Authorization'] = 'Bearer ' + token
        return client

    def ok(self, response, status=200):
        self.assertEqual(response.status_code, status, response.text)
        result = response.json()
        self.assertEqual(result['code'], 0 if status == 200 else status)
        return result['data']

    def workbook(self, rows, header=('id', '姓名', '学院', '专业', '所处部门', '部门职责')):
        workbook = Workbook()
        workbook.active.append(list(header))
        for row in rows:
            workbook.active.append(list(row))
        output = io.BytesIO()
        workbook.save(output)
        workbook.close()
        return output.getvalue()

    def activity(self, departmentId=None):
        now = int(time.time())
        activityId = self.ok(self.owner.post('/api/activities', json={
            'title': '部门例会', 'location': '教室', 'startAt': now - 10, 'endAt': now + 600,
            'checkInStart': now - 10, 'checkInEnd': now + 300, 'departmentId': departmentId,
        }))['id']
        self.ok(self.owner.put(f'/api/activities/{activityId}/decision', json={'approved': True}))
        return activityId

    def task(self, deadline=None):
        return self.ok(self.owner.post('/api/tasks', json={
            'title': '整理资料', 'requirements': '提交说明', 'deadline': deadline or int(time.time()) + 3600,
            'assigneeId': self.memberIds[0],
        }))['ids'][0]

    def application(self):
        content = base64.b64encode('有摄影和活动策划经验'.encode()).decode()
        self.ok(self.guest.post('/api/applications', json={
            'displayName': '申请者', 'contact': 'test', 'introduction': '喜欢摄影',
            'attachment': {'name': 'resume.txt', 'base64': content},
        }))
        return self.ok(self.owner.get('/api/applications'))[0]['id']

    def test_document_visibility_matrix(self):
        """同部门成员可列出并下载，跨部门不可访问，仅管理员文档继续隔离。"""
        activityId = self.activity(self.departments[0])
        docs = []
        for access, linked in [('members', activityId), ('admins', activityId), ('members', None)]:
            params = {'name': '说明.txt', 'category': '制度', 'access': access}
            if linked:
                params['activityId'] = linked
            docs.append(self.ok(self.owner.post('/api/documents', params=params, content=b'example'))['id'])
            self.ok(self.owner.put(f'/api/documents/{docs[-1]}/decision', json={'approved': True}))
        cases = [(self.owner, docs), (self.managers[0], docs), (self.managers[1], [docs[2]]),
                 (self.mobile[0], [docs[0], docs[2]]), (self.mobile[1], [docs[2]])]
        for client, allowed in cases:
            with self.subTest(allowed=allowed, authorization=bool(client.headers.get('Authorization'))):
                rows = self.ok(client.get('/api/documents'))
                self.assertEqual({row['id'] for row in rows}, set(allowed))
                self.assertTrue(all('storage_key' not in row for row in rows))
                for documentId in docs:
                    for preview in (False, True):
                        response = client.get(f'/api/documents/{documentId}/content', params={'preview': str(preview).lower()})
                        self.assertEqual(response.status_code, 200 if documentId in allowed else 404)
        self.ok(self.guest.get('/api/documents'), 401)

    def test_old_database_adds_context_without_losing_legacy_notifications(self):
        with closing(connect()) as db, db:
            db.execute('DROP TABLE notification_context')
            notificationId = db.execute("INSERT INTO notifications(member_id, message) VALUES (?, ?)",
                                       (self.memberIds[0], '历史通知')).lastrowid
        initialize_database()
        initialize_database()
        rows = self.ok(self.mobile[0].get('/api/notifications'))
        old = next(item for item in rows if item['id'] == notificationId)
        self.assertEqual(old['message'], '历史通知')
        self.assertIsNone(old['target_type'])

    def test_roster_import_accounts_and_no_password_replay(self):
        payload = self.workbook([['00001', '新成员', '计算机学院', '软件', '技术', '干事']])
        response = self.owner.post('/api/roster-imports?createAccounts=true', content=payload)
        data = self.ok(response)
        self.assertEqual(response.headers['Cache-Control'], 'no-store')
        self.assertEqual(data['count'], 1)
        account = data['accounts'][0]
        self.assertEqual(account['password'], '123456')
        self.assertEqual(account['username'], f"member-{account['memberId']}")
        with closing(connect()) as db:
            stored = db.execute('SELECT password_hash FROM member_credentials WHERE id=?', (account['memberId'],)).fetchone()[0]
            self.assertNotEqual(stored, account['password'])
        self.assertTrue(self.ok(self.guest.post('/api/member-password-sessions', json={
            'username': account['username'], 'password': account['password'],
        }))['token'])
        rows = self.ok(self.owner.get('/api/members'))
        self.assertEqual(next(row for row in rows if row['id'] == account['memberId'])['roster_id'], '00001')
        self.assertEqual(self.ok(self.owner.post('/api/member-account-batches', json={'memberIds': [account['memberId']]})), [])
        with closing(connect()) as db:
            self.assertEqual(db.execute('SELECT password_hash FROM member_credentials WHERE id=?', (account['memberId'],)).fetchone()[0], stored)

    def test_invalid_roster_reports_rows_and_inserts_nothing(self):
        before = len(self.ok(self.owner.get('/api/members')))
        payload = self.workbook([
            ['valid', '有效成员', '', '', '技术', ''],
            [],
            ['blank', '   ', '', '', '技术', ''],
            ['wrong', '错误部门', '', '', '不存在', ''],
            ['valid', '重复编号', '', '', '技术', ''],
        ])
        data = self.ok(self.owner.post('/api/roster-imports?createAccounts=true', content=payload), 422)
        self.assertEqual([row['row'] for row in data['errors']], [4, 5, 6])
        self.assertEqual(len(self.ok(self.owner.get('/api/members'))), before)
        self.ok(self.owner.post('/api/roster-imports', content=b'invalid'), 422)

    def test_roster_cross_department_and_account_limit(self):
        payload = self.workbook([['forbidden', '跨部门', '', '', '运营', '']])
        self.ok(self.managers[0].post('/api/roster-imports', content=payload), 422)
        self.ok(self.managers[0].post('/api/member-account-batches', json={'memberIds': self.memberIds}), 403)
        self.ok(self.mobile[0].post('/api/roster-imports', content=payload), 401)
        payload = self.workbook([[str(index), '新成员', '', '', '技术', ''] for index in range(101)])
        self.ok(self.owner.post('/api/roster-imports?createAccounts=true', content=payload), 422)
        self.ok(self.owner.post('/api/member-account-batches', json={'memberIds': list(range(101))}), 422)

    def test_department_import_atomicity(self):
        payload = self.workbook([['宣传'], ['外联']], ('部门名称',))
        self.assertEqual(self.ok(self.owner.post('/api/department-imports', content=payload))['count'], 2)
        duplicate = self.workbook([['新部门'], ['技术']], ('部门名称',))
        self.ok(self.owner.post('/api/department-imports', content=duplicate), 409)
        self.assertNotIn('新部门', [row['name'] for row in self.ok(self.owner.get('/api/departments'))])
        self.ok(self.managers[0].post('/api/department-imports', content=payload), 403)
        self.ok(self.owner.post('/api/department-imports', content=self.workbook([['   ']], ('部门名称',))), 422)

    def test_archive_revokes_sessions_and_preserves_history(self):
        memberId = self.memberIds[0]
        taskId = self.task()
        invitation = self.ok(self.owner.post(f'/api/members/{memberId}/invitations'))['code']
        self.ok(self.owner.put(f'/api/members/{memberId}/manager-credentials', json={
            'username': 'archived', 'password': 'integration-password',
        }))
        manager = self.client()
        self.ok(manager.post('/api/admin-sessions', json={'username': 'archived', 'password': 'integration-password'}))
        self.ok(self.owner.delete(f'/api/members/{memberId}'))
        self.ok(manager.get('/api/admin-sessions/current'), 401)
        self.ok(self.mobile[0].get('/api/member-sessions/current'), 401)
        self.assertNotIn(memberId, [row['id'] for row in self.ok(self.owner.get('/api/members'))])
        self.assertIn(taskId, [row['id'] for row in self.ok(self.owner.get('/api/tasks'))])
        with patch('backend.routes.member_auth.exchange_code', return_value='new-wechat'):
            self.ok(self.guest.post('/api/member-sessions', json={'code': 'mock', 'invitation': invitation}), 400)
        self.ok(self.owner.delete('/api/members/1'), 409)

    def test_inactive_member_old_session_cannot_revive(self):
        memberId = self.memberIds[0]
        payload = {'displayName': '成员甲', 'departmentId': self.departments[0], 'active': False}
        self.ok(self.owner.put(f'/api/members/{memberId}', json=payload))
        self.ok(self.mobile[0].get('/api/member-sessions/current'), 401)
        payload['active'] = True
        self.ok(self.owner.put(f'/api/members/{memberId}', json=payload))
        self.ok(self.mobile[0].get('/api/member-sessions/current'), 401)

    def test_deadline_reminders_are_scoped_and_deduplicated(self):
        taskId = self.task()
        def reminders(client):
            return [item for item in self.ok(client.get('/api/notifications')) if '截止' in item['message'] or '逾期' in item['message']]
        first = reminders(self.mobile[0])
        self.assertEqual(len(first), 1)
        self.assertEqual((first[0]['target_type'], first[0]['target_id']), ('tasks', taskId))
        self.ok(self.mobile[0].put(f"/api/notifications/{first[0]['id']}"))
        self.assertEqual(len(reminders(self.mobile[0])), 1)
        self.assertEqual(reminders(self.mobile[1]), [])
        with closing(connect()) as db, db:
            db.execute('UPDATE tasks SET deadline = ? WHERE id = ?', (int(time.time()) - 30, taskId))
        self.assertEqual(len(reminders(self.mobile[0])), 2)
        self.assertEqual(len(reminders(self.mobile[0])), 2)
        self.assertEqual(len(reminders(self.owner)), 1)
        self.ok(self.mobile[1].put(f"/api/notifications/{first[0]['id']}"), 404)

    def test_completed_tasks_do_not_generate_reminders(self):
        taskId = self.task()
        with closing(connect()) as db, db:
            db.execute("UPDATE tasks SET status = 'done' WHERE id = ?", (taskId,))
        notices = self.ok(self.mobile[0].get('/api/notifications'))
        self.assertFalse(any('截止' in item['message'] for item in notices))

    def test_parallel_reminder_requests_only_create_one(self):
        self.task()
        clients = [self.member_client(self.memberIds[0]) for _ in range(3)]
        with ThreadPoolExecutor(max_workers=3) as pool:
            responses = list(pool.map(lambda client: client.get('/api/notifications'), clients))
        for response in responses:
            self.ok(response)
        with closing(connect()) as db:
            count = db.execute('SELECT COUNT(*) FROM notification_context WHERE dedupe_key IS NOT NULL').fetchone()[0]
        self.assertEqual(count, 1)

    def test_task_transition_and_cross_department_rejection(self):
        taskId = self.task()
        path = f'/api/tasks/{taskId}/status'
        self.ok(self.mobile[1].put(path, json={'status': 'doing'}), 403)
        self.ok(self.managers[1].put(path, json={'status': 'done'}), 403)
        self.ok(self.mobile[0].put(path, json={'status': 'done'}), 409)
        for status, text, client in [('doing', '', self.mobile[0]), ('review', '第一版', self.mobile[0]),
                                     ('rejected', '请补充', self.owner), ('review', '第二版', self.mobile[0]), ('done', '', self.owner)]:
            self.ok(client.put(path, json={'status': status, 'text': text}))
        self.ok(self.mobile[0].put(path, json={'status': 'review', 'text': '重提'}), 409)

    def test_recruitment_enrollment_and_account_login(self):
        applicationId = self.application()
        confirm_resume(self,applicationId,self.departments[0])
        path = f'/api/applications/{applicationId}'
        self.ok(self.owner.put(path, json={'status': 'accepted'}))
        self.ok(self.owner.put(path, json={'status': 'interviewed'}),409)
        payload = {'displayName': '会被原申请覆盖', 'departmentId': self.departments[0], 'rosterId': 'new-001'}
        memberId = self.ok(self.owner.post(path + '/members', json=payload))['id']
        self.assertEqual(self.ok(self.owner.post(path + '/members', json=payload))['id'], memberId)
        account = self.ok(self.owner.post('/api/member-account-batches', json={'memberIds': [memberId]}))[0]
        self.ok(self.guest.post('/api/member-password-sessions', json={'username': account['username'], 'password': account['password']}))
        self.ok(self.guest.post('/api/member-password-sessions', json={'username': account['username'], 'password': 'wrong'}), 401)
        self.ok(self.managers[0].get('/api/applications'), 403)

    def test_model_configuration_local_evidence_and_failure(self):
        applicationId = self.application()
        self.assertFalse(self.ok(self.owner.get('/api/recruitment-reviews/current'))['configured'])
        self.ok(self.guest.get('/api/recruitment-reviews/current'), 401)
        self.ok(self.managers[0].get('/api/recruitment-reviews/current'), 403)
        payload = {'requirements': ['摄影', '编程']}
        evidence = self.ok(self.owner.post(f'/api/applications/{applicationId}/matches', json=payload))
        self.assertEqual(evidence['matched'], 1)
        path = f'/api/applications/{applicationId}/agent-reviews'
        self.ok(self.owner.post(path, json=payload), 409)
        self.ok(self.owner.put('/api/model-settings',json={'baseUrl':'http://localhost:9999/v1','modelName':'shared-model'}))
        with patch.dict(os.environ, {'STACKCLUB_RECRUITMENT_MODEL_URL': 'http://ignored.invalid/v1/chat/completions', 'STACKCLUB_RECRUITMENT_MODEL': 'unused'}):
            self.assertEqual(self.ok(self.owner.get('/api/recruitment-reviews/current')), {'configured': True,'modelName':'shared-model'})
            with patch('backend.services.knowledge.model_client') as model:
                model.return_value.invoke.side_effect = URLError('offline')
                self.ok(self.owner.post(path, json=payload), 502)
            with patch('backend.services.knowledge.model_client') as model:
                from types import SimpleNamespace
                model.return_value.invoke.return_value = SimpleNamespace(content='有摄影文字证据，编程待核实')
                result = self.ok(self.owner.post(path, json=payload))
                self.assertEqual(result['evidence']['matched'], 1)
                self.assertEqual(model.call_args[0][0]['model_name'],'shared-model')
        self.assertEqual(self.ok(self.owner.get('/api/applications'))[0]['status'], 'applied')


if __name__ == '__main__':
    unittest.main()
