"""按部门三类建议、证据核验、人工放行和所有录用入口的权限回归。"""
import base64,json,unittest
from contextlib import closing
from types import SimpleNamespace
from unittest.mock import patch

from backend.database import connect
from tests import test_compact_workflows as compact


class ResumeScreeningTests(unittest.TestCase):
    setUp=compact.CompactWorkflowTests.setUp
    client=compact.CompactWorkflowTests.client
    member=compact.CompactWorkflowTests.member
    member_client=compact.CompactWorkflowTests.member_client
    ok=compact.CompactWorkflowTests.ok
    provision=compact.CompactWorkflowTests.provision
    grant=compact.CompactWorkflowTests.grant
    login_as=compact.CompactWorkflowTests.login_as
    configure_model=compact.CompactWorkflowTests.configure_model

    def application(self,text='有摄影作品，尚不会编程'):
        self.ok(self.guest.post('/api/applications',json={'displayName':'候选人','contact':'测试','departmentIds':self.departments,
                'attachment':{'name':'简历.txt','base64':base64.b64encode(text.encode()).decode()}}))
        return self.ok(self.owner.get('/api/applications'))[0]['id']

    def requirements(self,number,text):
        self.ok(self.owner.put(f'/api/departments/{self.departments[number]}/recruitment-requirements',json={'requirements':text}))

    def row(self,item,department=0):
        return next(row for row in self.ok(self.owner.get('/api/recruitment-screenings')) if row['applicationId']==item and row['departmentId']==self.departments[department])

    def review(self,item,status='qualified',department=0,**extra):
        row=self.row(item,department)
        return self.owner.put(f'/api/recruitment-screenings/{item}/departments/{self.departments[department]}',json={
            'status':status,'note':'人工已核对简历原件与摄影作品','revision':row['revision'],'materialHash':row['materialHash'],'confirmed':True,**extra})

    def generate(self,item,department,outcome,quote='有摄影作品',source='正文'):
        requirements=self.row(item,department)['requirements']
        reply={'results':[{'applicationId':item,'checks':[{'requirement':requirements,'outcome':outcome,'quote':quote,'source':source,'reason':'根据原文核对要求'}]}]}
        with patch('backend.services.knowledge.model_client') as model:
            model.return_value.invoke.return_value=SimpleNamespace(content=json.dumps(reply,ensure_ascii=False))
            response=self.owner.post('/api/recruitment-screening-batches',json={'applicationIds':[item],'departmentId':self.departments[department]})
        return response

    def test_department_groups_have_three_evidenced_results_and_no_automatic_admission(self):
        item=self.application();self.requirements(0,'提供摄影作品');self.requirements(1,'会编程');self.configure_model()
        self.ok(self.generate(item,0,'supported'))
        self.ok(self.generate(item,1,'contradicted',quote='尚不会编程'))
        self.assertEqual(self.row(item)['aiStatus'],'qualified');self.assertEqual(self.row(item,1)['aiStatus'],'unqualified')
        self.assertEqual(self.row(item)['evidence'][0]['quote'],'有摄影作品')
        self.assertEqual(self.ok(self.owner.get('/api/applications'))[0]['qualified_department_ids'],[])
        self.ok(self.owner.put(f'/api/applications/{item}',json={'status':'accepted'}),409)
        self.ok(self.generate(item,0,'supported',quote='编造的获奖经历'))
        self.assertEqual(self.row(item)['aiStatus'],'pending');self.assertEqual(self.row(item)['evidence'][0]['quote'],'')
        self.ok(self.review(item));row=self.ok(self.owner.get('/api/applications'))[0]
        self.assertEqual(row['qualified_department_ids'],[self.departments[0]])
        self.ok(self.owner.put(f'/api/applications/{item}',json={'status':'accepted'}))
        self.ok(self.owner.post(f'/api/applications/{item}/members',json={'displayName':'候选人','departmentId':self.departments[1]}),409)
        self.ok(self.owner.post(f'/api/applications/{item}/members',json={'displayName':'候选人','departmentId':self.departments[0]}))

    def test_human_result_is_final_and_ai_rerun_cannot_overwrite_it(self):
        item=self.application();self.requirements(0,'提供摄影作品');self.configure_model()
        self.ok(self.generate(item,0,'supported'))
        self.assertIsNone(self.row(item)['finalStatus'])
        self.assertEqual(self.row(item)['finalSource'],'unreviewed')
        self.ok(self.review(item,'unqualified',note='人工复核作品归属不清，暂不满足要求'))
        row=self.row(item)
        self.assertEqual((row['aiStatus'],row['finalStatus'],row['finalSource']),('qualified','unqualified','human'))
        self.assertTrue(row['reviewerName']);self.assertTrue(row['reviewedAt'])
        self.ok(self.generate(item,0,'supported'))
        self.assertEqual(self.row(item)['finalStatus'],'unqualified')
        self.assertIn('作品归属',self.row(item)['humanNote'])
        self.assertEqual(self.ok(self.owner.get('/api/applications'))[0]['qualified_department_ids'],[])
        self.ok(self.review(item,'qualified'))
        self.assertEqual(self.row(item)['finalStatus'],'qualified')
        self.requirements(0,'提供摄影作品与源文件')
        self.assertEqual(self.row(item)['finalSource'],'stale')
        self.assertIsNone(self.row(item)['finalStatus'])

    def test_pending_unqualified_stale_and_empty_confirmations_do_not_open_gate(self):
        item=self.application();self.requirements(0,'提供摄影作品')
        for status in ['pending','unqualified']:
            self.ok(self.review(item,status));self.ok(self.owner.put(f'/api/applications/{item}',json={'status':'rejected'}),409)
        self.ok(self.review(item,note=' '),422);self.ok(self.review(item,confirmed=False),422)
        self.ok(self.review(item));old=self.row(item)
        self.requirements(0,'提供摄影作品及视频')
        self.assertTrue(self.row(item)['stale']);self.assertIsNone(self.row(item)['humanStatus'])
        self.ok(self.owner.put(f'/api/applications/{item}',json={'status':'accepted'}),409)
        self.ok(self.review(item,materialHash=old['materialHash']),409)
        self.ok(self.review(item));self.ok(self.owner.put(f'/api/applications/{item}',json={'status':'rejected'}))

    def test_bulk_gate_is_atomic_and_manual_revision_is_enforced(self):
        first=self.application();second=self.application()
        row=self.row(first);self.ok(self.review(first))
        self.ok(self.review(first,revision=row['revision']),409)
        self.ok(self.owner.post('/api/application-review-batches',json={'applicationIds':[first,second],'status':'accepted'}),409)
        self.assertTrue(all(item['status']=='applied' for item in self.ok(self.owner.get('/api/applications'))))
        self.ok(self.review(second));self.ok(self.owner.post('/api/application-review-batches',json={'applicationIds':[first,second],'status':'accepted'}))

    def test_generation_failure_wrong_candidate_and_revocation_never_write(self):
        item=self.application();self.requirements(0,'提供摄影作品');self.configure_model()
        for value in ['not-json',json.dumps({'results':[{'applicationId':99999,'checks':[]}]})]:
            with patch('backend.services.knowledge.model_client') as model:
                model.return_value.invoke.return_value=SimpleNamespace(content=value)
                self.ok(self.owner.post('/api/recruitment-screening-batches',json={'applicationIds':[item],'departmentId':self.departments[0]}),502)
        self.assertEqual(self.row(item)['revision'],0)
        account=self.provision();self.grant(self.memberIds[0],[('recruitment.manage','all')]);reviewer=self.login_as(account)
        def revoke(messages):
            self.grant(self.memberIds[0],[],revision=1)
            return SimpleNamespace(content=json.dumps({'results':[{'applicationId':item,'checks':[]}]}))
        with patch('backend.services.knowledge.model_client') as model:
            model.return_value.invoke.side_effect=revoke
            response=reviewer.post('/api/recruitment-screening-batches',json={'applicationIds':[item],'departmentId':self.departments[0]})
        self.assertIn(response.status_code,[401,403]);self.assertEqual(self.row(item)['revision'],0)
        self.ok(self.managers[0].get('/api/recruitment-screenings'),403);self.ok(self.guest.get('/api/recruitment-screenings'),401)

    def test_requirement_change_during_generation_discards_whole_batch(self):
        item=self.application();self.requirements(0,'提供摄影作品');self.configure_model()
        def change(messages):
            self.requirements(0,'更新后的要求')
            return SimpleNamespace(content=json.dumps({'results':[{'applicationId':item,'checks':[]}]}))
        with patch('backend.services.knowledge.model_client') as model:
            model.return_value.invoke.side_effect=change
            self.ok(self.owner.post('/api/recruitment-screening-batches',json={'applicationIds':[item],'departmentId':self.departments[0]}),409)
        self.assertEqual(self.row(item)['revision'],0)

    def test_legacy_department_requires_confirmation_and_cannot_overwrite_choices(self):
        self.ok(self.guest.post('/api/applications',json={'displayName':'历史候选','contact':'测试'}))
        item=self.ok(self.owner.get('/api/applications'))[0]['id']
        path=f'/api/applications/{item}/departments'
        self.ok(self.owner.put(path,json={'departmentId':self.departments[0]}),422)
        self.ok(self.managers[0].put(path,json={'departmentId':self.departments[0],'confirmed':True}),403)
        self.ok(self.owner.put(path,json={'departmentId':self.departments[0],'confirmed':True}))
        self.ok(self.owner.put(path,json={'departmentId':self.departments[1],'confirmed':True}),409)
        self.ok(self.review(item));self.assertEqual(self.ok(self.owner.get('/api/applications'))[0]['qualified_department_ids'],[self.departments[0]])

    def test_archived_departments_never_open_gate_and_incomplete_evidence_is_pending(self):
        item=self.application();self.requirements(0,'提供摄影作品；能剪视频');self.configure_model()
        reply={'results':[{'applicationId':item,'checks':[{'requirement':'提供摄影作品','outcome':'supported','quote':'有摄影作品','source':'正文','reason':'有原文作品记录'}]}]}
        with patch('backend.services.knowledge.model_client') as model:
            model.return_value.invoke.return_value=SimpleNamespace(content=json.dumps(reply,ensure_ascii=False))
            self.ok(self.owner.post('/api/recruitment-screening-batches',json={'applicationIds':[item],'departmentId':self.departments[0]}))
        self.assertEqual(self.row(item)['aiStatus'],'pending')
        self.ok(self.review(item));self.ok(self.owner.delete(f'/api/departments/{self.departments[0]}'))
        self.assertEqual(self.ok(self.owner.get('/api/applications'))[0]['qualified_department_ids'],[])
        self.ok(self.review(item),409)
