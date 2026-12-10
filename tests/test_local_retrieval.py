"""本地检索适配层认证、批量格式与输入边界；无需下载模型。"""
import unittest
from importlib.util import find_spec

import numpy as np
from fastapi.testclient import TestClient

@unittest.skipUnless(find_spec('tokenizers'), '未安装可选本地检索依赖')
class LocalRetrievalTests(unittest.TestCase):
    def test_authorization_model_names_formats_and_limits(self):
        from backend.local_retrieval import create_app
        class Runtime:
            embeddingName = 'embedding'
            rerankName = 'rerank'

            def infer(self, kind, inputs):
                return np.array([[3., 4.]] * len(inputs)) if kind == 'embedding' else np.array([[-2.], [2.]])

        with TestClient(create_app({'accessKey': 'local-test-key-at-least-24-characters'}, Runtime())) as client:
            self.assertEqual(client.post('/rerank', json={}).status_code, 401)
            client.headers['Authorization'] = 'Bearer local-test-key-at-least-24-characters'
            response = client.post('/v1/embeddings', json={'model': 'embedding', 'input': ['合成甲', '合成乙']})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()['data'][1]['index'], 1)
            self.assertAlmostEqual(response.json()['data'][0]['embedding'][0], .6)
            ranked = client.post('/rerank', json={'model': 'rerank', 'query': '活动', 'documents': ['发票', '立项'], 'top_n': 1}).json()
            self.assertEqual(ranked['results'][0]['index'], 1)
            self.assertGreater(ranked['results'][0]['relevance_score'], .8)
            for body in [{'model': 'other', 'input': ['文本']}, {'model': 'embedding', 'input': [' ']},
                         {'model': 'embedding', 'input': ['字' * 32001]}]:
                self.assertEqual(client.post('/v1/embeddings', json=body).status_code, 422)
