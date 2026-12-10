"""联合问答、来源核对、取消、精细查询及讨论记忆的隔离回归。"""
import io
import json
import time
import unittest
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from langchain_core.documents import Document
from backend.database import connect
from backend.services.assistant_evidence import grounded_answer
from backend.services.assistant_intents import classify_question
from backend.services.assistant_runtime import AnswerCancelled, AnswerRun, currentRun
from tests import test_assistant_conversations as conversationTests
from tests import test_document_library as documentTests


class AssistantUpgradeTests(unittest.TestCase):
    setUp = conversationTests.AssistantConversationTests.setUp
    client = conversationTests.AssistantConversationTests.client
    member = conversationTests.AssistantConversationTests.member
    member_client = conversationTests.AssistantConversationTests.member_client
    ok = conversationTests.AssistantConversationTests.ok
    create = conversationTests.AssistantConversationTests.create
    message = conversationTests.AssistantConversationTests.message
    model = conversationTests.AssistantConversationTests.model
    upload = documentTests.DocumentLibraryTests.upload
    provision = conversationTests.AssistantConversationTests.provision
    grant = conversationTests.AssistantConversationTests.grant
    login_as = conversationTests.AssistantConversationTests.login_as

    def test_typo_and_mixed_document_intent_preserves_live_query(self):
        for question in ['任物现在有哪些逾期？', '报消目前有几单待审？']:
            self.assertTrue(classify_question(question).businessQueries)
        intent = classify_question('结合报销制度，列出当前待审报销单并说明注意事项')
        self.assertTrue(intent.documentSearch)
        self.assertIn('expenses', intent.businessQueries)

    def test_quote_numeric_and_reference_validation_fails_closed(self):
        chunks = [Document(page_content='报销申请必须上传发票，限额100元。', metadata={'name': '制度'})]
        self.model()
        with closing(connect()) as db:
            settings = db.execute('SELECT * FROM model_settings WHERE id=1').fetchone()
            for text,quote,index,expected in [('需上传发票','报销申请必须上传发票',1,'quote_verified'),('限额999元','限额100元',1,'extractive_fallback'),('凭空建议','不存在的证据',1,'extractive_fallback'),('需上传发票','报销申请必须上传发票',99,'extractive_fallback')]:
                payload={'claims':[{'text':text,'evidence':[{'citation':index,'quote':quote}]}]}
                with patch('backend.services.knowledge.model_client') as client:
                    client.return_value.invoke.side_effect=[SimpleNamespace(content=json.dumps(payload,ensure_ascii=False)),SimpleNamespace(content='{"supported":[true]}')]
                    answer,check=grounded_answer(chunks,'报销材料和限额',settings)
                self.assertEqual(check['status'],expected)
                self.assertNotIn('999',answer)

    def test_combined_sources_and_revoked_document_do_not_escape(self):
        documentId=self.upload(name='报销制度.txt',category='规章制度',content='报销必须提供发票原件，申请人在提交前核对凭据。'.encode())
        self.model()
        prompts=[]
        def invoke(messages):
            prompts.append(str(messages))
            return SimpleNamespace(content='{"claims":[],"insufficient":true}')
        with patch('backend.services.knowledge.model_client') as client:
            client.return_value.invoke.side_effect=invoke
            result=self.ok(self.owner.post('/api/knowledge-questions',json={'question':'结合报销制度，列出当前待审报销单'}))
        self.assertEqual(result['retrieval']['mode'],'combined')
        self.assertTrue(any(source.get('type')=='business' for source in result['sources']))
        self.assertIn(documentId,[source.get('id') for source in result['sources']])
        self.assertIn('发票原件',prompts[0])
        def remove(messages):
            with closing(connect()) as db,db:db.execute('UPDATE documents SET deleted_at=CURRENT_TIMESTAMP WHERE id=?',(documentId,))
            return invoke(messages)
        with patch('backend.services.knowledge.model_client') as client:
            client.return_value.invoke.side_effect=remove
            self.ok(self.owner.post('/api/knowledge-questions',json={'question':'结合报销制度，当前待审报销单要什么材料？'}),409)

    def test_precise_records_department_scope_and_current_only(self):
        now=int(time.time())
        with closing(connect()) as db,db:
            for title,department,member,status in [('本部逾期',self.departments[0],self.memberIds[0],'doing'),('跨部秘密',self.departments[1],self.memberIds[1],'doing'),('本部完成',self.departments[0],self.memberIds[0],'done')]:
                db.execute('INSERT INTO tasks(creator_id,assignee_id,department_id,title,requirements,deadline,status) VALUES(?,?,?,?,?,?,?)',(member,member,department,title,'要求',now-3600,status))
        result=self.ok(self.managers[0].post('/api/knowledge-questions',json={'question':'列出当前哪些任务连续逾期，谁负责？'}))
        self.assertIn('本部逾期',result['answer'])
        self.assertNotIn('跨部秘密',result['answer'])
        self.assertNotIn('本部完成',result['answer'])
        self.assertIn('没有连续逾期',result['answer'])

    def test_constraints_survive_old_turns_but_disable_and_scope_clear_them(self):
        session=self.message(self.create(),'创建活动，预算不超过500元，采用第二个方案')
        for _ in range(7):session=self.message(session,'如何配置签到地点？')
        self.model()
        prompts=[]
        def invoke(messages):prompts.append(str(messages));return SimpleNamespace(content='{"claims":[],"insufficient":true}')
        with patch('backend.services.knowledge.model_client') as client:
            client.return_value.invoke.side_effect=invoke
            session=self.message(session,'那继续怎么做？')
        self.assertIn('预算不超过500元',prompts[0])
        self.assertGreater(session['memory']['constraintCount'],0)
        self.ok(self.owner.put('/api/assistant-preferences',json={'remember':False}))
        prompts.clear()
        with patch('backend.services.knowledge.model_client') as client:
            client.return_value.invoke.side_effect=invoke
            self.message(session,'如何配置签到地点？')
        self.assertNotIn('预算不超过500元',prompts[0])

    def test_cancelled_generation_never_saves_half_turn(self):
        self.model();session=self.create();run=AnswerRun();token=currentRun.set(run)
        def cancel(messages):run.cancelled.set();return SimpleNamespace(content='不应保存')
        try:
            with patch('backend.services.knowledge.model_client') as client:
                client.return_value.invoke.side_effect=cancel
                with self.assertRaises(AnswerCancelled):self.message(session)
        finally:currentRun.reset(token)
        self.assertEqual(self.ok(self.owner.get(f"/api/assistant-conversations/{session['id']}"))['messages'],[])

    def test_progress_response_has_result_and_avoids_title_call(self):
        session=self.create();self.model()
        with patch('backend.services.knowledge.model_client') as client:
            client.return_value.invoke.return_value=SimpleNamespace(content='{"claims":[],"insufficient":true}')
            response=self.owner.post(f"/api/assistant-conversations/{session['id']}/messages",headers={'Accept':'application/x-ndjson'},json={'question':'如何创建活动？','revision':0})
        events=[json.loads(line) for line in response.text.splitlines()]
        self.assertEqual(response.status_code,200)
        self.assertTrue(any(event['type']=='progress' for event in events))
        self.assertEqual(events[-1]['type'],'result')
        self.assertEqual(client.call_count,1)

    def test_pdf_ocr_keeps_page_and_failure_notice(self):
        from pypdf import PdfWriter
        from backend.services.knowledge_extraction import extract_sections,split_sections
        from langchain_text_splitters import RecursiveCharacterTextSplitter
        import tempfile
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'无后缀存储键';writer=PdfWriter();writer.add_blank_page(width=300,height=400)
            with path.open('wb') as output:writer.write(output)
            with patch('backend.services.resume_extraction.ocr_pages',return_value=[{'page':1,'text':'停电后联系值班负责人，十五分钟内报备。'}]):
                parts=extract_sections(path,'扫描.pdf')
            chunks=split_sections(parts,RecursiveCharacterTextSplitter(chunk_size=900,chunk_overlap=120))
            self.assertIn('PDF第1页',''.join(chunks));self.assertIn('本地OCR',''.join(chunks))
            with patch('backend.services.resume_extraction.ocr_pages',side_effect=ValueError()):
                parts=extract_sections(path,'扫描.pdf')
            self.assertIn('OCR失败',str(parts))

    def test_semantic_router_cannot_change_domain_or_query_scope(self):
        from backend.services.assistant_intents import resolve_intent
        self.model()
        with closing(connect()) as db:
            settings=db.execute('SELECT * FROM model_settings WHERE id=1').fetchone()
            with patch('backend.services.knowledge.model_client') as model:
                model.return_value.invoke.return_value=SimpleNamespace(content='{"query":"tasks","role":"president","sql":"SELECT *"}')
                self.assertFalse(resolve_intent('报销单瞅一眼',settings).businessQueries)
                model.return_value.invoke.return_value=SimpleNamespace(content='{"query":"expenses"}')
                self.assertEqual(resolve_intent('报销单瞅一眼',settings).businessQueries,('expenses',))

    def test_semantic_contradiction_falls_back_even_with_exact_quote(self):
        chunks=[Document(page_content='任何人不能审核自己的报销单。',metadata={'name':'报销规则'})]
        self.model()
        with closing(connect()) as db,patch('backend.services.knowledge.model_client') as model:
            model.return_value.invoke.side_effect=[SimpleNamespace(content='{"claims":[{"text":"可以审核自己的报销单","evidence":[{"citation":1,"quote":"任何人不能审核自己的报销单。"}]}]}'),SimpleNamespace(content='{"supported":[false]}')]
            answer,check=grounded_answer(chunks,'能否自审',db.execute('SELECT * FROM model_settings WHERE id=1').fetchone())
        self.assertEqual(check['status'],'extractive_fallback')
        self.assertNotIn('可以审核',answer)

    def test_workbook_without_storage_suffix_preserves_sheet_and_columns(self):
        from openpyxl import Workbook
        from backend.services.knowledge_extraction import extract_sections,split_sections,source_metadata
        from langchain_text_splitters import RecursiveCharacterTextSplitter
        import tempfile
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'storage-key'
            workbook=Workbook();workbook.active.title='预算';workbook.active.append(['用途','金额']);workbook.active.append(['打印',100]);workbook.save(path)
            sections=extract_sections(path,'预算.xlsx')
        self.assertIn('预算',sections[0][0]);self.assertIn('用途',sections[0][0]);self.assertIn('打印 | 100',sections[0][1])
        metadata=source_metadata(split_sections(sections,RecursiveCharacterTextSplitter(chunk_size=900,chunk_overlap=120))[0])
        self.assertIn('工作表：预算；首行：用途',metadata['location'])
        self.assertIn('合并单元格',metadata['warning'])
