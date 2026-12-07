"""审批、删除鉴权、报销授权和废弃扣库的回归。"""
import base64
import time
import unittest
from tests.loan_helpers import return_loan
from contextlib import closing
from pathlib import Path
from unittest.mock import patch
from types import SimpleNamespace

from backend.database import connect
from tests import test_regressions as base


class ApprovalTests(unittest.TestCase):
    setUp = base.RegressionTests.setUp
    client = base.RegressionTests.client
    member = base.RegressionTests.member
    member_client = base.RegressionTests.member_client
    ok = base.RegressionTests.ok
    activity = base.RegressionTests.activity

    def upload_pending(self):
        return self.ok(self.managers[0].post('/api/documents', params={'name':'决定.txt','category':'会议记录','access':'members'},
                                           content='团建周六出发'.encode()))['id']

    def test_document_pending_review_department_delete_and_index(self):
        docId = self.upload_pending()
        self.assertEqual(self.ok(self.owner.get('/api/documents')), [])
        self.ok(self.mobile[0].get(f'/api/documents/{docId}/preview'), 404)
        self.assertEqual(self.managers[0].get(f'/api/documents/{docId}/preview').status_code, 200)
        self.ok(self.managers[1].put(f'/api/documents/{docId}/decision', json={'approved':True}), 403)
        self.ok(self.managers[0].put(f'/api/documents/{docId}/decision', json={'approved':False}), 422)
        self.ok(self.managers[0].put(f'/api/documents/{docId}/decision', json={'approved':True}))
        self.assertEqual(self.ok(self.mobile[0].get('/api/documents'))[0]['id'], docId)
        self.assertEqual(self.ok(self.mobile[1].get('/api/documents')), [])
        self.ok(self.owner.post('/api/knowledge-indexes'))
        self.ok(self.managers[1].delete(f'/api/documents/{docId}'), 403)
        self.ok(self.mobile[0].delete(f'/api/documents/{docId}'), 401)
        self.ok(self.managers[0].delete(f'/api/documents/{docId}'))
        self.assertEqual(self.ok(self.owner.get('/api/documents')), [])
        self.ok(self.owner.get(f'/api/documents/{docId}/content'), 404)
        with closing(connect()) as db:
            self.assertIsNotNone(db.execute('SELECT deleted_at FROM documents WHERE id=?',(docId,)).fetchone()[0])
            self.assertEqual(db.execute('SELECT COUNT(*) FROM knowledge_chunks WHERE document_id=?',(docId,)).fetchone()[0],0)

    def test_pending_rejected_and_changed_documents_cannot_enter_ai(self):
        docId = self.upload_pending()
        self.ok(self.owner.put('/api/model-settings',json={'baseUrl':'http://127.0.0.1:9999/v1','modelName':'test'}))
        with patch('backend.services.knowledge.model_client') as model:
            result = self.ok(self.owner.post('/api/knowledge-questions',json={'question':'团建安排'}))
            self.assertEqual(result['sources'],[]); model.assert_not_called()
        self.ok(self.owner.put(f'/api/documents/{docId}/decision', json={'approved':False,'reason':'请补充会议时间'}))
        self.assertEqual(self.ok(self.managers[0].get('/api/document-submissions'))[0]['review_note'],'请补充会议时间')
        self.ok(self.managers[0].put(f'/api/documents/{docId}',json={'category':'会议记录','access':'members'}))
        self.ok(self.owner.put(f'/api/documents/{docId}/decision',json={'approved':True}))
        self.ok(self.managers[0].put(f'/api/documents/{docId}',json={'category':'团建','access':'members'}))
        self.assertEqual(self.ok(self.owner.get('/api/documents')), [])

    def expense(self, client=None, **extra):
        return self.ok((client or self.mobile[0]).post('/api/reimbursements',json={'amountCents':3500,'purpose':'打印海报',**extra}))['id']

    def test_reimbursement_assignment_scope_self_review_and_revocation(self):
        expenseId = self.expense()
        url = f'/api/reimbursements/{expenseId}/status'
        self.ok(self.managers[0].put(url,json={'status':'approved'}),403)
        self.ok(self.owner.put(f'/api/reimbursement-reviewers/{self.memberIds[0]}',json={'enabled':True}))
        self.ok(self.mobile[0].put(url,json={'status':'approved'}),403)
        colleagueExpense = self.expense(self.managers[0])
        self.ok(self.mobile[0].put(f'/api/reimbursements/{colleagueExpense}/status',json={'status':'approved'}))
        with closing(connect()) as db:
            managerId = db.execute("SELECT id FROM members WHERE display_name='部长0'").fetchone()[0]
        self.ok(self.owner.put(f'/api/reimbursement-reviewers/{managerId}',json={'enabled':True}))
        self.assertTrue(next(row for row in self.ok(self.managers[0].get('/api/reimbursements')) if row['id']==expenseId)['can_review'])
        self.ok(self.managers[1].put(url,json={'status':'approved'}),403)
        self.ok(self.managers[0].put(url,json={'status':'rejected'}),422)
        self.ok(self.managers[0].put(url,json={'status':'rejected','reason':'缺少发票'}))
        row=next(row for row in self.ok(self.mobile[0].get('/api/reimbursements')) if row['id']==expenseId)
        self.assertEqual((row['status'],row['review_note']),('rejected','缺少发票'))
        second = self.expense()
        self.ok(self.owner.put(f'/api/reimbursement-reviewers/{managerId}',json={'enabled':False}))
        self.ok(self.managers[0].put(f'/api/reimbursements/{second}/status',json={'status':'approved'}),403)
        self.ok(self.owner.put(f'/api/reimbursements/{second}/status',json={'status':'approved'}))
        own = self.expense(self.owner, departmentId=self.departments[0])
        self.ok(self.owner.put(f'/api/reimbursements/{own}/status',json={'status':'approved'}),403)

    def test_multiple_reimbursement_files_and_attachment_permissions(self):
        attachments=[{'name':'发票.png','base64':base64.b64encode(b'image-example').decode()},
                     {'name':'说明.txt','base64':base64.b64encode(b'explanation').decode()}]
        expenseId=self.expense(attachments=attachments)
        files=self.ok(self.mobile[0].get('/api/reimbursements'))[0]['files']
        self.assertEqual(len(files),2)
        self.assertEqual(self.mobile[0].get(f"/api/reimbursement-files/{files[0]['id']}").content,b'image-example')
        self.ok(self.managers[0].get(f"/api/reimbursement-files/{files[0]['id']}"),404)
        with closing(connect()) as db:
            managerId=db.execute("SELECT id FROM members WHERE display_name='部长0'").fetchone()[0]
        self.ok(self.owner.put(f'/api/reimbursement-reviewers/{managerId}',json={'enabled':True}))
        self.assertEqual(self.managers[0].get(f"/api/reimbursement-files/{files[0]['id']}?preview=true").status_code,200)
        self.ok(self.mobile[1].get(f"/api/reimbursement-files/{files[0]['id']}"),404)
        self.ok(self.mobile[0].post('/api/reimbursements',json={'amountCents':100,'purpose':'测试','attachments':attachments*3}),422)
        self.assertEqual(len(self.ok(self.mobile[0].get('/api/reimbursements'))),1)

    def test_disposal_cannot_consume_borrowed_inventory(self):
        self.ok(self.owner.post('/api/inventory',json={'name':'音箱','quantity':5}))
        resourceId=self.ok(self.owner.get('/api/inventory'))[0]['id']
        loanId=self.ok(self.mobile[0].post('/api/loans',json={'resourceId':resourceId,'quantity':3,'purpose':'活动'}))['id']
        self.ok(self.owner.put(f'/api/loans/{loanId}/status',json={'status':'approved'}))
        body={'resourceId':resourceId,'quantity':3,'reason':'损坏'}
        self.ok(self.owner.post('/api/inventory-disposal-requests',json=body),409)
        self.ok(self.managers[0].post('/api/inventory-disposals',json=body),403)
        self.ok(self.owner.post('/api/inventory-disposals',json=body|{'quantity':2}),410)
        requestId=self.ok(self.owner.post('/api/inventory-disposal-requests',json=body|{'quantity':2}))['id']
        self.ok(self.owner.post('/api/inventory-disposal-review-batches',json={'ids':[requestId],'status':'approved'}))
        row=self.ok(self.owner.get('/api/inventory'))[0]
        self.assertEqual((row['quantity'],row['available']),(3,0))
        self.assertEqual(self.ok(self.owner.get('/api/inventory-disposals'))[0]['reason'],'损坏')
        self.ok(return_loan(self.mobile[0],loanId,self.owner))
        self.assertEqual(self.ok(self.owner.get('/api/inventory'))[0]['available'],3)

    def test_generated_inventory_workbook_imports_once(self):
        response=self.owner.get('/api/inventory-examples')
        self.assertEqual(response.status_code,200)
        data=self.ok(self.owner.post('/api/inventory-imports',content=response.content))
        self.assertEqual(data['count'],8)
        self.ok(self.owner.post('/api/inventory-imports',content=response.content),422)
        self.assertEqual(len(self.ok(self.owner.get('/api/inventory'))),8)

    def test_pending_loans_are_visible_and_review_flags_follow_department_scope(self):
        self.ok(self.owner.post('/api/inventory',json={'name':'审批测试相机','quantity':5}))
        resourceId=self.ok(self.owner.get('/api/inventory'))[0]['id']
        loanIds=[self.ok(client.post('/api/loans',json={'resourceId':resourceId,'quantity':1,'purpose':'活动拍摄'}))['id']
                 for client in self.mobile]
        ownerRows=self.ok(self.owner.get('/api/loans'))
        self.assertEqual({row['id'] for row in ownerRows if row['can_review']},set(loanIds))
        departmentRows=self.ok(self.managers[0].get('/api/loans'))
        self.assertEqual([row['id'] for row in departmentRows],[loanIds[0]])
        self.assertTrue(departmentRows[0]['can_review'])
        self.assertFalse(self.ok(self.mobile[0].get('/api/loans'))[0]['can_review'])
        self.ok(self.managers[1].put(f'/api/loans/{loanIds[0]}/status',json={'status':'approved'}),403)
        self.ok(self.managers[0].put(f'/api/loans/{loanIds[0]}/status',json={'status':'approved'}))
        approved=self.ok(self.managers[0].get('/api/loans'))[0]
        self.assertEqual(approved['status'],'approved')
        self.assertFalse(approved['can_review'])
        self.assertFalse(approved['can_return'])
        self.ok(return_loan(self.mobile[0],loanIds[0],self.managers[0]))
        self.assertFalse(self.ok(self.managers[0].get('/api/loans'))[0]['can_return'])

    def test_assets_manager_can_see_and_review_cross_department_loans(self):
        memberId=self.member('借用管理员',self.departments[0])
        self.ok(self.owner.put(f'/api/members/{memberId}/manager-credentials',json={
            'username':'loan-assets','password':'integration-password','assignment':'assets'}))
        asset=self.client()
        self.ok(asset.post('/api/admin-sessions',json={'username':'loan-assets','password':'integration-password'}))
        self.ok(self.owner.post('/api/inventory',json={'name':'跨部门音箱','quantity':2}))
        resourceId=self.ok(self.owner.get('/api/inventory'))[0]['id']
        loanId=self.ok(self.mobile[1].post('/api/loans',json={'resourceId':resourceId,'quantity':2,'purpose':'其他部门活动'}))['id']
        rows=self.ok(asset.get('/api/loans'))
        self.assertEqual([row['id'] for row in rows],[loanId])
        self.assertTrue(rows[0]['can_review'])
        self.ok(asset.put(f'/api/loans/{loanId}/status',json={'status':'approved'}))
        self.assertEqual(self.ok(asset.get('/api/inventory'))[0]['available'],0)
        self.ok(return_loan(self.managers[0],loanId),403)
        self.ok(return_loan(asset,loanId),403)
        self.ok(return_loan(self.mobile[1],loanId,asset))
        self.assertEqual(self.ok(asset.get('/api/inventory'))[0]['available'],2)

    def test_assets_specialist_can_dispose_but_not_unassigned_reimbursements(self):
        memberId=self.member('物资专员',self.departments[0])
        self.ok(self.owner.put(f'/api/members/{memberId}/manager-credentials',json={
            'username':'asset-manager','password':'integration-password','assignment':'assets'}))
        asset=self.client()
        self.ok(asset.post('/api/admin-sessions',json={'username':'asset-manager','password':'integration-password'}))
        self.ok(self.owner.post('/api/inventory',json={'name':'相机','quantity':2}))
        resourceId=self.ok(asset.get('/api/inventory'))[0]['id']
        requestId=self.ok(asset.post('/api/inventory-disposal-requests',json={'resourceId':resourceId,'quantity':1,'reason':'镜头破损'}))['id']
        self.ok(asset.post('/api/inventory-disposal-review-batches',json={'ids':[requestId],'status':'approved'}))
        expenseId=self.expense()
        self.ok(asset.put(f'/api/reimbursements/{expenseId}/status',json={'status':'approved'}),403)
        self.ok(self.owner.put(f'/api/reimbursement-reviewers/{memberId}',json={'enabled':True}))
        self.ok(asset.put(f'/api/reimbursements/{expenseId}/status',json={'status':'approved'}))
