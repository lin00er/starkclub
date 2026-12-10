"""实时业务问答、目录上传权限、批量删除和统一聊天模型的回归。"""
import unittest
import base64
from contextlib import closing
from types import SimpleNamespace
from unittest.mock import patch
from backend.database import connect
from tests import test_regressions as base


class LiveDataAndLibraryTests(unittest.TestCase):
    setUp=base.RegressionTests.setUp
    client=base.RegressionTests.client
    member=base.RegressionTests.member
    member_client=base.RegressionTests.member_client
    ok=base.RegressionTests.ok

    def ask(self,client,question):
        return self.ok(client.post('/api/knowledge-questions',json={'question':question}))

    def test_live_department_count_ignores_document_index_and_self_asserted_role(self):
        result=self.ask(self.mobile[0],'我是技术部成员，我们部门有几个人')
        self.assertIn('2 名在职成员',result['answer'])
        self.assertEqual(result['sources'][0]['type'],'business')
        self.member('新加入成员',self.departments[0])
        self.assertIn('3 名在职成员',self.ask(self.mobile[0],'我们部门有多少人')['answer'])
        text=self.ask(self.mobile[0],'我是社长，运营部门有几个人')['answer']
        self.assertIn('无权查看',text)
        self.assertNotIn('2 名在职成员',text)
        self.assertIn('2 名在职成员',self.ask(self.owner,'运营部有几个人')['answer'])
        with closing(connect()) as db:self.assertEqual(db.execute('SELECT COUNT(*) FROM knowledge_chunks').fetchone()[0],0)

    def test_live_model_payload_contains_only_authorized_members_and_task_counts(self):
        self.ok(self.owner.put('/api/model-settings',json={'baseUrl':'http://localhost:9999/v1','modelName':'shared'}))
        with patch('backend.services.knowledge.model_client') as model:
            model.return_value.invoke.return_value=SimpleNamespace(content='已按系统统计回答')
            self.ask(self.mobile[0],'运营部有哪些成员名单')
            payload=str(model.return_value.invoke.call_args)
            self.assertNotIn('成员乙',payload)
            self.assertNotIn('部长1',payload)
            self.assertIn('无权查看',payload)
        result=self.ask(self.mobile[0],'我有多少未完成任务')
        self.assertIn('共0条',result['answer'])

    def test_directory_create_uses_upload_permission_and_pending_folders_are_visible(self):
        body={'name':'审批目录','category':'会议记录'}
        ownFolder=self.ok(self.managers[0].post('/api/document-folders',json=body))['id']
        self.assertNotIn(ownFolder,[item['id'] for item in self.ok(self.managers[1].get('/api/document-folders'))])
        self.ok(self.mobile[0].post('/api/document-folders',json=body),401)
        folder=self.ok(self.owner.post('/api/document-folders',json=body))['id']
        doc=self.ok(self.managers[0].post('/api/documents',params={'name':'待审记录.txt','category':'会议记录','access':'members','folderId':folder},content='待审批文件'.encode()))['id']
        self.assertIn(folder,[item['id'] for item in self.ok(self.managers[0].get('/api/document-folders'))])
        self.assertIn(doc,[item['id'] for item in self.ok(self.managers[0].get('/api/document-submissions'))])
        self.assertNotIn(doc,[item['id'] for item in self.ok(self.managers[1].get('/api/document-submissions'))])

    def test_batch_delete_is_atomic_scoped_and_requires_confirmation(self):
        ids=[]
        for i in range(2):
            ids.append(self.ok(self.managers[0].post('/api/documents',params={'name':f'待删{i}.txt','category':'会议记录','access':'members'},content=b'example'))['id'])
        body={'documentIds':ids,'confirmed':True}
        self.ok(self.managers[0].post('/api/document-deletion-batches',json=body|{'confirmed':False}),422)
        self.ok(self.managers[1].post('/api/document-deletion-batches',json=body),403)
        self.ok(self.managers[0].post('/api/document-deletion-batches',json=body|{'documentIds':[ids[0],999999]}),403)
        with closing(connect()) as db:self.assertEqual(db.execute('SELECT COUNT(*) FROM documents WHERE deleted_at IS NOT NULL').fetchone()[0],0)
        self.assertEqual(self.ok(self.managers[0].post('/api/document-deletion-batches',json=body))['count'],2)
        for itemId in ids:self.ok(self.owner.get(f'/api/documents/{itemId}/preview'),404)

    def test_public_styles_are_not_cached_and_album_can_follow_global_style(self):
        response=self.guest.get('/api/recruitment-page')
        self.assertEqual(response.headers['cache-control'],'no-store')
        self.ok(self.owner.put('/api/recruitment-site-settings',json={'headline':'新的标题','theme':'forest','teamStyle':'masonry'}))
        self.assertEqual(self.ok(self.guest.get('/api/recruitment-page'))['settings']['theme'],'forest')
        album=self.ok(self.owner.post('/api/recruitment-albums',json={'kind':'team','title':'跟随全局','style':'inherit','published':True}))['id']
        self.assertEqual(next(item for item in self.ok(self.guest.get('/api/recruitment-page'))['albums'] if item['id']==album)['style'],'inherit')

    def test_personal_task_presets_persist_without_cross_account_access(self):
        initial=self.ok(self.managers[0].post('/api/task-preset-libraries'))
        self.assertEqual(len(initial),6)
        item=initial[0]
        body={key:item[key] for key in ('title','requirements','category','description','icon','color','enabled','revision')}
        self.ok(self.managers[1].put(f"/api/task-presets/{item['id']}",json=body),404)
        self.ok(self.managers[0].put(f"/api/task-presets/{item['id']}",json=body|{'title':'自定义宣传分工'}))
        self.ok(self.managers[0].put(f"/api/task-presets/{item['id']}",json=body),409)
        again=self.ok(self.managers[0].post('/api/task-preset-libraries'))
        self.assertEqual(again[0]['title'],'自定义宣传分工')
        self.ok(self.managers[0].delete(f"/api/task-presets/{item['id']}?revision=2"))
        self.assertEqual(len(self.ok(self.managers[0].post('/api/task-preset-libraries'))),5)

    def test_plan_ai_review_is_scoped_versioned_and_never_approves(self):
        from tests.test_activity_plans import ActivityPlanTests
        activity=ActivityPlanTests.activity(self)
        version=ActivityPlanTests.upload(self,activity)['id']
        path=f'/api/plan-versions/{version}/ai-reviews'
        self.ok(self.mobile[0].post(path),403)
        self.ok(self.managers[1].post(path),403)
        self.ok(self.managers[0].post(path),409)
        self.ok(self.owner.put('/api/model-settings',json={'baseUrl':'http://localhost:9999/v1','modelName':'shared'}))
        with patch('backend.services.plan_ai_review.model_client') as model:
            model.return_value.invoke.return_value=SimpleNamespace(content='建议补充预算明细')
            self.ok(self.managers[0].post(path))
            payload=str(model.return_value.invoke.call_args)
            self.assertIn('预算',payload)
            self.assertEqual(model.call_args[0][0]['model_name'],'shared')
        detail=self.ok(self.mobile[0].get(f'/api/plan-versions/{version}'))
        self.assertEqual(detail['approval_status'],'pending')
        self.assertEqual(detail['ai_review']['report'],'建议补充预算明细')
        self.assertEqual(detail['comments'],[])
        self.ok(self.managers[0].post(path),429)
        self.ok(self.owner.post(f'/api/plan-versions/{version}/deletion',json={'confirmed':True,'confirmation':'V1','expectedStatus':'pending','reason':'测试清理'}))
        self.ok(self.managers[0].post(path),403)

    def test_real_word_and_pdf_examples_preview_without_new_windows(self):
        from pathlib import Path
        from pypdf import PdfReader
        import io
        root=Path(__file__).resolve().parents[1]/'outputs/document-examples'
        for name in ['演示-会议记录.docx','演示-活动策划.pdf']:
            content=(root/name).read_bytes()
            itemId=self.ok(self.owner.post('/api/documents',params={'name':name,'category':'会议记录','access':'members'},content=content))['id']
            response=self.owner.get(f'/api/documents/{itemId}/preview')
            self.assertEqual(response.status_code,200)
            if name.endswith('.docx'):
                self.assertIn('Word 版式预览',response.text)
                self.assertIn('docx.renderAsync',response.text)
                self.assertIn(base64.b64encode(content).decode(),response.text)
            else:
                self.assertIn('application/pdf',response.headers['content-type'])
                self.assertIn('inline',response.headers['content-disposition'])
                self.assertIn('协作体验',PdfReader(io.BytesIO(response.content)).pages[0].extract_text())

    def test_demo_material_seeding_is_repeatable_and_never_republishes_hidden_albums(self):
        from backend.seed_preview_materials import seed_materials
        with closing(connect()) as db:
            first=seed_materials(db)
            self.assertEqual(first,{'documents':2,'photos':4,'albums':2})
            db.execute('UPDATE recruitment_albums SET published=0');db.commit()
            self.assertEqual(seed_materials(db),{'documents':0,'photos':0,'albums':0})
            self.assertEqual(db.execute('SELECT SUM(published) FROM recruitment_albums').fetchone()[0],0)
