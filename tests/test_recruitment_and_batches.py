"""公开招新、批量事务、部长交接及报销编号的回归，不修改预览数据。"""
import base64
import unittest
from contextlib import closing
from backend.database import connect, initialize_database
from tests import test_regressions as base


class RecruitmentAndBatchTests(unittest.TestCase):
    setUp=base.RegressionTests.setUp
    client=base.RegressionTests.client
    member=base.RegressionTests.member
    member_client=base.RegressionTests.member_client
    ok=base.RegressionTests.ok

    def application(self,name='报名同学',department=None):
        payload={'displayName':name,'contact':'test','introduction':'希望参与'}
        if department is not None:payload['departmentId']=department
        self.ok(self.guest.post('/api/applications',json=payload))
        return self.ok(self.owner.get('/api/applications'))[0]['id']

    def test_bulk_review_atomic_status_validation_and_notifications(self):
        first=self.application('同学甲');second=self.application('同学乙')
        for item in (first,second):base.confirm_resume(self,item,self.departments[0])
        body={'applicationIds':[first,second],'status':'accepted'}
        self.ok(self.managers[0].post('/api/application-review-batches',json=body),403)
        self.ok(self.owner.post('/api/application-review-batches',json=body|{'applicationIds':[first,99999]}),409)
        self.assertTrue(all(row['status']=='applied' for row in self.ok(self.owner.get('/api/applications'))))
        self.ok(self.owner.put(f'/api/applications/{second}',json={'status':'interviewed'}))
        self.ok(self.owner.post('/api/application-review-batches',json=body))
        self.ok(self.owner.post('/api/application-review-batches',json=body|{'status':'rejected'}),409)
        self.assertTrue(all(row['status']=='accepted' for row in self.ok(self.owner.get('/api/applications'))))

    def test_bulk_member_archive_preserves_history_and_revokes_sessions(self):
        ids=self.memberIds
        with closing(connect()) as db:
            president=db.execute("SELECT id FROM members WHERE role='president'").fetchone()[0]
        self.ok(self.owner.post('/api/member-archive-batches',json={'memberIds':[ids[0],president]}),409)
        self.assertEqual(self.mobile[0].get('/api/activities').status_code,200)
        self.ok(self.managers[0].post('/api/member-archive-batches',json={'memberIds':ids}),403)
        self.assertEqual(self.ok(self.owner.post('/api/member-archive-batches',json={'memberIds':ids}))['count'],2)
        self.ok(self.mobile[0].get('/api/activities'),401)
        with closing(connect()) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM members WHERE id IN (?,?)',ids).fetchone()[0],2)
            self.assertEqual(db.execute('SELECT SUM(archived) FROM roster_details WHERE id IN (?,?)',ids).fetchone()[0],2)

    def test_bulk_reviewer_assignment_is_president_only_and_atomic(self):
        body={'memberIds':self.memberIds,'enabled':True}
        self.ok(self.managers[0].post('/api/reimbursement-reviewer-batches',json=body),403)
        self.ok(self.owner.post('/api/reimbursement-reviewer-batches',json=body|{'memberIds':[self.memberIds[0],99999]}),422)
        with closing(connect()) as db:self.assertEqual(db.execute('SELECT COUNT(*) FROM reimbursement_reviewers').fetchone()[0],0)
        self.ok(self.owner.post('/api/reimbursement-reviewer-batches',json=body))
        self.assertTrue(self.ok(self.mobile[0].get('/api/reimbursement-permissions/current'))['canReview'])
        self.ok(self.owner.post('/api/reimbursement-reviewer-batches',json=body|{'enabled':False}))
        self.assertFalse(self.ok(self.mobile[0].get('/api/reimbursement-permissions/current'))['canReview'])

    def test_department_handover_scopes_confirmation_and_original_account(self):
        accounts=self.ok(self.owner.post('/api/member-account-batches',json={'memberIds':[self.memberIds[0]]}))
        with closing(connect()) as db:
            source=db.execute("SELECT id FROM members WHERE role='department_admin' AND department_id=?",(self.departments[0],)).fetchone()[0]
        body={'fromMemberId':source,'memberId':self.memberIds[0],'confirmed':False,'confirmationName':'成员甲'}
        self.ok(self.managers[0].post('/api/department-handovers',json=body),422)
        self.ok(self.managers[1].post('/api/department-handovers',json=body|{'confirmed':True}),403)
        self.ok(self.managers[0].post('/api/department-handovers',json=body|{'confirmed':True,'memberId':self.memberIds[1],'confirmationName':'成员乙'}),422)
        self.ok(self.managers[0].post('/api/department-handovers',json=body|{'confirmed':True,'confirmationName':'错误'}),422)
        result=self.ok(self.managers[0].post('/api/department-handovers',json=body|{'confirmed':True}))
        self.assertTrue(result['requiresLogin'])
        self.ok(self.managers[0].get('/api/members'),401)
        self.ok(self.mobile[0].get('/api/activities'),401)
        successor=self.client()
        account=accounts[0]
        self.ok(successor.post('/api/admin-sessions',json={'username':account['username'],'password':account['password']}))
        self.assertTrue(self.ok(successor.get('/api/members')))
        with closing(connect()) as db:
            self.assertEqual(db.execute('SELECT role FROM members WHERE id=?',(source,)).fetchone()[0],'member')
            self.assertEqual(db.execute('SELECT COUNT(*) FROM department_handovers').fetchone()[0],1)

    def test_expense_reference_uses_dates_department_and_unique_sequence(self):
        body={'amountCents':1234,'purpose':'活动物资','expenseStartDate':'2026-11-01','expenseEndDate':'2026-11-03'}
        self.ok(self.mobile[0].post('/api/reimbursements',json=body|{'expenseEndDate':'2026-10-01'}),422)
        ids=[self.ok(self.mobile[0].post('/api/reimbursements',json=body))['id'] for _ in range(2)]
        rows=self.ok(self.mobile[0].get('/api/reimbursements'))
        numbers=[row['reference_no'] for row in rows if row['id'] in ids]
        self.assertEqual(len(set(numbers)),2)
        self.assertTrue(all(value.startswith(f"20261101-20261103-D{self.departments[0]:03d}-") for value in numbers))
        initialize_database()
        self.assertEqual([row['reference_no'] for row in self.ok(self.mobile[0].get('/api/reimbursements'))],numbers)

    def test_recruitment_drafts_and_private_activities_never_leak_to_public(self):
        settings=self.ok(self.owner.get('/api/recruitment-site-settings'))
        self.assertTrue(settings['departments'][0]['introduction'])
        self.ok(self.managers[0].get('/api/recruitment-site-settings'),403)
        self.assertEqual(len(self.ok(self.guest.get('/api/recruitment-page'))['departments']),2)
        department=self.departments[0]
        body={'introduction':'技术部门介绍 <script>test</script>','highlights':'创造、协作','style':'cards','published':False}
        self.ok(self.owner.put(f'/api/recruitment-departments/{department}',json=body))
        self.assertNotIn(department,[row['id'] for row in self.ok(self.guest.get('/api/recruitment-page'))['departments']])
        self.ok(self.owner.put(f'/api/recruitment-departments/{department}',json=body|{'published':True}))
        public=self.ok(self.guest.get('/api/recruitment-page'))
        self.assertEqual(public['departments'][0]['id'],department)
        self.assertNotIn('contact',str(public))
        appId=self.application(department=department)
        self.assertEqual(self.ok(self.owner.get('/api/applications'))[0]['department_id'],department)
        self.ok(self.owner.delete(f'/api/departments/{department}'))
        self.assertNotIn(department,[row['id'] for row in self.ok(self.guest.get('/api/recruitment-page'))['departments']])
        response=self.guest.post('/api/applications',json={'displayName':'新同学','contact':'test','departmentId':department})
        self.ok(response,422)

    def test_public_photo_publication_hiding_and_format_checks(self):
        album=self.ok(self.owner.post('/api/recruitment-albums',json={'kind':'team','title':'团建日常','published':False}))['id']
        bad={'attachment':{'name':'photo.svg','base64':base64.b64encode(b'<svg/>').decode()}}
        self.ok(self.owner.post(f'/api/recruitment-albums/{album}/photos',json=bad),422)
        photo={'attachment':{'name':'photo.png','base64':base64.b64encode(b'\x89PNG\r\n\x1a\nexample').decode()},'caption':'一起出发'}
        photoId=self.ok(self.owner.post(f'/api/recruitment-albums/{album}/photos',json=photo))['id']
        self.ok(self.guest.get(f'/api/recruitment-photos/{photoId}/content'),404)
        self.assertEqual(self.ok(self.guest.get('/api/recruitment-page'))['albums'],[])
        self.ok(self.owner.put(f'/api/recruitment-albums/{album}',json={'kind':'team','title':'团建日常','published':True}))
        self.assertEqual(self.guest.get(f'/api/recruitment-photos/{photoId}/content').status_code,200)
        self.ok(self.owner.put(f'/api/recruitment-photos/{photoId}',json={'hidden':True}))
        self.ok(self.guest.get(f'/api/recruitment-photos/{photoId}/content'),404)
        self.assertEqual(self.ok(self.guest.get('/api/recruitment-page'))['albums'][0]['photos'],[])
        import time
        now=int(time.time())
        activityId=self.ok(self.owner.post('/api/activities',json={'title':'内部活动','location':'内部地点','startAt':now+3600,
            'endAt':now+7200,'expectedAttendees':10,'departmentId':self.departments[0]}))['id']
        self.ok(self.owner.post('/api/recruitment-albums',json={'kind':'activity','title':'活动故事','activityId':activityId,'published':True}),422)
        self.ok(self.owner.put(f'/api/activities/{activityId}/decision',json={'approved':True}))
        self.ok(self.owner.post('/api/recruitment-albums',json={'kind':'activity','title':'公开故事','activityId':activityId,'published':False}))
        self.assertNotIn('内部地点',str(self.ok(self.guest.get('/api/recruitment-page'))))
