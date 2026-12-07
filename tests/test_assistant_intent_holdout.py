"""留出题暴露后转为永久回归；本文件通过率不得再称独立盲测成绩。"""
import json
import unittest
from pathlib import Path
from tests.assistant_evaluation import EvaluationFixture, evaluate


class AssistantIntentHoldoutRegression(unittest.TestCase):
    def setUp(self):
        self.fixture = EvaluationFixture()
        self.addCleanup(self.fixture.doCleanups)
        self.fixture.setUp()
        self.fixture.seed()

    def verify_dataset(self, name):
        path = Path(__file__).parent/'fixtures'/name
        for line in path.read_text(encoding='utf-8').splitlines():
            case = json.loads(line)
            with self.subTest(caseId=case['caseId'], question=case['input']['question']):
                result = evaluate(case, self.fixture)
                self.assertTrue(result['passed'], [check['name'] for check in result['checks'] if not check['passed']])

    def test_round_one_exposed_cases_are_now_regressions(self):
        self.verify_dataset('assistant-intent-holdout-20261202.jsonl')

    def test_round_two_exposed_cases_are_now_regressions(self):
        self.verify_dataset('assistant-intent-holdout-round2-20261202.jsonl')
