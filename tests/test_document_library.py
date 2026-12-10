"""多层目录、预览、模板、分类检索和成员出勤的业务回归。"""
import io
import time
import unittest
import zipfile
from contextlib import closing
from types import SimpleNamespace
from unittest.mock import patch

from backend.database import connect, initialize_database
from tests import test_regressions as base
from tests import test_permissions_and_todos as permissionTests


class DocumentLibraryTests(unittest.TestCase):
    setUp = base.RegressionTests.setUp
    client = base.RegressionTests.client
    member = base.RegressionTests.member
    member_client = base.RegressionTests.member_client
    ok = base.RegressionTests.ok
    workbook = base.RegressionTests.workbook
    activity = base.RegressionTests.activity
    grant = permissionTests.PermissionTodoTests.grant
    provision = permissionTests.PermissionTodoTests.provision
    login_as = permissionTests.PermissionTodoTests.login_as

    def folder(self, client=None, name='2026 年', category='会议记录', parentId=None):
        return self.ok((client or self.owner).post('/api/document-folders', json={
            'name': name, 'category': category, 'parentId': parentId}))['id']

    def upload(self, name='记录.txt', category='会议记录', content=None, client=None, **params):
        documentId = self.ok((client or self.owner).post('/api/documents', params={
            'name': name, 'category': category, 'access': 'members', **params},
            content=content or '会议决定下周举行团建。'.encode()))['id']
        self.ok(self.owner.put(f'/api/documents/{documentId}/decision', json={'approved': True}))
        return documentId

    def test_nested_folder_category_and_persistence(self):
        parent = self.folder()
        child = self.folder(name='11 月', parentId=parent)
        docId = self.upload(folderId=child)
        submission = next(item for item in self.ok(self.owner.get('/api/document-submissions')) if item['id'] == docId)
        self.assertTrue(submission['owner_name'])
        self.assertIn('department_name', submission)
        initialize_database()
        folders = self.ok(self.owner.get('/api/document-folders'))
        self.assertEqual(next(item for item in folders if item['id'] == child)['parent_id'], parent)
        row = self.ok(self.owner.get('/api/documents', params={'category': '会议记录'}))[0]
        self.assertEqual((row['id'], row['folder_id']), (docId, child))
        self.assertEqual(self.ok(self.owner.get('/api/documents', params={'category': '团建'})), [])
        self.ok(self.owner.post('/api/document-folders', json={'name': '错误目录', 'category': '团建', 'parentId': parent}), 403)
        self.ok(self.owner.post('/api/documents', params={'name': '错误.txt', 'category': '团建', 'access': 'members', 'folderId': child}, content=b'test'), 403)
        self.upload(category='培训资料')
        self.ok(self.owner.post('/api/documents', params={'name': '错误.txt', 'category': '其他', 'access': 'members'}, content=b'test'), 422)
        categories = self.ok(self.owner.get('/api/document-categories'))
        self.assertTrue({'会议记录', '活动策划案', '规章制度', '团建', '活动照片', '培训资料'} <= {item['name'] for item in categories})
        self.ok(self.owner.put(f'/api/documents/{docId}', json={'category': '规章制度', 'access': 'admins'}))
        self.ok(self.owner.put(f'/api/documents/{docId}/decision', json={'approved': True}))
        moved = self.ok(self.owner.get('/api/documents', params={'category': '规章制度'}))[0]
        self.assertIsNone(moved['folder_id'])

    def test_folder_and_preview_visibility_follow_document_access(self):
        parent = self.folder(self.managers[0], name='部门内部会议')
        child = self.folder(self.managers[0], name='议程', parentId=parent)
        activityId = self.activity(self.departments[0])
        docId = self.upload(folderId=child, activityId=activityId)
        self.assertEqual(self.ok(self.managers[1].get('/api/document-folders')), [])
        self.assertEqual({item['id'] for item in self.ok(self.mobile[0].get('/api/document-folders'))}, {parent, child})
        self.ok(self.managers[1].get(f'/api/documents/{docId}/preview'), 404)
        self.assertEqual(self.mobile[0].get(f'/api/documents/{docId}/preview').status_code, 200)
        self.ok(self.managers[1].post('/api/document-folders', json={'name': '越权', 'category': '会议记录', 'parentId': child}), 403)
        self.ok(self.owner.put(f'/api/documents/{docId}', json={'category': '会议记录', 'access': 'admins'}))
        self.assertEqual(self.ok(self.mobile[0].get('/api/document-folders')), [])
        self.ok(self.mobile[0].get(f'/api/documents/{docId}/preview'), 404)
        self.ok(self.guest.get('/api/document-folders'), 401)

    def test_department_folder_creation_keeps_scope_depth_and_delete_restrictions(self):
        parent = self.folder(self.managers[0], name='本部门归档')
        self.assertTrue(next(item for item in self.ok(self.managers[0].get('/api/document-folders')) if item['id'] == parent)['can_write'])
        self.assertNotIn(parent, [item['id'] for item in self.ok(self.managers[1].get('/api/document-folders'))])
        self.ok(self.managers[1].post('/api/document-folders', json={'name': '跨部子目录', 'category': '会议记录', 'parentId': parent}), 403)
        self.ok(self.managers[0].post('/api/document-folders', json={'name': '本部门归档', 'category': '会议记录'}), 409)
        self.ok(self.managers[0].post('/api/document-folders', json={'name': '../错误', 'category': '会议记录'}), 422)
        self.ok(self.managers[0].post(f'/api/document-folders/{parent}/deletion', json={'name': '本部门归档', 'confirmed': True}), 403)
        for depth in range(2, 11):
            parent = self.folder(self.managers[0], name=f'第{depth}层', parentId=parent)
        self.ok(self.managers[0].post('/api/document-folders', json={'name': '第11层', 'category': '会议记录', 'parentId': parent}), 422)

    def test_upload_grant_creates_own_folders_without_read_scope_escalation(self):
        account = self.provision()
        otherFolder = self.folder(self.managers[1], name='其他部门资料')
        sharedFolder = self.folder(name='社团共享目录')
        self.grant(self.memberIds[0], [('documents.read', 'all')])
        user = self.login_as(account)
        self.ok(user.post('/api/document-folders', json={'name': '只读不能新建', 'category': '会议记录'}), 403)
        self.assertFalse(any(item['can_write'] for item in self.ok(user.get('/api/document-folders'))))
        self.grant(self.memberIds[0], [('documents.read', 'all'), ('documents.upload', 'department')], revision=1)
        user = self.login_as(account)
        ownFolder = self.folder(user, name='本人资料')
        child = self.folder(user, name='共享目录下本人资料', parentId=sharedFolder)
        self.assertTrue({ownFolder, child} <= {item['id'] for item in self.ok(user.get('/api/document-folders'))})
        self.ok(user.post('/api/document-folders', json={'name': '越权子目录', 'category': '会议记录', 'parentId': otherFolder}), 403)
        self.ok(user.post('/api/documents', params={'name': '越权.txt', 'category': '会议记录', 'access': 'members', 'folderId': otherFolder}, content=b'private'), 403)
        docId = self.ok(user.post('/api/documents', params={'name': '本人记录.txt', 'category': '会议记录', 'access': 'members', 'folderId': ownFolder}, content=b'notes'))['id']
        self.ok(self.mobile[1].get(f'/api/documents/{docId}/content'), 404)
        self.grant(self.memberIds[0], [('documents.read', 'all')], revision=2)
        user = self.login_as(account)
        own = next(item for item in self.ok(user.get('/api/document-folders')) if item['id'] == ownFolder)
        self.assertFalse(own['can_write'])
        self.ok(user.post('/api/document-folders', json={'name': '撤权后不能新建', 'category': '会议记录'}), 403)

    def test_minister_upload_all_grant_cannot_create_other_department_child(self):
        managerId = self.ok(self.managers[0].get('/api/admin-sessions/current'))['id']
        otherFolder = self.folder(self.managers[1], name='其他部门')
        self.grant(managerId, [('documents.upload', 'all')])
        manager = self.client()
        self.ok(manager.post('/api/admin-sessions', json={'username': 'manager0', 'password': 'integration-password'}))
        self.folder(manager, name='授权后本部门目录')
        self.ok(manager.post('/api/document-folders', json={'name': '跨部门仍被拦截', 'category': '会议记录', 'parentId': otherFolder}), 403)

    def test_text_docx_and_excel_previews_escape_uploaded_content(self):
        textId = self.upload(content=b'<script>alert(1)</script>')
        response = self.owner.get(f'/api/documents/{textId}/preview')
        self.assertIn('&lt;script&gt;', response.text)
        self.assertNotIn('<script>', response.text)
        self.assertIn("default-src 'none'", response.headers['content-security-policy'])
        output = io.BytesIO()
        with zipfile.ZipFile(output, 'w') as archive:
            archive.writestr('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>会议纪要 &lt;img onerror=alert(1)&gt;</w:t></w:r></w:p></w:body></w:document>')
        docId = self.upload(name='模板.docx', content=output.getvalue())
        response = self.owner.get(f'/api/documents/{docId}/preview')
        self.assertIn('docx.renderAsync', response.text)
        self.assertNotIn('<img onerror', response.text)
        self.assertIn('sandbox allow-scripts',response.headers['content-security-policy'])
        excelId = self.upload(name='出勤.xlsx', content=self.workbook([('甲', '<script>恶意</script>')], header=('姓名', '备注')))
        response = self.owner.get(f'/api/documents/{excelId}/preview')
        self.assertIn('<table>', response.text)
        self.assertIn('&lt;script&gt;', response.text)
        self.assertEqual(response.headers['cache-control'], 'private, no-store')

    def test_templates_are_separate_and_category_limits_ai_context(self):
        templateId = self.upload(name='会议模板.txt', isTemplate=True, content='会议模板填写要求：请填写会议日期和参会人员。'.encode())
        self.upload(category='会议记录', content='团建会议决定周六去操场'.encode())
        self.upload(category='团建', content='团建活动地点是艺术中心'.encode())
        self.ok(self.owner.post('/api/documents', params={'name': '模板.txt', 'category': '规章制度', 'access': 'members', 'isTemplate': 'true'}, content=b'template'), 422)
        categories = self.ok(self.owner.get('/api/document-categories'))
        meeting = next(item for item in categories if item['name'] == '会议记录')
        self.assertEqual((meeting['files'], meeting['templates']), (1, 1))
        self.ok(self.owner.put('/api/model-settings', json={'baseUrl': 'http://127.0.0.1:9999/v1', 'modelName': 'mock'}))
        calls = []
        class Model:
            def invoke(self, messages):
                calls.append(str(messages))
                return SimpleNamespace(content='周六去操场 [1]')
        with patch('backend.services.knowledge.model_client', return_value=Model()):
            result = self.ok(self.owner.post('/api/knowledge-questions', json={'question': '团建安排', 'category': '会议记录'}))
            self.assertTrue(result['sources'])
            self.assertIn('操场', calls[0])
            self.assertNotIn('艺术中心', calls[0])
            result = self.ok(self.owner.post('/api/knowledge-questions', json={'question': '会议模板需要填写什么', 'category': '会议记录'}))
            source = next(item for item in result['sources'] if item['id'] == templateId)
            self.assertTrue(source['isTemplate'])
            self.assertIn('（模板）', source['name'])
            self.assertIn('不代表实际活动', source['excerpt'])
            self.assertIn('请填写会议日期和参会人员', str(calls))
        with closing(connect()) as db:
            self.assertGreater(db.execute('SELECT COUNT(*) FROM knowledge_chunks WHERE document_id = ?', (templateId,)).fetchone()[0], 0)

    def test_attendance_summary_is_scoped_to_department_and_activity(self):
        activityIds = [self.activity(departmentId) for departmentId in self.departments]
        with closing(connect()) as db, db:
            for activityId, memberId in zip(activityIds, self.memberIds):
                db.execute('INSERT INTO attendance(activity_id, member_id) VALUES (?, ?)', (activityId, memberId))
        owner = self.ok(self.owner.get('/api/attendance-records'))
        self.assertEqual(len(owner['records']), 2)
        for index, manager in enumerate(self.managers):
            data = self.ok(manager.get('/api/attendance-records'))
            self.assertEqual([row['member_id'] for row in data['records']], [self.memberIds[index]])
            self.assertEqual({row['department_id'] for row in data['members']}, {self.departments[index]})
            self.assertEqual(next(row for row in data['members'] if row['id'] == self.memberIds[index])['attendance_count'], 1)
        self.ok(self.mobile[0].get('/api/attendance-records'), 401)

    def test_old_documents_add_library_fields_without_losing_content(self):
        docId = self.upload()
        with closing(connect()) as db, db:
            db.execute('ALTER TABLE documents DROP COLUMN folder_id')
            db.execute('ALTER TABLE documents DROP COLUMN is_template')
        initialize_database()
        row = self.ok(self.owner.get('/api/documents'))[0]
        self.assertEqual(row['id'], docId)
        self.assertIsNone(row['folder_id'])
        self.assertEqual(row['is_template'], 0)
        self.assertEqual(self.owner.get(f'/api/documents/{docId}/content').status_code, 200)
