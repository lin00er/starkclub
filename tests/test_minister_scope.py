"""真实部长在后台、成员端、附件及AI查询中始终限本部门，公共资源除外。"""
import time,unittest
from contextlib import closing
from backend.database import connect
from tests import test_permissions_and_todos as permissionTests
from tests import test_regressions as base


class MinisterScopeTests(unittest.TestCase):
    setUp=base.RegressionTests.setUp
    client=base.RegressionTests.client
    member=base.RegressionTests.member
    member_client=base.RegressionTests.member_client
    ok=base.RegressionTests.ok
    grant=permissionTests.PermissionTodoTests.grant

    def seed_scope(self):
        self.managerId=self.ok(self.managers[0].get('/api/admin-sessions/current'))['id']
        ownerId=self.ok(self.owner.get('/api/admin-sessions/current'))['id']
        self.scopeIds=[]
        with closing(connect()) as db,db:
            resource=db.execute("INSERT INTO inventory(name,quantity) VALUES('共享测试物资',10)").lastrowid
            for index,department in enumerate(self.departments):
                activity=db.execute("INSERT INTO activities(organizer_id,department_id,title,location,start_at,end_at,check_in_start,check_in_end,status) VALUES(?,?,?,?,?,?,?,?, 'approved')",(self.managerId,department,'部门活动'+str(index),'测试地点',int(time.time())+1000,int(time.time())+2000,1,2)).lastrowid
                task=db.execute("INSERT INTO tasks(creator_id,assignee_id,department_id,activity_id,title,requirements,deadline) VALUES(?,?,?,?,?,?,?)",(self.managerId,self.managerId,department,activity,'部门任务'+str(index),'测试要求',int(time.time())+100)).lastrowid
                attachment=db.execute("INSERT INTO attachments(task_id,name,content_type,content) VALUES(?,'任务凭证.txt','text/plain',?)",(task,b'private')).lastrowid
                loan=db.execute("INSERT INTO loans(resource_id,member_id,department_id,quantity,purpose,status) VALUES(?,?,?,1,?,'approved')",(resource,self.managerId,department,'部门借用'+str(index))).lastrowid
                loanFile=db.execute("INSERT INTO loan_files(loan_id,name,content_type,content) VALUES(?,'凭证.txt','text/plain',?)",(loan,b'private')).lastrowid
                submission=db.execute("INSERT INTO loan_return_submissions(submitted_by,note) VALUES(?,'测试归还')",(self.managerId,)).lastrowid
                returned=db.execute('INSERT INTO loan_returns(submission_id,loan_id) VALUES(?,?)',(submission,loan)).lastrowid
                expense=db.execute('INSERT INTO reimbursements(member_id,department_id,purpose,amount_cents) VALUES(?,?,?,100)',(self.managerId,department,'部门报销'+str(index))).lastrowid
                disposal=db.execute("INSERT INTO inventory_disposal_requests(resource_id,member_id,department_id,quantity,reason) VALUES(?,?,?,1,'测试废弃')",(resource,self.managerId,department)).lastrowid
                document=db.execute("INSERT INTO documents(owner_id,department_id,activity_id,name,category,access,storage_key,content_type,size) VALUES(?,?,?,?,'会议记录','members',?,'text/plain',7)",(ownerId,department,activity,'部门文档'+str(index),'scope-'+str(index))).lastrowid
                attendance=db.execute('INSERT INTO attendance(activity_id,member_id) VALUES(?,?)',(activity,self.memberIds[index])).lastrowid
                notification=db.execute('INSERT INTO notifications(member_id,message) VALUES(?,?)',(self.managerId,'部门通知'+str(index))).lastrowid
                db.execute("INSERT INTO notification_context(id,target_type,target_id) VALUES(?,'tasks',?)",(notification,task))
                self.scopeIds.append(dict(activity=activity,task=task,attachment=attachment,loan=loan,loanFile=loanFile,returned=returned,expense=expense,disposal=disposal,document=document,notification=notification))
            for access in ['members','admins']:
                db.execute("INSERT INTO documents(owner_id,name,category,access,storage_key,content_type,size) VALUES(?,?,'规章制度',?,?,'text/plain',7)",(ownerId,'共享文档-'+access,access,'public-'+access))
            db.execute("UPDATE documents SET approval_status='approved'")
        return self.managers[0]

    def assert_scope(self,user):
        own,other=self.scopeIds
        for path,key in [('/activities','activity'),('/tasks','task'),('/loans','loan'),('/loan-returns','returned'),('/reimbursements','expense'),('/inventory-disposal-requests','disposal'),('/documents','document'),('/notifications','notification')]:
            ids={row['id'] for row in self.ok(user.get('/api'+path))}
            self.assertNotIn(other[key],ids,path)
            if path not in ('/inventory-disposal-requests','/loan-returns'):self.assertIn(own[key],ids,path)
        self.ok(user.get('/api/attachments/'+str(other['attachment'])),404)
        self.ok(user.get('/api/loan-files/'+str(other['loanFile'])),404)
        self.ok(user.get('/api/activities/'+str(other['activity'])+'/attendance'),403)
        self.ok(user.put('/api/tasks/'+str(other['task'])+'/status',json={'status':'doing'}),403)
        self.ok(user.post('/api/loan-return-submissions',json={'loanIds':[other['loan']],'note':'跨部门旧借用','attachments':[{'name':'归还.txt','base64':'Zg=='}]}),403)
        todos=self.ok(user.get('/api/my-todos'))
        for kind,key in [('activities','activity'),('tasks','task'),('loans','loan'),('returns','returned'),('expenses','expense'),('disposals','disposal')]:
            self.assertNotIn(other[key],{row['id'] for row in todos[kind]},kind)
        documents=self.ok(user.get('/api/documents'))
        self.assertIn('共享文档-members',[row['name'] for row in documents])
        self.assertNotIn('共享文档-admins',[row['name'] for row in documents])
        self.assertTrue(self.ok(user.get('/api/inventory')))

    def test_default_minister_and_member_session_never_leak_personal_cross_department_history(self):
        user=self.seed_scope();self.assert_scope(user)
        mobile=self.member_client(self.managerId)
        other=self.scopeIds[1]
        for path,key in [('/activities','activity'),('/tasks','task'),('/loans','loan'),('/reimbursements','expense')]:
            self.assertNotIn(other[key],{row['id'] for row in self.ok(mobile.get('/api'+path))})

    def test_global_grants_do_not_expand_real_minister_and_ai_uses_same_scope(self):
        self.seed_scope()
        self.grant(self.managerId,[(code,'all') for code in ['members.read','tasks.read','activities.read','documents.read','loans.read','expenses.read','assistant.use','recruitment.manage']])
        user=self.client();self.ok(user.post('/api/admin-sessions',json={'username':'manager0','password':'integration-password'}))
        self.assert_scope(user)
        session=self.ok(user.get('/api/workspace-sessions/current'))
        self.assertEqual(session['role'],'department_admin')
        self.assertEqual(session['permissions']['members.read'],'department')
        self.assertNotIn('recruitment.manage',session['permissions'])
        self.ok(user.get('/api/applications'),403)
        self.assertTrue(all(row['department_id']==self.departments[0] for row in self.ok(user.get('/api/members'))))
        answer=self.ok(user.post('/api/knowledge-questions',json={'question':'运营部有几名在职社员？'}))
        self.assertIn('无权查看',str(answer));self.assertNotIn('成员乙',str(answer))
