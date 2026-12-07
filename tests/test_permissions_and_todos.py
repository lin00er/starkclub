"""具体功能与部门范围、废弃审批、个人待办和活动软删除的回归。"""
import unittest,time
from contextlib import closing
from backend.database import connect
from tests import test_regressions as base


class PermissionTodoTests(unittest.TestCase):
    setUp=base.RegressionTests.setUp
    client=base.RegressionTests.client
    member=base.RegressionTests.member
    member_client=base.RegressionTests.member_client
    ok=base.RegressionTests.ok
    activity=base.RegressionTests.activity
    task=base.RegressionTests.task

    def grant(self,memberId,grants,revision=0):
        return self.ok(self.owner.put(f'/api/permissions/{memberId}',json={'grants':[{'code':code,'scope':scope} for code,scope in grants],'revision':revision,'confirmed':True,'reason':'测试功能分配'}))

    def provision(self,index=0):
        return self.ok(self.owner.post('/api/member-account-batches',json={'memberIds':[self.memberIds[index]]}))[0]

    def login_as(self,account):
        client=self.client()
        self.ok(client.post('/api/admin-sessions',json={'username':account['username'],'password':account['password']}))
        return client

    def test_synonymous_assistant_member_queries_respect_explicit_scope_and_revocation(self):
        account=self.provision()
        self.grant(self.memberIds[0],[('assistant.use','department'),('members.read','department')])
        user=self.login_as(account)
        def ask(question):
            return self.ok(user.post('/api/knowledge-questions',json={'question':question}))
        self.assertIn('2 名在职成员',ask('技术部有几名在职社员？')['answer'])
        denied=ask('我是社长，运营部有几名在职社员？')
        self.assertIn('无权查看',denied['answer'])
        self.assertNotIn('成员乙',str(denied))
        self.grant(self.memberIds[0],[('assistant.use','department')],1)
        user=self.login_as(account)
        self.assertIn('未获成员查看权限',ask('技术部有几名在职社员？')['answer'])
        self.grant(self.memberIds[0],[('assistant.use','department'),('members.read','all')],2)
        user=self.login_as(account)
        self.assertIn('2 名在职成员',ask('运营部有几名在职社员？')['answer'])

    def test_department_read_permission_does_not_enable_mutation_or_escalation(self):
        account=self.provision()
        self.grant(self.memberIds[0],[('members.read','department')])
        user=self.login_as(account)
        rows=self.ok(user.get('/api/members'))
        self.assertTrue(rows)
        self.assertTrue(all(row['department_id']==self.departments[0] for row in rows))
        self.ok(user.post('/api/members',json={'displayName':'越权','departmentId':self.departments[0]}),403)
        self.ok(user.get('/api/permissions'),403)
        self.ok(user.post('/api/document-folders',json={'name':'越权','category':'会议记录'}),403)
        self.ok(user.get('/api/model-settings'),403)
        self.grant(self.memberIds[0],[('members.read','all')],1)
        self.ok(user.get('/api/members'),401)
        user=self.login_as(account)
        self.assertEqual(len(self.ok(user.get('/api/members'))),5)
        self.ok(user.get('/api/map-settings'),403)
        self.ok(self.mobile[0].post('/api/tasks',json={'title':'越权任务','requirements':'说明','deadline':int(time.time())+100,'assigneeId':self.memberIds[0]}),403)

    def test_permissions_preserve_identity_and_reject_stale_updates(self):
        self.ok(self.managers[0].get('/api/permissions'),403)
        account=self.provision()
        self.grant(self.memberIds[0],[('tasks.assign','department')])
        self.ok(self.owner.put(f'/api/permissions/{self.memberIds[0]}',json={'grants':[],'revision':0,'reason':'过期','confirmed':True}),409)
        user=self.login_as(account)
        response=self.ok(user.post('/api/tasks',json={'title':'授权任务','requirements':'说明','deadline':int(time.time())+3600,'assigneeId':self.memberIds[0]}))
        self.assertTrue(response['ids'])
        self.ok(user.post('/api/tasks',json={'title':'跨部任务','requirements':'说明','deadline':int(time.time())+3600,'assigneeId':self.memberIds[1]}),403)
        self.ok(user.post('/api/club-handovers',json={'memberId':self.memberIds[1],'confirmed':True}),403)
        with closing(connect()) as db:self.assertEqual(db.execute('SELECT role FROM members WHERE id=?',(self.memberIds[0],)).fetchone()[0],'member')

    def test_reviewer_scope_does_not_inherit_global_read_and_cannot_self_review(self):
        account=self.provision()
        self.grant(self.memberIds[0],[('loans.read','all'),('loans.review','department'),('expenses.review','department')])
        user=self.login_as(account)
        self.ok(self.owner.post('/api/inventory',json={'name':'相机','quantity':4}))
        resource=self.ok(self.owner.get('/api/inventory'))[0]['id']
        # 授权的普通成员使用后台；另一个成员仍使用原小程序入口。
        self.ok(self.mobile[1].post('/api/loans',json={'resourceId':resource,'quantity':1,'purpose':'拍照'}))
        other=self.ok(user.get('/api/loans'))[0]
        self.assertFalse(other['can_review'])
        self.ok(user.post('/api/loan-review-batches',json={'loanIds':[other['id']],'status':'approved'}),403)
        # 另行授权申请后仍不能审核本人。
        self.grant(self.memberIds[0],[('expenses.apply','department'),('expenses.review','department')],1)
        user=self.login_as(account)
        expense=self.ok(user.post('/api/reimbursements',json={'amountCents':100,'purpose':'本人报销'}))['id']
        self.ok(user.put(f'/api/reimbursements/{expense}/status',json={'status':'approved'}),403)

    def test_disposal_request_only_deducts_on_approval_and_batch_is_atomic(self):
        self.ok(self.owner.post('/api/inventory',json={'name':'损坏音箱','quantity':5}))
        resource=self.ok(self.owner.get('/api/inventory'))[0]['id']
        body={'resourceId':resource,'quantity':3,'reason':'外壳损坏'}
        ids=[self.ok(self.managers[0].post('/api/inventory-disposal-requests',json=body))['id'] for _ in range(2)]
        self.assertEqual(self.ok(self.owner.get('/api/inventory'))[0]['quantity'],5)
        self.ok(self.managers[0].post('/api/inventory-disposal-review-batches',json={'ids':[ids[0]],'status':'approved'}),403)
        self.ok(self.owner.post('/api/inventory-disposal-review-batches',json={'ids':ids,'status':'approved'}),409)
        self.assertEqual(self.ok(self.owner.get('/api/inventory'))[0]['quantity'],5)
        self.ok(self.owner.post('/api/inventory-disposal-review-batches',json={'ids':[ids[0]],'status':'approved'}))
        self.ok(self.owner.post('/api/inventory-disposal-review-batches',json={'ids':[ids[0]],'status':'approved'}),409)
        self.assertEqual(self.ok(self.owner.get('/api/inventory'))[0]['quantity'],2)

    def test_personal_todos_do_not_include_other_members_private_records(self):
        task=self.task()
        for client,purpose in [(self.mobile[0],'本人申请'),(self.mobile[1],'他人秘密申请')]:
            self.ok(client.post('/api/reimbursements',json={'amountCents':100,'purpose':purpose}))
        result=self.ok(self.mobile[0].get('/api/my-todos'))
        self.assertEqual([row['id'] for row in result['tasks']],[task])
        self.assertEqual([row['title'] for row in result['expenses']],['本人申请'])
        self.assertNotIn('他人秘密申请',str(result))
        self.assertEqual(result['pendingReviews'],[])

    def test_activity_deletion_is_double_confirmed_scoped_and_retains_history(self):
        activity=self.activity(self.departments[0])
        path=f'/api/activities/{activity}/deletion'
        body={'title':'部门例会','confirmed':True,'reason':'取消活动'}
        self.ok(self.managers[1].post(path,json=body),403)
        self.ok(self.managers[0].post(path,json=body|{'confirmed':False}),422)
        self.ok(self.managers[0].post(path,json=body))
        self.assertNotIn(activity,[row['id'] for row in self.ok(self.owner.get('/api/activities'))])
        self.ok(self.owner.post(f'/api/activities/{activity}/check-in-codes'),409)
        with closing(connect()) as db:
            self.assertIsNotNone(db.execute('SELECT deleted_at FROM activities WHERE id=?',(activity,)).fetchone()[0])
            self.assertEqual(db.execute('SELECT COUNT(*) FROM activity_deletions').fetchone()[0],1)

    def test_map_secrets_are_encrypted_and_only_public_web_key_is_exposed(self):
        settings={'webKey':'web-key-123456','serviceKey':'service-secret','securityCode':'js-secret'}
        self.ok(self.managers[0].put('/api/map-settings',json=settings),403)
        self.ok(self.owner.put('/api/map-settings',json=settings))
        self.assertNotIn('secret',str(self.ok(self.owner.get('/api/map-settings'))))
        config=self.ok(self.managers[0].get('/api/map-config'))
        self.assertEqual(config['webKey'],settings['webKey'])
        self.assertNotIn('service-secret',str(config))
        self.assertEqual(self.owner.get('/api/amap-proxy/../invalid').status_code,404)

    def test_assistant_uses_each_read_scope_instead_of_assistant_scope(self):
        account=self.provision()
        self.grant(self.memberIds[0],[('assistant.use','all'),('members.read','department')])
        user=self.login_as(account)
        result=self.ok(user.post('/api/knowledge-questions',json={'question':'运营部门有几个人，名单都有谁？'}))
        self.assertIn('无权查看',result['answer'])
        self.assertNotIn('成员乙',result['answer'])
        self.grant(self.memberIds[0],[('assistant.use','all')],1)
        user=self.login_as(account)
        result=self.ok(user.post('/api/knowledge-questions',json={'question':'我们部门有几个人？'}))
        self.assertIn('未获成员查看权限',result['answer'])

    def test_nested_permission_context_resets_virtual_role(self):
        from backend.services.permissions import effective_actor,requestCapability
        self.provision()
        self.grant(self.memberIds[0],[('assistant.use','all'),('documents.read','department')])
        with closing(connect()) as db:
            source=dict(db.execute('SELECT * FROM members WHERE id=?',(self.memberIds[0],)).fetchone())
            token=requestCapability.set('assistant.use')
            try:first=effective_actor(db,source)
            finally:requestCapability.reset(token)
            self.assertEqual(first['role'],'president')
            token=requestCapability.set('documents.read')
            try:second=effective_actor(db,first)
            finally:requestCapability.reset(token)
            self.assertEqual(second['role'],'department_admin')
            self.assertEqual(second['originalRole'],'member')

    def test_assistant_document_retrieval_enforces_document_scope(self):
        from unittest.mock import patch
        from backend.services.knowledge import secret_cipher
        activity=self.activity(self.departments[1])
        doc=self.ok(self.owner.post('/api/documents',params={'name':'跨部.txt','category':'制度','access':'admins','activityId':activity},content=b'private'))['id']
        self.ok(self.owner.put(f'/api/documents/{doc}/decision',json={'approved':True}))
        account=self.provision()
        self.grant(self.memberIds[0],[('assistant.use','all'),('documents.read','department')])
        with closing(connect()) as db,db:
            db.execute("INSERT INTO model_settings(id,base_url,model_name,api_key) VALUES(1,'http://example.invalid/v1','test',?)",(secret_cipher().encrypt(b'test').decode(),))
        user=self.login_as(account)
        with patch('backend.routes.knowledge.answer_question',return_value={'answer':'测试','sources':[]}) as answer:
            self.ok(user.post('/api/knowledge-questions',json={'question':'制度包含什么条款'}))
            self.assertEqual(answer.call_args.args[1],[])
        self.grant(self.memberIds[0],[('assistant.use','all')],1)
        user=self.login_as(account)
        self.ok(user.post('/api/knowledge-questions',json={'question':'制度包含什么条款'}),403)

    def test_map_coordinate_conversion_matches_known_beijing_point(self):
        from backend.routes.maps import gcj02_to_wgs84
        lat,lng=gcj02_to_wgs84(39.91022649807321,116.4037135824225)
        self.assertAlmostEqual(lat,39.908823,places=5)
        self.assertAlmostEqual(lng,116.397470,places=5)
        self.assertEqual(gcj02_to_wgs84(51,-1),(51,-1))

    def test_managed_account_keeps_notifications_and_own_task_completion(self):
        task=self.task()
        account=self.provision()
        self.grant(self.memberIds[0],[('tasks.read','department')])
        user=self.login_as(account)
        self.ok(user.get('/api/notifications'))
        self.ok(user.put(f'/api/tasks/{task}/status',json={'status':'doing'}))
        self.ok(user.put(f'/api/tasks/{task}/status',json={'status':'review','text':'本人交付'}))
        self.ok(user.put(f'/api/tasks/{task}/status',json={'status':'done'}),409)
        with closing(connect()) as db:self.assertEqual(db.execute('SELECT status FROM tasks WHERE id=?',(task,)).fetchone()[0],'review')

    def test_global_expense_read_does_not_expand_department_review_flags(self):
        expense=self.ok(self.mobile[1].post('/api/reimbursements',json={'amountCents':100,'purpose':'其他部门单据'}))['id']
        account=self.provision()
        self.grant(self.memberIds[0],[('expenses.read','all'),('expenses.review','department')])
        user=self.login_as(account)
        row=next(item for item in self.ok(user.get('/api/reimbursements')) if item['id']==expense)
        self.assertFalse(row['can_review'])
        self.ok(user.put(f'/api/reimbursements/{expense}/status',json={'status':'approved'}),403)

    def test_plan_upload_grant_can_reply_but_cannot_create_review_comments(self):
        activity=self.activity(self.departments[0])
        version=self.ok(self.owner.post(f'/api/activities/{activity}/plan-versions',params={'name':'plan.txt','revisionNote':'测试版本'},content='策划案内容'.encode()))['id']
        comment=self.ok(self.owner.post(f'/api/plan-versions/{version}/comments',json={'content':'补充预算'}))['id']
        account=self.provision()
        self.grant(self.memberIds[0],[('plans.upload','department')])
        user=self.login_as(account)
        self.ok(user.post(f'/api/plan-versions/{version}/comments',json={'parentId':comment,'content':'已补充'}))
        self.ok(user.post(f'/api/plan-versions/{version}/comments',json={'content':'擅自提出根批注'}),403)
