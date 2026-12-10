"""通过真实本地 HTTP 模拟服务验证双路召回、重排、向量缓存及权限过滤。"""
import json
import threading
import unittest
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from unittest.mock import patch

from backend.database import connect, initialize_database
from backend.services.hybrid_retrieval import embed_texts, fuse_ranks, normalized_vector, RetrievalServiceError, rerank_texts
from tests import test_regressions as base


class HybridRetrievalTests(unittest.TestCase):
    setUpBase = base.RegressionTests.setUp
    client = base.RegressionTests.client
    member = base.RegressionTests.member
    member_client = base.RegressionTests.member_client
    ok = base.RegressionTests.ok
    activity = base.RegressionTests.activity

    def setUp(self):
        self.setUpBase()
        self.requests = []
        requests = self.requests
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                requests.append((self.path, payload))
                if self.path == '/v1/embeddings':
                    vectors = []
                    for index, text in enumerate(payload['input']):
                        vector = [1.0, 0.0] if ('发票凭证' in text or text == 'refund') else [0.0, 1.0]
                        vectors.append({'index': index, 'embedding': vector})
                    result = {'data': list(reversed(vectors))}
                elif self.path == '/v1/rerank':
                    scores = [{'index': index, 'relevance_score': 0.95 if '发票凭证' in text else 0.2}
                              for index, text in enumerate(payload['documents'])]
                    result = {'results': sorted(scores, key=lambda row: -row['relevance_score'])[:payload['top_n']]}
                else:
                    self.send_error(404); return
                content = json.dumps(result).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(content)))
                self.end_headers(); self.wfile.write(content)

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        def stop():
            self.server.shutdown(); self.server.server_close(); self.thread.join(timeout=2)
        self.addCleanup(stop)
        url = f'http://127.0.0.1:{self.server.server_port}/v1'
        self.config = {'enabled': True, 'embeddingBaseUrl': url, 'embeddingModel': 'test-embedding',
                       'embeddingKey': 'embedding-secret', 'rerankUrl': url + '/rerank', 'rerankModel': 'test-rerank',
                       'rerankKey': 'rerank-secret', 'candidateCount': 20, 'finalCount': 5, 'minRerankScore': 0}
        self.ok(self.owner.put('/api/retrieval-settings', json=self.config))
        self.ok(self.owner.put('/api/model-settings', json={'baseUrl': url, 'modelName': 'mock-chat'}))
        self.modelCalls = []
        calls = self.modelCalls
        class FakeChat:
            def invoke(self, messages):
                calls.append(str(messages))
                return SimpleNamespace(content='需要发票凭证 [1]')
        self.modelPatch = patch('backend.services.knowledge.model_client', return_value=FakeChat())
        self.modelPatch.start()
        self.addCleanup(self.modelPatch.stop)

    def upload(self, text, name='说明.txt', category='规章制度', approved=True, **params):
        docId = self.ok(self.owner.post('/api/documents', params={'name': name, 'category': category, 'access': 'members', **params}, content=text.encode()))['id']
        if approved:
            self.ok(self.owner.put(f'/api/documents/{docId}/decision', json={'approved': True}))
        return docId

    def ask(self, client=None, question='refund', **extra):
        return self.ok((client or self.owner).post('/api/knowledge-questions', json={'question': question, **extra}))

    def test_approved_templates_enter_hybrid_index_but_private_and_pending_stay_out(self):
        first = self.activity(self.departments[0]); second = self.activity(self.departments[1])
        template = self.upload('模板填写发票凭证示例，金额为待填写占位。', name='会议报销模板.txt', category='会议记录', isTemplate=True, activityId=first)
        self.upload('跨部模板秘密发票凭证', category='会议记录', isTemplate=True, activityId=second)
        self.upload('待审模板秘密发票凭证', category='会议记录', isTemplate=True, approved=False, activityId=first)
        result = self.ask(self.mobile[0], category='会议记录')
        self.assertEqual([source['id'] for source in result['sources']], [template])
        self.assertTrue(result['sources'][0]['isTemplate'])
        self.assertIn('不代表实际活动', result['sources'][0]['excerpt'])
        self.assertIn('模板', self.modelCalls[0])
        for forbidden in ('跨部模板秘密', '待审模板秘密'):
            self.assertNotIn(forbidden, str(self.requests))
            self.assertNotIn(forbidden, str(self.modelCalls))
        with closing(connect()) as db:
            self.assertGreater(db.execute('SELECT COUNT(*) FROM knowledge_vectors v JOIN knowledge_chunks c ON c.id=v.chunk_id WHERE c.document_id=?', (template,)).fetchone()[0], 0)
        self.ok(self.owner.delete(f'/api/documents/{template}'))
        self.requests.clear()
        self.assertEqual(self.ask(self.mobile[0], category='会议记录')['sources'], [])
        self.assertEqual(self.requests, [])

    def test_semantic_recall_without_word_overlap_then_rerank(self):
        semantic = self.upload('经费申请须提供发票凭证。', name='财务制度.txt')
        lexical = self.upload('refund keyword unrelated document', name='词面干扰.txt')
        result = self.ask()
        self.assertEqual(result['retrieval'], {'mode':'hybrid','vectorCandidates':2,'bm25Candidates':1,'fusedCandidates':2,'returned':2})
        self.assertEqual([source['id'] for source in result['sources']], [semantic, lexical])
        self.assertEqual(result['sources'][0]['channels'], ['vector'])
        self.assertEqual(result['sources'][0]['rerankScore'], 0.95)
        rerankRequest = next(payload for path, payload in self.requests if path == '/v1/rerank')
        self.assertIn('refund keyword', rerankRequest['documents'][0])
        self.assertIn('发票凭证', self.modelCalls[0])

    def test_cache_persists_and_model_changes_or_rebuild_refresh_vectors(self):
        self.upload('经费申请须提供发票凭证。')
        self.ask()
        self.assertEqual(sum(path == '/v1/embeddings' for path, _ in self.requests), 2)
        initialize_database()
        self.requests.clear(); self.ask()
        self.assertEqual([payload['input'] for path, payload in self.requests if path == '/v1/embeddings'], [['refund']])
        self.ok(self.owner.put('/api/retrieval-settings', json=self.config | {'embeddingModel':'second-embedding'}))
        self.requests.clear(); self.ask()
        self.assertEqual(sum(path == '/v1/embeddings' for path, _ in self.requests), 2)
        with closing(connect()) as db:
            self.assertEqual(db.execute('SELECT COUNT(DISTINCT model_signature) FROM knowledge_vectors').fetchone()[0], 2)
        self.requests.clear()
        report = self.ok(self.owner.post('/api/knowledge-indexes?rebuildVectors=true'))
        self.assertEqual(report[0]['vectorChunks'], 1)
        self.assertEqual(sum(path == '/v1/embeddings' for path, _ in self.requests), 1)

    def test_permission_and_category_filter_happen_before_external_calls(self):
        first = self.activity(self.departments[0]); second = self.activity(self.departments[1])
        allowed = self.upload('本部门发票凭证要求', activityId=first)
        self.upload('跨部门秘密发票凭证 电话123', activityId=second)
        self.upload('待审批秘密发票凭证', approved=False, activityId=first)
        self.upload('模板秘密发票凭证', category='会议记录', isTemplate=True, activityId=first)
        self.upload('其他分类秘密发票凭证', category='团建', activityId=first)
        # 社长可建立全部批准正文的向量，后续成员复用缓存也必须重新过滤权限。
        self.ok(self.owner.post('/api/knowledge-indexes'))
        self.requests.clear()
        result = self.ask(self.mobile[0], category='规章制度')
        self.assertEqual([source['id'] for source in result['sources']], [allowed])
        payloads = str(self.requests)
        for word in ('跨部门秘密', '待审批秘密', '模板秘密', '其他分类秘密'):
            self.assertNotIn(word, payloads)
            self.assertNotIn(word, self.modelCalls[-1])
        self.ok(self.owner.delete(f'/api/documents/{allowed}'))
        self.requests.clear(); result = self.ask(self.mobile[0], category='规章制度')
        self.assertEqual(result['sources'], [])
        self.assertEqual(self.requests, [])
        with closing(connect()) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM knowledge_vectors v JOIN knowledge_chunks c ON c.id=v.chunk_id WHERE c.document_id=?',(allowed,)).fetchone()[0], 0)

    def test_settings_are_private_and_keys_are_separately_encrypted(self):
        self.ok(self.managers[0].get('/api/retrieval-settings'), 403)
        settings = self.ok(self.owner.get('/api/retrieval-settings'))
        self.assertTrue(settings['hasEmbeddingKey'] and settings['hasRerankKey'])
        self.assertNotIn('embedding-secret', str(settings)); self.assertNotIn('rerank-secret', str(settings))
        with closing(connect()) as db:
            old = db.execute('SELECT embedding_key,rerank_key FROM retrieval_settings').fetchone()
            self.assertNotIn('embedding-secret', old['embedding_key'])
        self.ok(self.owner.put('/api/retrieval-settings', json=self.config | {'embeddingKey':'','rerankKey':''}))
        with closing(connect()) as db:
            new = db.execute('SELECT embedding_key,rerank_key FROM retrieval_settings').fetchone()
            self.assertEqual(tuple(old),tuple(new))
        self.ok(self.owner.put('/api/retrieval-settings', json=self.config | {'embeddingKey':'','rerankKey':'','clearEmbeddingKey':True}))
        self.assertFalse(self.ok(self.owner.get('/api/retrieval-settings'))['hasEmbeddingKey'])
        result = self.ok(self.owner.post('/api/retrieval-settings/tests'))
        self.assertEqual(result['dimensions'],2)

    def test_failure_is_explicit_and_never_exposes_external_error_or_calls_chat(self):
        self.upload('发票凭证')
        with patch('backend.services.hybrid_retrieval.request_json', side_effect=RetrievalServiceError('Embedding 服务调用失败')):
            response = self.owner.post('/api/knowledge-questions', json={'question':'refund'})
        self.assertEqual(response.status_code,502)
        self.assertIn('Embedding',response.json()['msg'])
        self.assertEqual(self.modelCalls,[])
        with patch('httpx.Client.post', side_effect=RuntimeError('embedding-secret provider-private-body')):
            response = self.owner.post('/api/retrieval-settings/tests')
        self.assertEqual(response.status_code,502)
        self.assertNotIn('embedding-secret',response.text); self.assertNotIn('provider-private-body',response.text)

    def test_threshold_rejects_all_before_chat_generation(self):
        self.upload('不相关的日程资料')
        self.ok(self.owner.put('/api/retrieval-settings', json=self.config | {'minRerankScore':0.8}))
        result = self.ask()
        self.assertEqual(result['sources'],[])
        self.assertEqual(result['retrieval']['returned'],0)
        self.assertEqual(self.modelCalls,[])

    def test_vector_and_rerank_response_validation(self):
        for invalid in ([0,0], [True,1], [float('nan'),1], [float('inf'),1], [], 'text'):
            with self.assertRaises(ValueError): normalized_vector(invalid)
        with closing(connect()) as db:
            settings=db.execute('SELECT * FROM retrieval_settings').fetchone()
            with patch('backend.services.hybrid_retrieval.request_json', return_value={'data':[{'index':0,'embedding':[1,0]},{'index':0,'embedding':[0,1]}]}):
                with self.assertRaises(RetrievalServiceError): embed_texts(settings,['first','second'])
            with patch('backend.services.hybrid_retrieval.request_json', return_value={'results':[{'index':5,'relevance_score':0.9}]}):
                with self.assertRaises(RetrievalServiceError): rerank_texts(settings,'query',['only one'])

    def test_rrf_deduplicates_and_combines_both_ranked_lists(self):
        self.assertEqual(fuse_ranks([0,1,2],[1,3],10),[1,0,3,2])

    def test_settings_validation_disabled_mode_and_dimension_mismatch(self):
        for change in ({'embeddingBaseUrl':'http://[bad'}, {'rerankUrl':'https://user:password@example.com/rerank'},
                       {'candidateCount':5,'finalCount':10}, {'embeddingModel':' '}):
            self.ok(self.owner.put('/api/retrieval-settings',json=self.config | change),422)
        self.upload('经费申请提供发票凭证')
        self.ok(self.owner.post('/api/knowledge-indexes'))
        with closing(connect()) as db, db:
            db.execute("UPDATE knowledge_vectors SET dimensions=3,vector_json='[1,0,0]'")
        response = self.owner.post('/api/knowledge-questions',json={'question':'refund'})
        self.assertEqual(response.status_code,502)
        self.assertIn('维度',response.json()['msg'])
        self.assertEqual(self.modelCalls,[])
        self.ok(self.owner.post('/api/knowledge-indexes?rebuildVectors=true'))
        self.assertTrue(self.ask()['sources'])
        self.ok(self.owner.put('/api/retrieval-settings',json=self.config | {'enabled':False}))
        self.requests.clear()
        result = self.ask(question='发票凭证')
        self.assertEqual(result['retrieval']['mode'],'bm25')
        self.assertIn('尚未启用',result['retrieval']['warning'])
        self.assertEqual(self.requests,[])
