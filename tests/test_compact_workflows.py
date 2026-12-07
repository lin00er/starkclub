"""批量授权与多面试者多轮审阅回归；模型为本地替身，不发送真实简历。"""
import json,unittest
from contextlib import closing
from types import SimpleNamespace
from unittest.mock import patch
from backend.database import connect
from tests import test_permissions_and_todos as permissionTests
from tests import test_regressions as base


class CompactWorkflowTests(unittest.TestCase):
    setUp=base.RegressionTests.setUp
    client=base.RegressionTests.client
    member=base.RegressionTests.member
    member_client=base.RegressionTests.member_client
    ok=base.RegressionTests.ok
    application=base.RegressionTests.application
    provision=permissionTests.PermissionTodoTests.provision
    grant=permissionTests.PermissionTodoTests.grant
    login_as=permissionTests.PermissionTodoTests.login_as

    def batch(self,ids,code='members.read',scope='department',revisions=None):
        return {'targets':[{'memberId':item,'revision':(revisions or {}).get(item,0)} for item in ids],
                'grant':{'code':code,'scope':scope},'reason':'批量测试','confirmed':True}

    def configure_model(self):
        self.ok(self.owner.put('/api/model-settings',json={'baseUrl':'http://model.invalid/v1','modelName':'shared-test'}))

    def test_bulk_permission_validates_every_target_before_any_change(self):
        self.provision()
        body=self.batch(self.memberIds)
        self.ok(self.managers[0].post('/api/permission-batches',json=body),403)
        self.ok(self.owner.post('/api/permission-batches',json=body),409)
        with closing(connect()) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM permission_profiles').fetchone()[0],0)
            self.assertFalse(db.execute('SELECT 1 FROM admin_credentials WHERE id=?',(self.memberIds[0],)).fetchone())
        self.provision(1)
        result=self.ok(self.owner.post('/api/permission-batches',json=body))
        self.assertEqual(result['count'],2)
        with closing(connect()) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM permission_audits').fetchone()[0],2)
            self.assertTrue(all(row[0]=='member' for row in db.execute('SELECT role FROM members WHERE id IN (?,?)',self.memberIds)))

    def test_bulk_permission_preserves_custom_grants_and_rejects_stale_batches(self):
        for i in range(2):self.provision(i)
        self.grant(self.memberIds[0],[('members.read','all'),('tasks.read','department')])
        body=self.batch(self.memberIds,revisions={self.memberIds[0]:1})
        self.ok(self.owner.post('/api/permission-batches',json=body))
        with closing(connect()) as db:
            row=db.execute('SELECT * FROM permission_profiles WHERE id=?',(self.memberIds[0],)).fetchone()
            self.assertEqual({item['code']:item['scope'] for item in json.loads(row['grants_json'])},{'members.read':'all','tasks.read':'department'})
        self.ok(self.owner.post('/api/permission-batches',json=body),409)
        with closing(connect()) as db:self.assertEqual(db.execute('SELECT revision FROM permission_profiles WHERE id=?',(self.memberIds[1],)).fetchone()[0],1)
        self.ok(self.owner.post('/api/permission-batches',json=self.batch([self.memberIds[0]],'governance')),422)
        self.ok(self.owner.post('/api/permission-batches',json=self.batch([self.memberIds[0]],'inventory.manage','department',{self.memberIds[0]:2})),422)

    def test_resume_conversation_has_selected_materials_and_server_history(self):
        ids=[self.application(),self.application()]
        other=self.application()
        with closing(connect()) as db,db:
            db.execute('UPDATE applications SET display_name=?,introduction=? WHERE id=?',('乙面试者','擅长摄影',ids[1]))
            db.execute('UPDATE applications SET introduction=? WHERE id=?',('未选择的私密简历',other))
        self.configure_model()
        session=self.ok(self.owner.post('/api/recruitment-review-sessions',json={'applicationIds':ids}))
        path=f"/api/recruitment-review-sessions/{session['id']}/messages"
        with patch('backend.services.knowledge.model_client') as model:
            model.return_value.invoke.return_value=SimpleNamespace(content='第一轮意见：需核实经验')
            first=self.ok(self.owner.post(path,json={'question':'逐人列出活动经验','revision':0}))
            payload=str(model.return_value.invoke.call_args.args[0])
            self.assertIn('乙面试者',payload)
            self.assertIn('有摄影和活动策划经验',payload)
            self.assertNotIn('未选择的私密简历',payload)
            self.assertEqual(first['revision'],1)
            model.return_value.invoke.return_value=SimpleNamespace(content='第二轮追问建议')
            second=self.ok(self.owner.post(path,json={'question':'继续针对摄影准备追问','revision':1}))
            self.assertIn('第一轮意见',str(model.return_value.invoke.call_args.args[0]))
            self.assertIn('逐人列出活动经验',str(model.return_value.invoke.call_args.args[0]))
            self.assertEqual(len(second['messages']),4)
            self.ok(self.owner.post(path,json={'question':'旧版本','revision':0}),409)
        loaded=self.ok(self.owner.get(f"/api/recruitment-review-sessions/{session['id']}"))
        self.assertEqual(loaded['messages'],second['messages'])
        self.assertEqual(len(loaded['candidates']),2)
        self.assertTrue(all(item['status']=='applied' for item in self.ok(self.owner.get('/api/applications'))))

    def test_resume_failures_and_access_do_not_write_messages_or_expose_secrets(self):
        item=self.application();self.configure_model()
        session=self.ok(self.owner.post('/api/recruitment-review-sessions',json={'applicationIds':[item]}))
        path=f"/api/recruitment-review-sessions/{session['id']}"
        self.ok(self.managers[0].get(path),403)
        self.ok(self.mobile[0].post(path+'/messages',json={'question':'越权','revision':0}),401)
        with patch('backend.services.knowledge.model_client',side_effect=RuntimeError('secret-token')):
            response=self.owner.post(path+'/messages',json={'question':'审阅简历','revision':0})
            self.ok(response,502);self.assertNotIn('secret-token',response.text)
        self.assertEqual(self.ok(self.owner.get(path))['messages'],[])
        account=self.provision();self.grant(self.memberIds[0],[('recruitment.manage','all')])
        reviewer=self.login_as(account)
        self.ok(reviewer.get(path),404)
        own=self.ok(reviewer.post('/api/recruitment-review-sessions',json={'applicationIds':[item]}))
        self.assertNotEqual(own['id'],session['id'])

    def test_resume_rechecks_revoked_permission_after_model_returns(self):
        item=self.application();self.configure_model()
        account=self.provision();self.grant(self.memberIds[0],[('recruitment.manage','all')])
        reviewer=self.login_as(account)
        session=self.ok(reviewer.post('/api/recruitment-review-sessions',json={'applicationIds':[item]}))
        def revoke(_):
            self.grant(self.memberIds[0],[],1)
            return SimpleNamespace(content='不应保存的回答')
        with patch('backend.services.knowledge.model_client') as model:
            model.return_value.invoke.side_effect=revoke
            self.ok(reviewer.post(f"/api/recruitment-review-sessions/{session['id']}/messages",json={'question':'列出经历','revision':0}),401)
        with closing(connect()) as db:self.assertEqual(db.execute('SELECT COUNT(*) FROM resume_review_messages').fetchone()[0],0)
