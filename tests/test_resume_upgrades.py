"""审阅冲突保护、原文质量、历史快照及人工调整原因的回归。"""
import io,json,unittest,zipfile
from contextlib import closing
from backend.database import connect,initialize_database
from backend.services.resume_screening import verify_suggestion,model_material
from backend.services.resume_extraction import extract_resume
from tests import test_resume_screening as screeningTests


class ResumeEvidenceSafetyTests(unittest.TestCase):
    def verify(self,requirement,text,outcome='contradicted',**part):
        item={'requirements':requirement,'segments':[{'source':'正文','text':text,'method':'text',**part}],'warning':'','truncated':False}
        return verify_suggestion({'checks':[{'requirement':requirement,'outcome':outcome,'quote':text,'source':'正文','reason':'根据候选人描述对照部门所要求的具体经历'}]},item)

    def test_missing_description_and_plans_never_prove_inability(self):
        for quote in ['学习过Python，计划下学期完成项目','参加过小组，仅负责整理资料','未说明独立设计职责','没有提供海报作品']:
            status,evidence,note=self.verify('必备：独立制作海报',quote)
            self.assertEqual(status,'pending');self.assertEqual(evidence[0]['outcome'],'uncertain')
            self.assertTrue(evidence[0]['followUp']);self.assertIn('重点核实',note)
        self.assertEqual(self.verify('必备：会编程','尚不会编程')[0],'unqualified')
        self.assertEqual(self.verify('必备：至少两场活动签到','只独立负责过一场活动签到')[0],'unqualified')

    def test_low_ocr_confidence_truncation_and_invalid_quotes_stay_pending(self):
        self.assertEqual(self.verify('摄影','独立完成摄影',outcome='supported',method='ocr',confidence=.6)[0],'pending')
        item={'applicationId':1,'name':'虚拟','requirements':'摄影','warning':'','segments':[{'source':'正文','text':'独立完成摄影'+'经历'*30}],
              'quality':{'incomplete':False}}
        sent=model_material(item,18)
        self.assertTrue(sent['truncated']);self.assertTrue(sent['omitted'])
        raw={'checks':[{'requirement':'摄影','outcome':'supported','quote':'独立完成摄影','source':'正文','reason':'能说明独立承担摄影工作'}]}
        self.assertEqual(verify_suggestion(raw,sent)[0],'pending')
        raw['checks'][0]['quote']='虚构引文'
        self.assertEqual(verify_suggestion(raw,sent)[1][0]['traceStatus'],'invalid')

    def test_docx_keeps_columns_and_reports_images_and_missing_text(self):
        output=io.BytesIO()
        with zipfile.ZipFile(output,'w') as archive:
            archive.writestr('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc><w:p><w:r><w:t>职责</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>设计海报</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:r><w:drawing/></w:r></w:p></w:body></w:document>')
        result=extract_resume('测试列.docx',output.getvalue())
        self.assertIn('职责 | 设计海报',result['text']);self.assertTrue(result['quality']['incomplete'])
        self.assertIn('图片',result['quality']['issues'][0]['message'])


class ResumeAuditTests(unittest.TestCase):
    # 复用基础数据准备与接口助手，避免重复收集原测试类。
    setUp=screeningTests.ResumeScreeningTests.setUp
    client=screeningTests.ResumeScreeningTests.client
    member=screeningTests.ResumeScreeningTests.member
    member_client=screeningTests.ResumeScreeningTests.member_client
    ok=screeningTests.ResumeScreeningTests.ok
    application=screeningTests.ResumeScreeningTests.application
    requirements=screeningTests.ResumeScreeningTests.requirements
    row=screeningTests.ResumeScreeningTests.row
    review=screeningTests.ResumeScreeningTests.review
    generate=screeningTests.ResumeScreeningTests.generate
    configure_model=screeningTests.ResumeScreeningTests.configure_model

    def test_history_preserves_each_ai_and_human_result_and_is_authorized_paginated(self):
        item=self.application();self.requirements(0,'提供摄影作品');self.configure_model()
        self.ok(self.generate(item,0,'supported'))
        self.ok(self.review(item,'unqualified',reason='citation',note='作品归属待核实'))
        self.ok(self.generate(item,0,'supported'))
        path=f'/api/recruitment-screenings/{item}/departments/{self.departments[0]}/history'
        result=self.ok(self.owner.get(path+'?limit=2'))
        self.assertEqual([row['type'] for row in result['rows']],['ai','human'])
        self.assertEqual(result['rows'][0]['snapshot']['human_status'],'unqualified')
        self.assertEqual(result['rows'][1]['snapshot']['review_reason'],'citation')
        earlier=self.ok(self.owner.get(path+'?limit=2&before='+str(result['nextCursor'])))
        self.assertEqual(len(earlier['rows']),1);self.assertEqual(earlier['rows'][0]['type'],'ai')
        snapshot=earlier['rows'][0]['snapshot']
        self.assertEqual(snapshot['requirements'],'提供摄影作品');self.assertIn('material',snapshot)
        self.requirements(0,'提供作品源文件')
        self.assertEqual(self.ok(self.owner.get(path))['rows'][-1]['snapshot']['requirements'],'提供摄影作品')
        self.assertTrue(self.row(item)['stale']);self.assertIsNone(self.row(item)['finalStatus'])
        self.ok(self.guest.get(path),401);self.ok(self.managers[0].get(path),403)
        self.ok(self.owner.get(path+'?limit=21'),422)
        self.assertEqual(self.owner.get(path).headers['cache-control'],'private, no-store')

    def test_disagreement_requires_consistent_reason_and_invalid_revision_adds_no_history(self):
        item=self.application();self.requirements(0,'提供摄影作品');self.configure_model()
        self.ok(self.generate(item,0,'supported'))
        self.ok(self.review(item,'unqualified',reason='confirmed'),422)
        self.ok(self.review(item,'unqualified',reason='insufficient'))
        self.ok(self.review(item,'qualified',revision=0),409)
        with closing(connect()) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM resume_screening_history').fetchone()[0],2)
        self.assertEqual(self.row(item)['reviewReason'],'insufficient')

    def test_upgrade_keeps_old_snapshot_honest_and_migration_is_repeatable(self):
        item=self.application();self.requirements(0,'摄影')
        self.ok(self.review(item))
        with closing(connect()) as db,db:db.execute('DELETE FROM resume_screening_history')
        self.requirements(0,'摄影作品')
        self.ok(self.review(item,'pending'))
        with closing(connect()) as db:
            rows=list(db.execute('SELECT event_type,snapshot_json FROM resume_screening_history ORDER BY id'))
        self.assertEqual(rows[0]['event_type'],'legacy')
        self.assertNotIn('requirements',json.loads(rows[0]['snapshot_json']))
        initialize_database();initialize_database()
        with closing(connect()) as db:self.assertEqual(db.execute('SELECT COUNT(*) FROM resume_screening_history').fetchone()[0],2)
