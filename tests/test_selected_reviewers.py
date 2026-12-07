"""指定审核人、范围重验和独立付款登记，全部使用隔离数据库。"""
import base64
import time
import unittest
from contextlib import closing
from backend.database import connect, initialize_database
from tests import test_regressions as base
from tests import test_permissions_and_todos as permissions


class SelectedReviewerTests(unittest.TestCase):
    setUp = base.RegressionTests.setUp
    client = base.RegressionTests.client
    member = base.RegressionTests.member
    member_client = base.RegressionTests.member_client
    ok = base.RegressionTests.ok
    activity = base.RegressionTests.activity
    provision = permissions.PermissionTodoTests.provision
    grant = permissions.PermissionTodoTests.grant
    login_as = permissions.PermissionTodoTests.login_as

    def manager_id(self,index=0):
        with closing(connect()) as db:
            return db.execute("SELECT id FROM members WHERE display_name=?",('部长'+str(index),)).fetchone()[0]

    def resource(self):
        self.ok(self.owner.post('/api/inventory',json={'name':'测试器材','quantity':50}))
        return self.ok(self.owner.get('/api/inventory'))[0]['id']

    def expense(self,reviewerId=None):
        return self.ok(self.mobile[0].post('/api/reimbursements',json={'purpose':'活动材料','amountCents':12550,'reviewerId':reviewerId}))['id']

    def test_only_borrower_can_submit_returns_and_mixed_batch_is_atomic(self):
        resource=self.resource()
        loan=self.ok(self.mobile[0].post('/api/loans',json={'resourceId':resource,'quantity':1,'purpose':'本人借用'}))['id']
        ownLoan=self.ok(self.owner.post('/api/loans',json={'resourceId':resource,'quantity':1,'purpose':'社长本人借用','departmentId':self.departments[0]}))['id']
        for itemId in (loan,ownLoan):
            self.ok(self.owner.put(f'/api/loans/{itemId}/status',json={'status':'approved'}))
        body={'loanIds':[loan],'note':'整单归还','attachments':[{'name':'凭据.txt','base64':base64.b64encode(b'proof').decode()}]}
        for client in (self.owner,self.managers[0],self.mobile[1]):
            self.ok(client.post('/api/loan-return-submissions',json=body),403)
        account=self.provision(1)
        self.grant(self.memberIds[1],[('returns.apply','all'),('loans.read','all')])
        user=self.login_as(account)
        self.ok(user.post('/api/loan-return-submissions',json=body),403)
        rows=self.ok(self.owner.get('/api/loans'))
        self.assertFalse(next(item for item in rows if item['id']==loan)['can_return'])
        self.assertTrue(next(item for item in rows if item['id']==ownLoan)['can_return'])
        self.assertTrue(self.ok(self.mobile[0].get('/api/loans'))[0]['can_return'])
        self.ok(self.owner.post('/api/loan-return-submissions',json=body|{'loanIds':[ownLoan,loan]}),403)
        with closing(connect()) as db:
            for table in ('loan_return_submissions','loan_returns','loan_return_files'):
                self.assertEqual(db.execute('SELECT COUNT(*) FROM '+table).fetchone()[0],0)
        self.ok(self.mobile[0].post('/api/loan-return-submissions',json=body))
        self.ok(self.owner.post('/api/loan-return-submissions',json=body|{'loanIds':[ownLoan]}))
        self.ok(self.mobile[0].post('/api/loan-return-submissions',json=body),409)

    def test_return_history_and_files_follow_ownership_or_live_view_scope(self):
        resource=self.resource()
        returned=[]
        for client in self.mobile:
            loan=self.ok(client.post('/api/loans',json={'resourceId':resource,'quantity':1,'purpose':'部门借用'}))['id']
            self.ok(self.owner.put(f'/api/loans/{loan}/status',json={'status':'approved'}))
            self.ok(client.post('/api/loan-return-submissions',json={'loanIds':[loan],'note':'归还','attachments':[{'name':'凭据.txt','base64':base64.b64encode(b'proof').decode()}]}))
            returned.append(self.ok(client.get('/api/loan-returns'))[0])
        self.assertEqual([item['id'] for item in self.ok(self.mobile[0].get('/api/loan-returns'))],[returned[0]['id']])
        self.assertEqual([item['id'] for item in self.ok(self.managers[0].get('/api/loan-returns'))],[returned[0]['id']])
        fileId=returned[1]['files'][0]['id']
        self.ok(self.mobile[0].get(f'/api/loan-return-files/{fileId}'),404)
        self.ok(self.managers[0].get(f'/api/loan-return-files/{fileId}'),404)
        self.assertEqual(self.owner.get(f'/api/loan-return-files/{fileId}').content,b'proof')
        account=self.provision()
        self.grant(self.memberIds[0],[('loans.read','department')])
        user=self.login_as(account)
        self.assertEqual(len(self.ok(user.get('/api/loan-returns'))),1)
        self.ok(user.get(f'/api/loan-return-files/{fileId}'),404)
        self.grant(self.memberIds[0],[('loans.read','all')],1)
        user=self.login_as(account)
        self.assertEqual(len(self.ok(user.get('/api/loan-returns'))),2)
        self.assertEqual(user.get(f'/api/loan-return-files/{fileId}?preview=true').status_code,200)
        self.grant(self.memberIds[0],[('members.read','department')],2)
        user=self.login_as(account)
        self.ok(user.get('/api/loan-returns'),403)
        self.ok(user.get(f'/api/loan-return-files/{fileId}'),403)

    def test_candidates_respect_live_scope_and_no_expense_self_review(self):
        self.ok(self.owner.put(f'/api/reimbursement-reviewers/{self.manager_id()}',json={'enabled':True}))
        rows=self.ok(self.mobile[0].get('/api/approval-reviewers?kind=expenses'))
        self.assertIn(self.manager_id(),[row['id'] for row in rows]);self.assertNotIn(self.memberIds[0],[row['id'] for row in rows])
        self.ok(self.mobile[0].get('/api/approval-reviewers',params={'kind':'loans','departmentId':self.departments[1]}),403)
        self.ok(self.guest.get('/api/approval-reviewers?kind=loans'),401)
        self.ok(self.mobile[0].get('/api/approval-reviewers?kind=unknown'),422)

    def test_unselected_authorized_reviewer_cannot_review_and_owner_can_fallback(self):
        first=self.manager_id();second=self.member('第二审核人',self.departments[0])
        self.ok(self.owner.put(f'/api/members/{second}/manager-credentials',json={'username':'second','password':'integration-password'}))
        other=self.client();self.ok(other.post('/api/admin-sessions',json={'username':'second','password':'integration-password'}))
        loan=self.ok(self.mobile[0].post('/api/loans',json={'resourceId':self.resource(),'quantity':2,'purpose':'活动','reviewerId':first}))['id']
        self.assertFalse(next(row for row in self.ok(other.get('/api/loans')) if row['id']==loan)['can_review'])
        self.ok(other.put(f'/api/loans/{loan}/status',json={'status':'approved'}),403)
        self.ok(other.post('/api/loan-review-batches',json={'loanIds':[loan],'status':'approved'}),403)
        self.assertFalse(any(row['kind']=='借用审批' for row in self.ok(other.get('/api/my-todos'))['pendingReviews']))
        self.ok(self.owner.put(f'/api/loans/{loan}/status',json={'status':'approved'}))

    def test_invalid_reviewer_rejects_whole_batch_and_no_permission_is_granted(self):
        resource=self.resource()
        for reviewer in (self.manager_id(1),self.memberIds[0],99999):
            self.ok(self.mobile[0].post('/api/loan-application-batches',json={'items':[{'resourceId':resource,'quantity':1}],'purpose':'活动','reviewerId':reviewer}),403)
        self.assertEqual(self.ok(self.owner.get('/api/loans')),[])
        with closing(connect()) as db:self.assertEqual(db.execute('SELECT COUNT(*) FROM permission_profiles').fetchone()[0],0)

    def test_assignment_never_bypasses_revoked_function(self):
        account=self.provision();self.grant(self.memberIds[0],[('loans.review','department'),('loans.apply','department')])
        reviewer=self.login_as(account)
        loan=self.ok(self.mobile[0].post('/api/loans',json={'resourceId':self.resource(),'quantity':1,'purpose':'活动','reviewerId':self.memberIds[0]}))['id']
        self.grant(self.memberIds[0],[('loans.read','department')],1)
        reviewer=self.login_as(account)
        self.ok(reviewer.put(f'/api/loans/{loan}/status',json={'status':'approved'}),403)
        self.ok(self.owner.put(f'/api/loans/{loan}/status',json={'status':'approved'}))

    def test_documents_plans_returns_disposals_all_recheck_selected_reviewer(self):
        resource=self.resource();manager=self.manager_id()
        # 选择社长后，本部门部长原有权限也不能代审。
        doc=self.ok(self.managers[0].post('/api/documents',params={'name':'记录.txt','category':'会议记录','access':'members','reviewerId':1},content='记录'.encode()))['id']
        self.ok(self.managers[0].put(f'/api/documents/{doc}/decision',json={'approved':True}),403)
        self.ok(self.owner.put(f'/api/documents/{doc}/decision',json={'approved':True}))
        activity=self.activity(self.departments[0])
        plan=self.ok(self.mobile[0].post(f'/api/activities/{activity}/plan-versions',params={'name':'策划.txt','revisionNote':'初稿','reviewerId':1},content='策划案正文'.encode()))
        self.assertFalse(self.ok(self.managers[0].get(f"/api/plan-versions/{plan['id']}"))['can_review'])
        self.ok(self.managers[0].put(f"/api/plan-versions/{plan['id']}/decision",json={'approved':True}),403)
        self.ok(self.owner.put(f"/api/plan-versions/{plan['id']}/decision",json={'approved':True}))
        loan=self.ok(self.mobile[0].post('/api/loans',json={'resourceId':resource,'quantity':1,'purpose':'借用','reviewerId':manager}))['id']
        self.ok(self.managers[0].put(f'/api/loans/{loan}/status',json={'status':'approved'}))
        self.ok(self.mobile[0].post('/api/loan-return-submissions',json={'loanIds':[loan],'note':'归还','reviewerId':1,'attachments':[{'name':'凭据.txt','base64':base64.b64encode(b'proof').decode()}]}))
        returned=self.ok(self.owner.get('/api/loan-returns'))[0]['id']
        self.ok(self.managers[0].post('/api/loan-return-review-batches',json={'returnIds':[returned],'status':'approved'}),403)
        self.ok(self.owner.post('/api/loan-return-review-batches',json={'returnIds':[returned],'status':'approved'}))
        disposal=self.ok(self.mobile[0].post('/api/inventory-disposal-requests',json={'resourceId':resource,'quantity':1,'reason':'损坏','reviewerId':1}))['id']
        self.ok(self.managers[0].post('/api/inventory-disposal-review-batches',json={'ids':[disposal],'status':'approved'}),403)
        self.ok(self.owner.post('/api/inventory-disposal-review-batches',json={'ids':[disposal],'status':'approved'}))

    def test_payment_uses_separate_endpoint_and_confirmed_approved_state(self):
        self.ok(self.owner.put(f'/api/reimbursement-reviewers/{self.manager_id()}',json={'enabled':True}))
        expense=self.expense(self.manager_id())
        self.ok(self.managers[0].post(f'/api/reimbursements/{expense}/payment',json={'confirmed':True}),409)
        self.ok(self.managers[0].put(f'/api/reimbursements/{expense}/status',json={'status':'approved'}))
        row=next(item for item in self.ok(self.managers[0].get('/api/reimbursements')) if item['id']==expense)
        self.assertFalse(row['can_review']);self.assertTrue(row['can_pay'])
        self.ok(self.managers[0].put(f'/api/reimbursements/{expense}/status',json={'status':'paid'}),410)
        self.ok(self.managers[0].post(f'/api/reimbursements/{expense}/payment',json={'confirmed':False}),422)
        self.ok(self.mobile[0].post(f'/api/reimbursements/{expense}/payment',json={'confirmed':True}),403)
        self.ok(self.managers[0].post(f'/api/reimbursements/{expense}/payment',json={'confirmed':True}))
        self.ok(self.managers[0].post(f'/api/reimbursements/{expense}/payment',json={'confirmed':True}),409)

    def test_existing_rows_remain_compatible_and_schema_upgrade_preserves_selection(self):
        loan=self.ok(self.mobile[0].post('/api/loans',json={'resourceId':self.resource(),'quantity':1,'purpose':'旧客户端'}))['id']
        initialize_database()
        with closing(connect()) as db:self.assertIsNone(db.execute('SELECT reviewer_id FROM loans WHERE id=?',(loan,)).fetchone()[0])
        self.ok(self.managers[0].put(f'/api/loans/{loan}/status',json={'status':'approved'}))
