"""使用隔离数据库验证凭据找回、默认授权及批量借用的边界。"""
import base64,time,unittest
from contextlib import closing
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from backend.database import connect
from backend.services.admin_auth import digest
from tests import test_regressions as base


class AccountDefaultsTests(unittest.TestCase):
    setUp=base.RegressionTests.setUp
    client=base.RegressionTests.client
    member=base.RegressionTests.member
    member_client=base.RegressionTests.member_client
    ok=base.RegressionTests.ok

    def provision(self,index=0):
        return self.ok(self.owner.post('/api/member-account-batches',json={'memberIds':[self.memberIds[index]]}))[0]

    def policy(self,scope='global',grants=None,revision=0,enabled=True,status=200):
        return self.ok(self.owner.put('/api/permission-defaults/'+str(scope),json={'enabled':enabled,'grants':[{'code':code,'scope':scope} for code,scope in (grants or [])],'revision':revision,'confirmed':True,'reason':'验证默认权限'}),status)

    def issue(self,memberId=None):
        return self.ok(self.owner.post('/api/account-reset-codes',json={'memberId':memberId or self.memberIds[0],'currentPassword':'integration-password','reason':'人工核验通过','confirmed':True}))

    def test_defaults_precedence_new_members_and_empty_policy(self):
        self.assertEqual(self.ok(self.owner.get('/api/permission-defaults'))['policies'],[])
        account=self.provision()
        self.policy(grants=[('members.read','department')])
        user=self.client();self.ok(user.post('/api/admin-sessions',json={'username':account['username'],'password':account['password']}))
        self.assertTrue(all(row['department_id']==self.departments[0] for row in self.ok(user.get('/api/members'))))
        self.ok(user.get('/api/permissions'),403)
        self.policy(self.departments[0],grants=[('inventory.read','all')])
        self.ok(user.get('/api/members'),401)
        self.ok(user.post('/api/admin-sessions',json={'username':account['username'],'password':account['password']}))
        self.ok(user.get('/api/members'),403);self.ok(user.get('/api/inventory'))
        self.ok(self.owner.put('/api/permissions/'+str(self.memberIds[0]),json={'grants':[{'code':'tasks.read','scope':'department'}],'reason':'个人覆盖','confirmed':True}))
        self.policy(self.departments[0],revision=1,grants=[])
        self.ok(user.post('/api/admin-sessions',json={'username':account['username'],'password':account['password']}))
        self.ok(user.get('/api/tasks'));self.ok(user.get('/api/inventory'),403)
        newcomer=self.member('后来加入',self.departments[0])
        with closing(connect()) as db:
            from backend.services.permissions import profile_for
            self.assertEqual(profile_for(db,newcomer),{})
        self.policy(self.departments[0],revision=2,enabled=False)
        with closing(connect()) as db:
            self.assertEqual(profile_for(db,newcomer),{'members.read':'department'})
        self.ok(self.owner.get('/api/permissions'))

    def test_defaults_validate_roles_revisions_and_archived_departments(self):
        self.ok(self.managers[0].get('/api/permission-defaults'),403)
        self.ok(self.mobile[0].put('/api/permission-defaults/global',json={'reason':'越权','confirmed':True}),401)
        self.policy(grants=[('inventory.read','department')],status=422)
        self.policy(grants=[('members.read','department')])
        self.policy(grants=[('members.read','all')],status=409)
        self.ok(self.owner.put('/api/permission-defaults/global',json={'grants':[{'code':'governance','scope':'all'}],'revision':1,'reason':'越权','confirmed':True}),422)
        self.ok(self.owner.delete('/api/departments/'+str(self.departments[1])))
        self.policy(self.departments[1],status=409)
        with closing(connect()) as db:self.assertEqual(db.execute('SELECT COUNT(*) FROM permission_default_audits').fetchone()[0],1)

    def test_change_username_and_password_revokes_both_surfaces(self):
        account=self.provision();self.policy(grants=[('members.read','department')])
        user=self.client();self.ok(user.post('/api/admin-sessions',json={'username':account['username'],'password':account['password']}))
        mobile=self.member_client(self.memberIds[0])
        self.ok(user.put('/api/account-settings',json={'currentPassword':'wrong','username':'new-user'}),403)
        self.ok(user.get('/api/account-settings'))
        self.ok(user.put('/api/account-settings',json={'currentPassword':account['password'],'username':'new-user'}))
        self.ok(user.get('/api/account-settings'),401);self.ok(mobile.get('/api/account-settings'),401)
        self.ok(user.post('/api/admin-sessions',json={'username':'new-user','password':account['password']}))
        self.ok(user.put('/api/account-settings',json={'currentPassword':account['password'],'newPassword':'changed-password','confirmPassword':'not-matching'}),422)
        self.ok(user.put('/api/account-settings',json={'currentPassword':account['password'],'newPassword':'changed-password','confirmPassword':'changed-password'}))
        self.ok(user.post('/api/admin-sessions',json={'username':'new-user','password':account['password']}),401)
        self.ok(user.post('/api/admin-sessions',json={'username':'new-user','password':'changed-password'}))
        self.ok(self.guest.post('/api/member-password-sessions',json={'username':'new-user','password':'changed-password'}))
        with closing(connect()) as db:
            hashes=[db.execute('SELECT password_hash FROM '+table+' WHERE id=?',(self.memberIds[0],)).fetchone()[0] for table in ('admin_credentials','member_credentials')]
            self.assertEqual(hashes[0],hashes[1]);self.assertNotIn('changed-password',hashes[0])

    def test_names_collide_across_credential_tables_and_cannot_target_others(self):
        account=self.provision()
        self.ok(self.mobile[0].put('/api/account-settings',json={'currentPassword':account['password'],'username':'OWNER'}),409)
        self.ok(self.mobile[0].put('/api/account-settings',json={'currentPassword':account['password'],'username':'bad name'}),422)
        self.ok(self.mobile[0].put('/api/account-settings',json={'currentPassword':account['password'],'username':'member-renamed','memberId':self.memberIds[1]}))
        with closing(connect()) as db:self.assertEqual(db.execute('SELECT username FROM admin_credentials WHERE username=?',('owner',)).fetchone()[0],'owner')

    def test_reset_code_is_president_only_hashed_single_use_and_expires(self):
        account=self.provision()
        self.ok(self.managers[0].post('/api/account-reset-codes',json={'memberId':self.memberIds[0],'currentPassword':'integration-password','reason':'越权','confirmed':True}),403)
        result=self.issue();code=result['code']
        self.ok(self.mobile[0].get('/api/account-settings'),401)
        with closing(connect()) as db:self.assertEqual(db.execute('SELECT token_hash FROM account_reset_tokens').fetchone()[0],digest(code))
        payload={'resetCode':code,'newPassword':'new-password','confirmPassword':'new-password'}
        self.ok(self.guest.post('/api/account-recoveries/reset-code',json=payload))
        self.ok(self.guest.post('/api/account-recoveries/reset-code',json=payload),403)
        self.ok(self.guest.post('/api/member-password-sessions',json={'username':account['username'],'password':'new-password'}))
        other=self.issue()
        with closing(connect()) as db,db:db.execute('UPDATE account_reset_tokens SET expires_at=0 WHERE used_at IS NULL')
        self.ok(self.guest.post('/api/account-recoveries/reset-code',json={**payload,'resetCode':other['code']}),403)
        self.ok(self.owner.post('/api/account-reset-codes',json={'memberId':1,'currentPassword':'integration-password','reason':'自重置','confirmed':True}),409)

    def test_reset_code_concurrent_redemption_only_one_succeeds(self):
        self.provision();code=self.issue()['code']
        clients=[self.client(),self.client()]
        payload={'resetCode':code,'newPassword':'new-password','confirmPassword':'new-password'}
        with ThreadPoolExecutor(2) as pool:statuses=list(pool.map(lambda client:client.post('/api/account-recoveries/reset-code',json=payload).status_code,clients))
        self.assertEqual(sorted(statuses),[200,403])

    def test_wechat_recovery_uses_verified_binding_and_rejects_replay(self):
        account=self.provision()
        with closing(connect()) as db,db:db.execute('UPDATE members SET wechat_open_id=? WHERE id=?',('bound-open-id',self.memberIds[0]))
        payload={'code':'fresh-wechat-code','newPassword':'wechat-password','confirmPassword':'wechat-password','memberId':self.memberIds[1],'openid':'spoof'}
        with patch('backend.routes.accounts.exchange_code',return_value='unknown'):
            self.ok(self.guest.post('/api/account-recoveries/wechat',json=payload),403)
        with patch('backend.routes.accounts.exchange_code',return_value='bound-open-id'):
            result=self.ok(self.guest.post('/api/account-recoveries/wechat',json=payload));self.assertEqual(result['username'],account['username'])
            self.ok(self.guest.post('/api/account-recoveries/wechat',json=payload),409)
        self.ok(self.mobile[0].get('/api/account-settings'),401)
        self.ok(self.guest.post('/api/member-password-sessions',json={'username':account['username'],'password':'wechat-password'}))
        with closing(connect()) as db,db:db.execute('UPDATE members SET active=0 WHERE id=?',(self.memberIds[0],))
        with patch('backend.routes.accounts.exchange_code',return_value='bound-open-id'):
            self.ok(self.guest.post('/api/account-recoveries/wechat',json={**payload,'code':'another-code'}),403)

    def test_recovery_rate_limit_does_not_store_plaintext_tokens(self):
        payload={'resetCode':'secret-invalid-token','newPassword':'new-password','confirmPassword':'new-password'}
        for _ in range(10):self.ok(self.guest.post('/api/account-recoveries/reset-code',json=payload),403)
        self.ok(self.guest.post('/api/account-recoveries/reset-code',json=payload),429)
        with closing(connect()) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM account_security_attempts').fetchone()[0],10)
            self.assertNotIn('secret-invalid-token',str([dict(row) for row in db.execute('SELECT * FROM account_security_attempts')]))

    def test_batch_borrow_is_atomic_preserves_credentials_and_stock(self):
        for name in ('相机','三脚架'):self.ok(self.owner.post('/api/inventory',json={'name':name,'quantity':5}))
        inventory=self.ok(self.owner.get('/api/inventory'));ids=[item['id'] for item in inventory]
        body={'items':[{'resourceId':item,'quantity':2} for item in ids],'purpose':'活动拍摄','attachments':[{'name':'证明.txt','base64':base64.b64encode('借用证明'.encode()).decode()}]}
        self.ok(self.mobile[0].post('/api/loan-application-batches',json={**body,'items':body['items']+[{'resourceId':99999,'quantity':1}]}),422)
        self.assertEqual(self.ok(self.owner.get('/api/loans')),[])
        self.ok(self.mobile[0].post('/api/loan-application-batches',json={**body,'departmentId':self.departments[1]}),403)
        self.ok(self.mobile[0].post('/api/loan-application-batches',json={**body,'items':[body['items'][0]]*2}),422)
        result=self.ok(self.mobile[0].post('/api/loan-application-batches',json=body));self.assertEqual(result['count'],2)
        self.assertTrue(all(item['available']==5 for item in self.ok(self.owner.get('/api/inventory'))))
        with closing(connect()) as db:self.assertEqual(db.execute('SELECT COUNT(*) FROM loan_files').fetchone()[0],2)
        self.ok(self.managers[1].post('/api/loan-review-batches',json={'loanIds':result['ids'],'status':'approved'}),403)
        self.ok(self.owner.post('/api/loan-review-batches',json={'loanIds':result['ids'],'status':'approved'}))
        self.assertTrue(all(item['available']==3 for item in self.ok(self.owner.get('/api/inventory'))))

    def test_resume_candidates_include_department_and_authorized_preview(self):
        self.ok(self.guest.post('/api/applications',json={'displayName':'演示面试者','contact':'demo','departmentId':self.departments[0],'attachment':{'name':'resume.txt','base64':base64.b64encode('简历演示'.encode()).decode()}}))
        application=self.ok(self.owner.get('/api/applications'))[0]
        account=self.provision()
        self.ok(self.owner.put('/api/permissions/'+str(self.memberIds[0]),json={'grants':[{'code':'recruitment.manage','scope':'all'}],'reason':'简历核验','confirmed':True}))
        user=self.client();self.ok(user.post('/api/admin-sessions',json={'username':account['username'],'password':account['password']}))
        review=self.ok(user.post('/api/recruitment-review-sessions',json={'applicationIds':[application['id']]}))
        self.assertEqual(review['candidates'][0]['department_name'],'技术')
        self.assertEqual(review['candidates'][0]['attachment_id'],application['attachment_id'])
        response=user.get('/api/attachments/'+str(application['attachment_id'])+'?preview=true')
        self.assertEqual(response.status_code,200);self.assertIn('简历演示',response.text)
        self.ok(self.mobile[1].get('/api/attachments/'+str(application['attachment_id'])+'?preview=true'),404)

    def test_server_president_recovery_checks_account_and_revokes_sessions(self):
        from backend.reset_president_password import reset_president_password
        with closing(connect()) as db:
            with self.assertRaises(ValueError):reset_president_password(db,'unknown','server-new-password')
            with self.assertRaises(ValueError):reset_president_password(db,'owner','short')
            reset_president_password(db,'owner','server-new-password')
        self.ok(self.owner.get('/api/admin-sessions/current'),401)
        self.ok(self.owner.post('/api/admin-sessions',json={'username':'owner','password':'server-new-password'}))
