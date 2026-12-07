"""验证策划案版本、Unicode 定位、部门权限、成员会话及文档发布边界。"""
import base64
import io
import time
import unittest
import zipfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing

from backend.database import connect, initialize_database
from backend.routes.documents import storage_path
from tests import test_regressions as base


class ActivityPlanTests(unittest.TestCase):
    setUp = base.RegressionTests.setUp
    client = base.RegressionTests.client
    member = base.RegressionTests.member
    member_client = base.RegressionTests.member_client
    ok = base.RegressionTests.ok

    def activity(self, department=None):
        now = int(time.time())
        return self.ok(self.owner.post('/api/activities', json={
            'title': '策划协作活动', 'location': '活动中心', 'startAt': now + 3600, 'endAt': now + 7200,
            'departmentId': department or self.departments[0], 'expectedAttendees': 30, 'budgetCents': 125050,
        }))['id']

    def upload(self, activityId, text='开场😀预算：500元。\n预算：500元。', client=None, baseId=None, status=200, **extra):
        return self.ok((client or self.mobile[0]).post(f'/api/activities/{activityId}/plan-versions',
            params={'name': '策划案.txt', 'revisionNote': '补充预算与流程', **({'baseVersionId': baseId} if baseId else {}), **extra},
            content=text.encode()), status)

    def detail(self, versionId, client=None):
        return self.ok((client or self.mobile[0]).get(f'/api/plan-versions/{versionId}'))

    def comment(self, versionId, client=None, **extra):
        return self.ok((client or self.managers[0]).post(f'/api/plan-versions/{versionId}/comments',
            json={'content': '请补充明细', **extra}))['id']

    def test_activity_budget_without_emergency_and_atomic_batch(self):
        activityId = self.activity()
        activity = next(row for row in self.ok(self.owner.get('/api/activities')) if row['id'] == activityId)
        self.assertEqual(activity['budget_cents'], 125050)
        self.assertEqual(activity['plan'], '')
        self.assertIsNone(activity['emergency_document_id'])
        payload = {'title': '批量活动', 'location': '教室', 'startAt': 1800000000, 'endAt': 1800003600,
                   'departmentId': self.departments[0], 'expectedAttendees': 10, 'budgetCents': 0}
        self.ok(self.owner.post('/api/activity-batches', json=[payload, payload | {'budgetCents': -1}]), 422)
        self.assertEqual(len(self.ok(self.owner.get('/api/activities'))), 1)
        self.assertEqual(len(self.ok(self.owner.post('/api/activity-batches', json=[payload, payload]))['ids']), 2)

    def test_versions_keep_originals_anchors_replies_and_resolution(self):
        activity = self.activity()
        first = self.upload(activity)
        text = self.detail(first['id'])['text_content']
        # 第二次出现的相同文字必须定位到正确位置，前置表情占一个 Unicode 字符。
        start = text.rindex('预算：500元')
        commentId = self.comment(first['id'], startOffset=start, endOffset=start + 7, quote='预算：500元')
        self.comment(first['id'], self.mobile[0], parentId=commentId, content='已补充，将上传第二版')
        self.ok(self.mobile[0].put(f'/api/plan-comments/{commentId}/status', json={'status': 'resolved'}), 403)
        self.ok(self.managers[0].put(f'/api/plan-comments/{commentId}/status', json={'status': 'resolved'}))
        second = self.upload(activity, '预算已补充为设备300元、场地200元。', baseId=first['id'])
        self.assertEqual(self.detail(second['id'])['comments'], [])
        old = self.detail(first['id'])
        self.assertEqual(old['text_content'], text)
        self.assertEqual(old['comments'][0]['start_offset'], start)
        self.assertEqual(old['comments'][0]['status'], 'resolved')
        self.assertEqual(old['comments'][1]['parent_id'], commentId)
        original = self.mobile[0].get(f"/api/plan-versions/{first['id']}/content")
        self.assertEqual(original.content.decode(), text)
        history = self.ok(self.mobile[0].get(f'/api/activities/{activity}/plan-versions'))
        self.assertEqual([row['version_number'] for row in history], [2, 1])
        self.assertEqual(history[0]['base_version_id'], first['id'])
        initialize_database()
        self.assertEqual(len(self.detail(first['id'])['comments']), 2)

    def test_scope_draft_visibility_and_comment_permissions(self):
        activity = self.activity()
        version = self.upload(activity)['id']
        commentId = self.comment(version)
        self.assertIn(activity, [row['id'] for row in self.ok(self.mobile[0].get('/api/activity-plans'))])
        self.assertNotIn(activity, [row['id'] for row in self.ok(self.mobile[1].get('/api/activity-plans'))])
        for client in (self.mobile[1], self.managers[1]):
            self.ok(client.get(f'/api/activities/{activity}/plan-versions'), 404)
            self.ok(client.get(f'/api/plan-versions/{version}'), 404)
            self.ok(client.get(f'/api/plan-versions/{version}/content'), 404)
            self.ok(client.post(f'/api/plan-versions/{version}/comments', json={'content': '越权意见'}), 404)
            self.ok(client.put(f'/api/plan-comments/{commentId}/status', json={'status': 'resolved'}), 403)
            self.upload(activity, client=client, baseId=version, status=404)
        self.ok(self.mobile[0].post(f'/api/plan-versions/{version}/comments', json={'content': '成员直接批注'}), 403)
        self.ok(self.guest.get('/api/activity-plans'), 401)
        self.comment(version, self.owner, content='社长意见')

    def test_anchor_reply_and_file_validation(self):
        activity = self.activity()
        version = self.upload(activity)['id']
        for change in ({'startOffset': 0, 'endOffset': 2, 'quote': '错误'}, {'startOffset': 1},
                       {'quote': '未绑定文字'}, {'content': '   '}, {'parentId': 999}):
            self.ok(self.managers[0].post(f'/api/plan-versions/{version}/comments', json={'content': '修改', **change}), 422)
        root = self.comment(version)
        second = self.upload(activity, '修订正文', baseId=version)['id']
        self.ok(self.mobile[0].post(f'/api/plan-versions/{second}/comments', json={'content': '串版回复', 'parentId': root}), 422)
        reply = self.comment(version, self.mobile[0], parentId=root)
        self.ok(self.mobile[0].post(f'/api/plan-versions/{version}/comments', json={'content': '嵌套回复', 'parentId': reply}), 422)
        self.ok(self.managers[0].post(f'/api/plan-versions/{version}/comments', json={
            'content': '错误格式', 'attachment': {'name': 'script.html', 'base64': base64.b64encode(b'bad').decode()}}), 422)
        self.ok(self.managers[0].put(f'/api/plan-comments/{root}/status', json={'status': 'invalid'}), 422)

    def test_review_attachments_and_deleted_version_are_scoped(self):
        activity = self.activity()
        result = self.upload(activity)
        attachment = {'name': '修改意见.txt', 'base64': base64.b64encode('请补充人员安排'.encode()).decode()}
        root = self.comment(result['id'], attachment=attachment)
        self.assertEqual(self.mobile[0].get(f'/api/plan-comments/{root}/content').content.decode(), '请补充人员安排')
        self.ok(self.mobile[1].get(f'/api/plan-comments/{root}/content'), 404)
        self.ok(self.mobile[0].post(f"/api/plan-versions/{result['id']}/comments", json={
            'content': '成员附件', 'parentId': root, 'attachment': attachment}), 403)
        self.ok(self.owner.delete(f"/api/documents/{result['documentId']}"),409)
        self.ok(self.owner.post(f"/api/plan-versions/{result['id']}/deletion",json={'confirmed':True,'confirmation':'V1','reason':'清理测试版本','expectedStatus':'pending'}))
        self.ok(self.mobile[0].get(f"/api/plan-versions/{result['id']}"), 404)
        self.ok(self.mobile[0].get(f'/api/plan-comments/{root}/content'), 404)
        self.assertTrue(self.ok(self.mobile[0].get(f'/api/activities/{activity}/plan-versions'))[0]['deleted_at'])

    def test_only_latest_approved_version_enters_library_and_retrieval(self):
        activity = self.activity()
        first = self.upload(activity)
        self.assertEqual(self.ok(self.mobile[0].get('/api/documents')), [])
        self.ok(self.managers[0].put(f"/api/documents/{first['documentId']}/decision", json={'approved': True}),409)
        self.ok(self.managers[0].put(f"/api/plan-versions/{first['id']}/decision", json={'approved': True}))
        second = self.upload(activity, '新稿内容', baseId=first['id'])
        self.assertEqual([row['id'] for row in self.ok(self.mobile[0].get('/api/documents'))], [first['documentId']])
        self.ok(self.owner.put(f"/api/plan-versions/{second['id']}/decision", json={'approved': True}))
        self.assertEqual([row['id'] for row in self.ok(self.mobile[0].get('/api/documents'))], [second['documentId']])
        index = self.ok(self.managers[0].post('/api/knowledge-indexes'))
        self.assertEqual([row['id'] for row in index], [second['documentId']])
        self.assertEqual(self.detail(first['id'])['version_number'], 1)
        self.ok(self.owner.put(f"/api/documents/{second['documentId']}", json={'category': '规章制度', 'access': 'members'}), 409)

    def test_concurrent_upload_requires_latest_base_and_cleans_failed_files(self):
        activity = self.activity()
        first = self.upload(activity)
        def submit(index):
            return self.mobile[0].post(f'/api/activities/{activity}/plan-versions', params={
                'name': '新稿.txt', 'revisionNote': str(index), 'baseVersionId': first['id']}, content=b'new version')
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(submit, [1, 2]))
        self.assertEqual(sorted(row.status_code for row in results), [200, 409])
        self.assertEqual(len(self.ok(self.mobile[0].get(f'/api/activities/{activity}/plan-versions'))), 2)
        self.assertEqual(len(list(storage_path('').glob('*'))), 2)
        self.upload(activity, status=409)
        self.assertEqual(len(list(storage_path('').glob('*'))), 2)

    def test_supported_text_formats_and_invalid_upload_cleanup(self):
        activity = self.activity()
        output = io.BytesIO()
        with zipfile.ZipFile(output, 'w') as archive:
            archive.writestr('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>活动预算300元</w:t></w:r></w:p></w:body></w:document>')
        docx = self.ok(self.mobile[0].post(f'/api/activities/{activity}/plan-versions', params={
            'name': '策划案.docx', 'revisionNote': 'Word 首稿'}, content=output.getvalue()))
        self.assertIn('活动预算300元', self.detail(docx['id'])['text_content'])
        markdown = self.upload(activity, '# Markdown 标题\n<script>只作为文字</script>', baseId=docx['id'], name='修订.md')
        from pypdf import PdfWriter
        from pypdf.generic import DictionaryObject, NameObject, DecodedStreamObject
        pdf, pdfOutput = PdfWriter(), io.BytesIO()
        page = pdf.add_blank_page(width=400, height=600)
        font = DictionaryObject({NameObject('/Type'): NameObject('/Font'), NameObject('/Subtype'): NameObject('/Type1'), NameObject('/BaseFont'): NameObject('/Helvetica')})
        page[NameObject('/Resources')] = DictionaryObject({NameObject('/Font'): DictionaryObject({NameObject('/F1'): pdf._add_object(font)})})
        stream = DecodedStreamObject()
        stream.set_data(b'BT /F1 12 Tf 30 550 Td (Planning budget 1500) Tj ET')
        page[NameObject('/Contents')] = pdf._add_object(stream)
        pdf.write(pdfOutput)
        pdfVersion = self.ok(self.mobile[0].post(f'/api/activities/{activity}/plan-versions', params={
            'name': '策划案.pdf', 'revisionNote': 'PDF 版', 'baseVersionId': markdown['id']}, content=pdfOutput.getvalue()))
        self.assertIn('Planning budget 1500', self.detail(pdfVersion['id'])['text_content'])
        for name, content, status in [('空.txt', b'', 422), ('损坏.pdf', b'bad pdf', 422), ('脚本.html', b'bad', 422),
                                      ('超大.txt', b'x' * (8 * 1024 * 1024 + 1), 413)]:
            self.ok(self.mobile[0].post(f'/api/activities/{activity}/plan-versions', params={
                'name': name, 'revisionNote': '错误文件'}, content=content), status)
        self.assertEqual(len(list(storage_path('').glob('*'))), 3)

    def test_member_web_session_never_grants_management_and_logout_revokes(self):
        activity = self.activity()
        credentials = self.ok(self.owner.post('/api/member-account-batches', json={'memberIds': [self.memberIds[0]]}))[0]
        browser = self.client()
        response = browser.post('/api/planning-sessions', json={'username': credentials['username'], 'password': credentials['password']})
        account = self.ok(response)
        self.assertTrue(account['planningOnly'])
        self.assertNotIn('token', account)
        self.assertIn('HttpOnly', response.headers['set-cookie'])
        self.assertEqual(self.ok(browser.get('/api/workspace-sessions/current'))['id'], self.memberIds[0])
        self.upload(activity, client=browser)
        self.ok(browser.get('/api/members'), 401)
        self.ok(browser.get('/api/admin-sessions/current'), 401)
        self.ok(browser.get('/api/retrieval-settings'), 401)
        cookie = browser.cookies.get('stackclub_planning')
        self.ok(browser.delete('/api/planning-sessions/current'))
        browser.cookies.set('stackclub_planning', cookie)
        self.ok(browser.get('/api/workspace-sessions/current'), 401)
        self.ok(browser.get('/api/activity-plans'), 401)
