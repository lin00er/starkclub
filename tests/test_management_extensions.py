"""验证部门归档、物资原子导入、活动归档和知识库权限边界。"""
import base64
import time
import unittest
from tests.loan_helpers import return_loan
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from contextlib import closing
from types import SimpleNamespace
from unittest.mock import patch

from backend.database import connect, initialize_database
from backend.seed_demo import seed_demo
from tests import test_regressions as base


class ManagementExtensions(unittest.TestCase):
    setUp = base.RegressionTests.setUp
    client = base.RegressionTests.client
    member = base.RegressionTests.member
    member_client = base.RegressionTests.member_client
    ok = base.RegressionTests.ok
    workbook = base.RegressionTests.workbook
    activity = base.RegressionTests.activity
    task = base.RegressionTests.task

    def activity_payload(self):
        now = int(time.time())
        return {'title': '应急演练', 'location': '活动中心', 'startAt': now + 3600, 'endAt': now + 7200,
                'expectedAttendees': 35, 'departmentId': self.departments[0],
                'emergencyPlan': '停电时停止活动并联系老师',
                'emergencyDocument': {'name': '应急.txt', 'base64': base64.b64encode('停电时联系值班老师。'.encode()).decode()}}

    def test_activity_archive_and_batch_validation(self):
        activityId = self.ok(self.owner.post('/api/activities', json=self.activity_payload()))['id']
        item = next(item for item in self.ok(self.owner.get('/api/activities')) if item['id'] == activityId)
        self.assertEqual(item['check_in_start'], item['start_at'])
        self.assertEqual(item['expected_attendees'], 35)
        docs = self.ok(self.owner.get('/api/document-submissions'))
        doc = next(row for row in docs if row['activity_id'] == activityId)
        self.ok(self.owner.put(f"/api/documents/{doc['id']}/decision", json={'approved': True}))
        self.assertEqual(doc['category'], '活动应急方案')
        self.assertEqual(doc['access'], 'admins')
        self.assertEqual(self.owner.get(f"/api/documents/{doc['id']}/content").content.decode(), '停电时联系值班老师。')
        self.ok(self.managers[1].get(f"/api/documents/{doc['id']}/content"), 404)
        bad = self.activity_payload() | {'endAt': 0}
        self.ok(self.owner.post('/api/activity-batches', json=[self.activity_payload(), bad]), 422)
        self.assertEqual(len(self.ok(self.owner.get('/api/activities'))), 1)

    def test_department_archive_preserves_history_and_access(self):
        activityId = self.activity(self.departments[0])
        taskId = self.task()
        self.ok(self.managers[0].delete(f'/api/departments/{self.departments[0]}'), 403)
        self.ok(self.owner.delete(f'/api/departments/{self.departments[0]}'))
        self.assertNotIn(self.departments[0], [row['id'] for row in self.ok(self.owner.get('/api/departments'))])
        self.assertIn(self.memberIds[0], [row['id'] for row in self.ok(self.owner.get('/api/members'))])
        self.assertIn(activityId, [row['id'] for row in self.ok(self.managers[0].get('/api/activities'))])
        self.ok(self.mobile[0].put(f'/api/tasks/{taskId}/status', json={'status': 'doing'}))
        self.ok(self.owner.post('/api/members', json={'displayName': '新成员', 'departmentId': self.departments[0]}), 403)
        self.ok(self.owner.post('/api/activities', json=self.activity_payload()), 403)
        self.ok(self.owner.post('/api/tasks', json={'title': '新任务', 'requirements': '说明',
            'assigneeId': self.memberIds[0], 'deadline': int(time.time()) + 3600}), 409)

    def test_inventory_import_is_atomic_and_loan_returns_stock(self):
        header = ('物资名称', '数量', '地点', '入库时间')
        content = self.workbook([('音箱', 2, '仓库', '2026-11-25 09:00:00'), ('相机', -1, '柜子', '错误')], header)
        result = self.owner.post('/api/inventory-imports', content=content)
        self.assertEqual(result.status_code, 422)
        self.assertEqual(result.json()['data']['errors'][0]['row'], 3)
        self.assertEqual(self.ok(self.owner.get('/api/inventory')), [])
        content = self.workbook([('音箱', 2, '仓库', '2026-11-25 09:00:00')], header)
        self.ok(self.managers[0].post('/api/inventory-imports', content=content), 403)
        self.ok(self.owner.post('/api/inventory-imports', content=content))
        resource = self.ok(self.owner.get('/api/inventory'))[0]
        deadline = int(time.time()) + 86400
        body = {'resourceId': resource['id'], 'quantity': 2, 'purpose': '演出', 'departmentId': self.departments[0], 'returnDeadline': deadline}
        self.ok(self.managers[1].post('/api/loans', json=body), 403)
        loanId = self.ok(self.owner.post('/api/loans', json=body))['id']
        self.ok(self.owner.put(f'/api/loans/{loanId}/status', json={'status': 'approved'}))
        self.assertEqual(self.ok(self.owner.get('/api/inventory'))[0]['available'], 0)
        loan = self.ok(self.owner.get('/api/loans'))[0]
        self.assertEqual((loan['resource_name'], loan['department_name'], loan['return_deadline']), ('音箱', '技术', deadline))
        self.ok(return_loan(self.owner,loanId))
        self.assertEqual(self.ok(self.owner.get('/api/inventory'))[0]['available'], 2)

    def configure_model(self):
        self.ok(self.owner.put('/api/model-settings', json={'baseUrl': 'http://127.0.0.1:9999/v1', 'modelName': 'test-model', 'apiKey': 'private-token'}))

    def test_model_config_is_private_encrypted_and_preserves_key(self):
        self.ok(self.managers[0].get('/api/model-settings'), 403)
        self.configure_model()
        settings = self.ok(self.owner.get('/api/model-settings'))
        self.assertTrue(settings['hasApiKey'])
        self.assertNotIn('private-token', str(settings))
        with closing(connect()) as db:
            encrypted = db.execute('SELECT api_key FROM model_settings').fetchone()[0]
        self.assertNotEqual(encrypted, 'private-token')
        self.ok(self.owner.put('/api/model-settings', json={'baseUrl': 'http://127.0.0.1:9999/v1', 'modelName': 'test-model'}))
        with closing(connect()) as db:
            self.assertEqual(db.execute('SELECT api_key FROM model_settings').fetchone()[0], encrypted)
        with patch('backend.routes.knowledge.model_client', side_effect=RuntimeError('private-token')):
            response = self.owner.post('/api/model-settings/tests')
            self.assertEqual(response.status_code, 502)
            self.assertNotIn('private-token', response.text)

    def test_knowledge_retrieval_respects_current_permissions(self):
        self.configure_model()
        firstActivity, secondActivity = [self.activity(departmentId) for departmentId in self.departments]
        for activityId, text in [(firstActivity, '停电时技术部联系张老师'), (secondActivity, '停电时运营部联系李老师，专用秘密电话123')]:
            docId = self.ok(self.owner.post('/api/documents', params={'name': '方案.txt', 'category': '应急', 'access': 'members', 'activityId': activityId}, content=text.encode()))['id']
            self.ok(self.owner.put(f'/api/documents/{docId}/decision', json={'approved': True}))
        calls = []
        class FakeModel:
            def invoke(self, messages):
                calls.append(str(messages))
                return SimpleNamespace(content='联系张老师 [1]')
        with patch('backend.services.knowledge.model_client', return_value=FakeModel()):
            result = self.ok(self.mobile[0].post('/api/knowledge-questions', json={'question': '停电时联系谁'}))
            self.assertTrue(result['sources'])
            self.assertIn('张老师', calls[0])
            self.assertNotIn('秘密', calls[0])
            docs = self.ok(self.owner.get('/api/documents'))
            firstDoc = next(row for row in docs if row['activity_id'] == firstActivity)
            self.ok(self.owner.put(f"/api/documents/{firstDoc['id']}", json={'category': '应急', 'access': 'admins'}))
            result = self.ok(self.mobile[0].post('/api/knowledge-questions', json={'question': '停电时联系谁'}))
            self.assertEqual(result['sources'], [])
            self.assertEqual(len(calls), 1)

    def test_seed_and_migration_are_repeatable(self):
        with closing(connect()) as db:
            first = seed_demo(db)
            second = seed_demo(db)
            self.assertEqual(first, {'departments': 3, 'members': 9, 'activities': 3, 'tasks': 9})
            self.assertEqual(sum(second.values()), 0)
        initialize_database()

    def test_legacy_database_adds_columns_without_rewriting_records(self):
        with closing(connect()) as db, db:
            db.execute('ALTER TABLE departments DROP COLUMN archived')
            db.execute('ALTER TABLE inventory DROP COLUMN location')
            db.execute('ALTER TABLE inventory DROP COLUMN stocked_at')
            db.execute('ALTER TABLE loans DROP COLUMN return_deadline')
            db.execute('ALTER TABLE activities DROP COLUMN expected_attendees')
        initialize_database()
        initialize_database()
        self.assertEqual(len(self.ok(self.owner.get('/api/departments'))), 2)
        self.assertEqual(len(self.ok(self.owner.get('/api/members'))), 5)

    def test_openai_compatible_model_round_trip(self):
        requests = []
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                requests.append((self.path, payload))
                # 本地供应商模拟同时覆盖连接测试、结构化回答及第二次引用复核。
                prompt = payload['messages'][0]['content']
                answer = (json.dumps({'supported': [True]}, ensure_ascii=False) if '引用审核员' in prompt else
                          json.dumps({'claims': [{'text': '联系值班老师', 'evidence': [{'citation': 1, 'quote': '遇到停电联系值班老师'}]}]}, ensure_ascii=False)
                          if '只输出JSON' in prompt else '连接成功')
                content = json.dumps({'id': 'test', 'object': 'chat.completion', 'created': 1, 'model': 'test-model',
                    'choices': [{'index': 0, 'message': {'role': 'assistant', 'content': answer}, 'finish_reason': 'stop'}]}).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(content)))
                self.end_headers()
                self.wfile.write(content)

            def log_message(self, *args):
                pass

        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            self.ok(self.owner.put('/api/model-settings', json={
                'baseUrl': f'http://127.0.0.1:{server.server_port}/v1', 'modelName': 'test-model', 'apiKey': 'local-only'}))
            self.ok(self.owner.post('/api/model-settings/tests'))
            docId = self.ok(self.owner.post('/api/documents', params={'name': '应急.txt', 'category': '制度', 'access': 'members'},
                                    content='遇到停电联系值班老师'.encode()))['id']
            self.ok(self.owner.put(f'/api/documents/{docId}/decision', json={'approved': True}))
            result = self.ok(self.owner.post('/api/knowledge-questions', json={'question': '停电怎么办'}))
            self.assertIn('值班老师', result['answer'])
            self.assertTrue(result['sources'])
            self.assertEqual(result['citationCheck']['status'], 'quote_verified')
            self.assertEqual(len(requests), 3)
            self.assertEqual(requests[1][0], '/v1/chat/completions')
            self.assertEqual(requests[1][1]['model'], 'test-model')
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)
