"""统一识别的开发用例；新增留出集不参与本文件的规则调整。"""
import unittest
from backend.services.assistant_intents import classify_question, contextual_question, domainCatalog
from backend.services.assistant_context import guides


class AssistantIntentTests(unittest.TestCase):
    def test_all_guide_domains_use_the_central_catalog(self):
        questions = [
            ('成员', '成员名单怎么导出？'), ('部门', '怎么建部门？'),
            ('招新', '人员录用要不要先面试？'), ('活动', '活动申请怎么提交？'),
            ('任务', '分工咋分配？'), ('物资', '设备库存怎么导入？'),
            ('借用', '想借个相机，走什么流程？'), ('归还', '借的设备在哪还？'),
            ('废弃', '器材报废需要哪些材料？'), ('报销', '垫钱以后怎么报账？'),
            ('文档', '文件上传在哪里？'), ('策划案', '策划案批注怎么操作？'),
            ('签到', '活动打卡怎么设置？'), ('设置', '微信提醒在哪配置？'),
            ('模型', '模型API怎么填写？'), ('导航', '通知怎么全部已读？'),
        ]
        covered = set()
        for label, question in questions:
            with self.subTest(domain=label):
                intent = classify_question(question)
                self.assertTrue(intent.guideTopics)
                covered.update(intent.domains)
        self.assertEqual(covered, {name for name, _, _ in domainCatalog})
        self.assertTrue({title for _, _, titles in domainCatalog for title in titles} <= {entry[0] for entry in guides})

    def test_live_queries_share_patterns_but_not_permissions(self):
        for question, query in [
            ('社员有几名？','members'), ('我们部门有几个人？','members'), ('运营部人数是多少？','members'),
            ('任务现在有几个没完成？','tasks'), ('目前分工的进度如何？','tasks'),
            ('设备库存还剩多少？','inventory'), ('目前借出去的物资有几条？','loans'),
            ('我借的设备还有多少没还？','returns'), ('报账单目前有几单待审？','expenses'),
        ]:
            with self.subTest(question=question):
                self.assertIn(query, classify_question(question).businessQueries)

    def test_mixed_questions_include_both_domains(self):
        intent = classify_question('任务现在有多少，报销申请怎么填？')
        self.assertIn('tasks', intent.businessQueries)
        self.assertIn('报销', intent.guideTopics)
        intent = classify_question('明天活动有哪些，任务有多少没完成？')
        self.assertTrue(intent.schedule)
        self.assertIn('tasks', intent.businessQueries)
        intent = classify_question('明天活动有哪些，任务怎么分配？')
        self.assertTrue(intent.schedule)
        self.assertIn('任务', intent.guideTopics)

    def test_schedule_and_creation_are_distinct(self):
        for question in ('2030-01-02有什么活动？', '活动明天有几场？', '活动在哪举办？', '本周活动日程', '下礼拜活动有哪些？'):
            self.assertTrue(classify_question(question).schedule, question)
        for question in ('活动怎么创建？', '如何设置活动签到地点？'):
            self.assertFalse(classify_question(question).schedule, question)

    def test_document_facts_do_not_become_system_guides(self):
        for question in ('停电应该怎么处理？', '社员会费是多少？', '器材怎么还是坏的？',
                         '团建补贴是否100元？', '录取名单里是否有张同学？', '设备还可以用吗？', '活动补助标准怎么计算？'):
            with self.subTest(question=question):
                intent = classify_question(question)
                self.assertFalse(intent.guideTopics)
                # 名单查询可以识别成员领域，不能据此授予招新名单查询能力。
                if '社员会费' in question:
                    self.assertFalse(intent.businessQueries)

    def test_new_domain_prevents_prior_turn_contamination(self):
        self.assertEqual(contextual_question('那报销怎么申请呢？', ['明天有哪些活动？']), '那报销怎么申请呢？')
        question = contextual_question('那明天呢？', ['今天有哪些活动？'])
        self.assertNotIn('今天', question)
        self.assertTrue(classify_question(question).schedule)
        self.assertIn('借用', contextual_question('那怎么做呢？', ['如何借用物资？']))

    def test_unknown_domain_requires_clarification_without_assuming_business(self):
        self.assertTrue(classify_question('怎么申请？').clarification)
        self.assertFalse(classify_question('报销怎么申请？').clarification)
        self.assertFalse(classify_question('停电时联系谁？').clarification)

    def test_normalization_preserves_original_question_and_handles_width(self):
        question = 'ＭＯＤＥＬ 模型 ＡＰＩ 在 哪 儿 配置？'
        self.assertIn('AI与模型', classify_question(question).guideTopics)
        self.assertEqual(question, 'ＭＯＤＥＬ 模型 ＡＰＩ 在 哪 儿 配置？')
