"""检索指标按全部标注依据计召回，无依据题不并入相关性均分。"""
import unittest
from tests.retrieval_model_evaluation import metrics, aggregate


class RetrievalEvaluationMetricTests(unittest.TestCase):
    def test_multiple_evidence_missing_and_no_answer(self):
        score=metrics(['wrong','a','other'],['a','b'])
        self.assertEqual(score['hit1'],0)
        self.assertEqual(score['recall5'],.5)
        self.assertEqual(score['mrr5'],.5)
        self.assertEqual(metrics([],['a'])['recall5'],0)
        self.assertIsNone(metrics(['a'],[]))
        self.assertEqual(aggregate([score,None])['cases'],1)
        self.assertEqual(metrics(['a','b'],['a','b'])['ndcg5'],1)
