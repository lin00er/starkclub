"""成员日常资料上传固定本人部门、指定审核人及待审状态，不扩大管理权限。"""
import base64
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from backend.database import connect
from backend.services.permissions import PermissionDenied
from tests import test_regressions as base
from tests import test_permissions_and_todos as permissionTests


class MemberDocumentSubmissionTests(unittest.TestCase):
    setUp = base.RegressionTests.setUp
    client = base.RegressionTests.client
    member = base.RegressionTests.member
    member_client = base.RegressionTests.member_client
    ok = base.RegressionTests.ok
    grant = permissionTests.PermissionTodoTests.grant

    def payload(self, **extra):
        with closing(connect()) as db:
            reviewerId = db.execute("SELECT id FROM members WHERE role='department_admin' AND department_id=?", (self.departments[0],)).fetchone()['id']
        return {'category': '会议记录', 'reviewerId': reviewerId,
                'attachment': {'name': '部门会议.txt', 'base64': base64.b64encode('参会记录'.encode()).decode()}, **extra}

    def test_member_submission_is_pending_private_to_department_and_reviewable(self):
        response = self.ok(self.mobile[0].post('/api/member-document-submissions', json=self.payload()))
        documentId = response['id']
        self.assertEqual(response['status'], 'pending')
        with closing(connect()) as db:
            document = dict(db.execute('SELECT * FROM documents WHERE id=?', (documentId,)).fetchone())
        self.assertEqual(document['owner_id'], self.memberIds[0])
        self.assertEqual(document['department_id'], self.departments[0])
        self.assertEqual(document['access'], 'members')
        self.assertEqual(document['is_template'], 0)
        self.assertEqual(self.ok(self.mobile[0].get('/api/documents')), [])
        self.assertEqual(self.ok(self.mobile[0].get('/api/my-todos'))['documents'][0]['status'], 'pending')
        self.assertEqual(self.mobile[0].get(f'/api/documents/{documentId}/content').status_code, 200)
        self.ok(self.mobile[1].get(f'/api/documents/{documentId}/content'), 404)
        self.ok(self.managers[1].put(f'/api/documents/{documentId}/decision', json={'approved': True}), 403)
        self.ok(self.managers[0].put(f'/api/documents/{documentId}/decision', json={'approved': True}))
        self.assertEqual(self.ok(self.mobile[0].get('/api/documents'))[0]['id'], documentId)
        self.assertEqual(self.ok(self.mobile[1].get('/api/documents')), [])

    def test_rejects_tampering_reviewer_self_and_revoked_feature(self):
        self.ok(self.guest.post('/api/member-document-submissions', json=self.payload()), 401)
        for key, value in [('departmentId', self.departments[1]), ('isTemplate', True), ('access', 'admins'), ('activityId', 999)]:
            self.ok(self.mobile[0].post('/api/member-document-submissions', json=self.payload(**{key: value})), 422)
        self.ok(self.mobile[0].post('/api/member-document-submissions', json=self.payload(reviewerId=self.memberIds[0])), 403)
        otherId = self.ok(self.managers[1].get('/api/admin-sessions/current'))['id']
        self.ok(self.mobile[0].post('/api/member-document-submissions', json=self.payload(reviewerId=otherId)), 403)
        self.ok(self.owner.post('/api/member-account-batches', json={'memberIds': [self.memberIds[0]]}))
        self.grant(self.memberIds[0], [('documents.read', 'department')])
        self.ok(self.mobile[0].post('/api/member-document-submissions', json=self.payload()), 403)
        self.grant(self.memberIds[0], [('documents.upload', 'department')], revision=1)
        self.ok(self.mobile[0].post('/api/member-document-submissions', json=self.payload()))

    def test_rejected_file_or_failed_assignment_leaves_no_document_or_file(self):
        for attachment in [{'name': '../越界.txt', 'base64': 'b2s='}, {'name': '运行.exe', 'base64': 'b2s='}, {'name': '资料.txt', 'base64': '!!!!'}]:
            self.ok(self.mobile[0].post('/api/member-document-submissions', json=self.payload(attachment=attachment)), 422)
        with patch('backend.routes.documents.assign_reviewer', side_effect=PermissionDenied('权限变化')):
            self.ok(self.mobile[0].post('/api/member-document-submissions', json=self.payload()), 403)
        with closing(connect()) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM documents').fetchone()[0], 0)
        self.assertEqual(list((Path(self.temp.name) / 'uploads').glob('*')), [])

    def test_unassigned_department_cannot_publish_shared_resource(self):
        with closing(connect()) as db, db:
            db.execute('UPDATE members SET department_id=NULL WHERE id=?', (self.memberIds[0],))
        self.ok(self.mobile[0].post('/api/member-document-submissions', json=self.payload()), 422)


if __name__ == '__main__':
    unittest.main()
