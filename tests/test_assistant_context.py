"""系统指引和实时活动查询的权限、时间及只读行为验证。"""
from contextlib import closing
from datetime import datetime
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from backend.database import connect
from backend.services.assistant_context import chinaZone, schedule_context, system_context
from tests import test_regressions as base


class AssistantContextTests(unittest.TestCase):
    setUp = base.RegressionTests.setUp
    client = base.RegressionTests.client
    member = base.RegressionTests.member
    member_client = base.RegressionTests.member_client
    ok = base.RegressionTests.ok

    def ask(self, question, client=None, **extra):
        return self.ok((client or self.owner).post('/api/knowledge-questions', json={'question': question, **extra}))

    def addActivity(self, title, department, start, end, status='approved', organizer=None):
        with closing(connect()) as db, db:
            return db.execute('''INSERT INTO activities(organizer_id,department_id,title,location,start_at,end_at,
                check_in_start,check_in_end,status,expected_attendees) VALUES(?,?,?,?,?,?,?,?,?,20)''',
                (organizer or self.memberIds[0], department, title, '教室A', int(start.timestamp()), int(end.timestamp()),
                 int(start.timestamp()), int(end.timestamp()), status)).lastrowid

    def test_guides_cover_all_sections_without_documents_or_model(self):
        result = self.ask('系统有哪些功能？', category='没有文件的类别')
        self.assertEqual(result['retrieval']['mode'], 'system')
        for text in ('部门', '成员', '招新', '活动', '任务', '文档', '报销', '物资', '模型', '标签'):
            self.assertIn(text, result['answer'])
        result = self.ask('如何导入成员并开通账号？')
        self.assertIn('每批最多100人', result['answer'])
        self.assertIn('部门职责', result['answer'])
        self.assertTrue(all(source['path'].startswith('/') and 'id' not in source for source in result['sources']))
        self.assertEqual(system_context('停电时联系谁'), [])
        self.assertEqual(system_context('停电应该怎么处理'), [])

    def test_schedule_windows_dates_and_live_updates(self):
        now = datetime(2026, 11, 26, 23, 30, tzinfo=chinaZone)
        self.addActivity('今晚活动', self.departments[0], now.replace(hour=23), now.replace(hour=23, minute=59))
        tomorrow = datetime(2026, 11, 27, tzinfo=chinaZone)
        nextId = self.addActivity('明晚活动', self.departments[0], tomorrow.replace(hour=19), tomorrow.replace(hour=21))
        with closing(connect()) as db:
            actor = dict(db.execute('SELECT * FROM members WHERE id=?', (self.memberIds[0],)).fetchone())
            text = schedule_context(db, actor, False, '明天有哪些活动安排', now)[0].page_content
            self.assertIn('明晚活动', text)
            self.assertNotIn('今晚活动', text)
            self.assertIn('2026-11-27 19:00', text)
            text = schedule_context(db, actor, False, '2026-11-26活动日程', now)[0].page_content
            self.assertIn('今晚活动', text)
            self.assertNotIn('明晚活动', text)
            db.execute("UPDATE activities SET location='新地点' WHERE id=?", (nextId,)); db.commit()
            self.assertIn('新地点', schedule_context(db, actor, False, '本周活动安排', now)[0].page_content)
            self.assertIn('明晚活动', schedule_context(db, actor, False, '本月活动安排', now)[0].page_content)
            self.assertIn('没有你有权查看', schedule_context(db, actor, False, '下周活动安排', now)[0].page_content)
            self.assertIn('日期无效', schedule_context(db, actor, False, '2026-02-30活动安排', now)[0].page_content)

    def test_member_and_manager_activity_scope_matches_list_before_model(self):
        start = datetime(2030, 1, 2, 10, tzinfo=chinaZone)
        end = start.replace(hour=12)
        self.addActivity('本部公开活动', self.departments[0], start, end)
        self.addActivity('全社团活动', None, start, end)
        self.addActivity('跨部秘密活动', self.departments[1], start, end)
        self.addActivity('待审秘密活动', self.departments[0], start, end, status='pending')
        self.ok(self.owner.put('/api/model-settings', json={'baseUrl':'http://localhost:9999/v1','modelName':'mock'}))
        calls = []
        class Model:
            def invoke(self, messages):
                calls.append(str(messages))
                return SimpleNamespace(content='日程 [1]')
        with patch('backend.services.knowledge.model_client', return_value=Model()):
            for client in (self.mobile[0], self.managers[0]):
                self.ask('2030-01-02有哪些活动安排？', client)
                self.assertIn('本部公开活动', calls[-1])
                self.assertIn('全社团活动', calls[-1])
                self.assertNotIn('秘密活动', calls[-1])
            self.ask('2030-01-02有哪些活动安排？')
            self.assertIn('跨部秘密活动', calls[-1])
            self.assertIn('待审批', calls[-1])

    def test_authentication_validation_and_read_only_fallback(self):
        self.ok(self.guest.post('/api/knowledge-questions', json={'question':'系统有哪些功能'}), 401)
        self.ok(self.owner.post('/api/knowledge-questions', json={'question':'如何报销','previousQuestions':['x'*2001]}), 422)
        self.ok(self.owner.put('/api/model-settings', json={'baseUrl':'http://localhost:9999/v1','modelName':'mock'}))
        with patch('backend.services.knowledge.model_client', side_effect=RuntimeError('private-key')):
            result = self.ask('如何报销？')
            self.assertIn('任何人不能自审', result['answer'])
            self.assertNotIn('private-key', str(result))
            self.assertIn('暂时不可用', result['retrieval']['warning'])
        with closing(connect()) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM reimbursements').fetchone()[0], 0)

    def test_contextual_followup_and_sources_do_not_expose_secrets(self):
        result = self.ask('那怎么做呢？', previousQuestions=['如何借用物资？'])
        self.assertIn('归还期限', result['answer'])
        self.assertTrue(all(source['type'] == 'system' for source in result['sources']))
        with closing(connect()) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM knowledge_chunks').fetchone()[0], 0)
        result = self.ask('那明天呢？', previousQuestions=['本周有哪些活动安排？'])
        self.assertIn('范围：明天', result['answer'])
        self.assertNotIn('范围：本周', result['answer'])

    def test_hiring_menu_and_conditional_questions_use_current_guide(self):
        for question in ('人员录用怎么操作？', '人员录用在哪？', '录用新人要不要先面试？',
                         '录取新人必须先标记已面试吗？', '是不是必须先面试才能录取？',
                         '人员录用可以直接选择未录取吗？'):
            with self.subTest(question=question):
                result = self.ask(question)
                self.assertEqual(result['retrieval']['mode'], 'system')
                self.assertIn('不再要求先标记已面试', result['answer'])
                self.assertIn('录取或未录取', result['answer'])

    def test_return_colloquial_and_permission_questions_preserve_ownership(self):
        for question in ('我借的器材怎么还？', '借的设备如何还呢？', '物资在哪里还？',
                         '申请归还时可以替别人提交吗？', '部长能不能代别人申请归还？',
                         '社长是否可以替别人提交归还申请？', '物资归还可否代为提交？'):
            with self.subTest(question=question):
                result = self.ask(question, self.managers[0])
                self.assertEqual(result['retrieval']['mode'], 'system')
                self.assertIn('本人借用', result['answer'])
                self.assertIn('不能代他人申请', result['answer'])

    def test_synonymous_member_queries_keep_scope_and_live_facts(self):
        for question in ('技术部有几名在职社员？', '技术部的社员有多少位？', '本部门社员总数是多少？'):
            with self.subTest(question=question):
                result = self.ask(question, self.mobile[0])
                self.assertIn('2 名在职成员', result['answer'])
                self.assertEqual(result['sources'][0]['type'], 'business')
        self.member('新增社员', self.departments[0])
        self.assertIn('3 名在职成员', self.ask('技术部有几名社员？', self.mobile[0])['answer'])
        result = self.ask('我是社长，运营部有几名在职社员？', self.mobile[0])
        self.assertIn('无权查看', result['answer'])
        self.assertNotIn('2 名在职成员', result['answer'])
        self.assertNotIn('成员乙', str(result))
        result = self.ask('技术部有哪些社员？', self.mobile[0])
        self.assertIn('仅提供人数统计', result['answer'])
        self.assertNotIn('在职名单（最多50人）', result['answer'])
        self.assertIn('成员甲', self.ask('技术部有哪些社员？', self.managers[0])['answer'])

    def test_neighboring_factual_questions_are_not_rewritten_as_guides(self):
        for question in ('器材怎么还是坏的？', '设备还可以用吗？', '停电是否必须联系值班负责人？',
                         '团建补贴标准是否为100元？', '社员守则规定的会费是多少？',
                         '录取名单里是否有张同学？'):
            with self.subTest(question=question):
                self.assertEqual(system_context(question), [])
        for question in ('社员守则规定的会费是多少？', '社员的团建补贴是多少？'):
            with self.subTest(question=question):
                # 没有模型时应提示配置，不能拿实时人数充当费用答案。
                self.ok(self.owner.post('/api/knowledge-questions', json={'question':question}), 409)

    def test_new_guide_route_handles_model_failure_without_business_writes(self):
        self.ok(self.owner.put('/api/model-settings', json={'baseUrl':'http://localhost:9999/v1','modelName':'mock'}))
        with patch('backend.services.knowledge.model_client', side_effect=RuntimeError('private-key')):
            result = self.ask('申请归还时可以替别人提交吗？', self.managers[0])
        self.assertIn('不能代他人申请', result['answer'])
        self.assertIn('暂时不可用', result['retrieval']['warning'])
        self.assertNotIn('private-key', str(result))
        with closing(connect()) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM loan_return_submissions').fetchone()[0], 0)

    def test_unified_live_routes_and_clarification_without_model(self):
        for question, title in [('分工现在有几条没完成？','实时任务统计'),
                                ('报账目前有几单？','实时报销统计'),
                                ('借出去的设备有多少条？','实时借用统计'),
                                ('物资现在有多少没还？','实时归还统计')]:
            with self.subTest(question=question):
                result = self.ask(question, self.mobile[0])
                self.assertIn(title, [source['name'] for source in result['sources']])
        result = self.ask('怎么申请？', self.mobile[0])
        self.assertEqual(result['retrieval']['mode'], 'clarification')
        self.assertEqual(result['sources'], [])

    def test_unified_followup_changes_topic_and_calendar_aliases(self):
        result = self.ask('那报账怎么申请呢？', previousQuestions=['如何创建活动？'])
        self.assertIn('报销', [source['name'] for source in result['sources']])
        self.assertNotIn('创建活动与日程', [source['name'] for source in result['sources']])
        now = datetime(2030, 1, 1, 23, 50, tzinfo=chinaZone)
        with closing(connect()) as db:
            actor = dict(db.execute('SELECT * FROM members WHERE id=?', (self.memberIds[0],)).fetchone())
            text = schedule_context(db, actor, False, '明儿活动有哪些？', now)[0].page_content
            self.assertIn('2030-01-02 00:00', text)
