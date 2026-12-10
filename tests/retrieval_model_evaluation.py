"""真实本机检索分阶段评测：合成库、预标注资料、只读本机配置，不调用聊天模型。"""
import argparse
import hashlib
import json
import math
import statistics
import time
from collections import defaultdict
from contextlib import closing
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlsplit

import numpy as np

from backend.database import connect
from backend.services import hybrid_retrieval as retrieval
from backend.services.knowledge import index_documents, secret_cipher
from backend.routes.documents import visible_documents
from tests.assistant_evaluation import EvaluationFixture


def metrics(ranked, relevant):
    if not relevant:
        return None
    found = [rank for rank, item in enumerate(ranked, 1) if item in relevant]
    dcg = sum(1 / math.log2(rank + 1) for rank in found if rank <= 5)
    ideal = sum(1 / math.log2(rank + 1) for rank in range(1, min(5, len(relevant)) + 1))
    return {'hit1': float(bool(found and found[0] == 1)), 'recall5': len(set(ranked[:5]) & set(relevant)) / len(relevant),
            'recall20': len(set(ranked[:20]) & set(relevant)) / len(relevant),
            'mrr5': 1 / found[0] if found and found[0] <= 5 else 0., 'ndcg5': dcg / ideal}


def aggregate(items):
    items = [item for item in items if item is not None]
    return {'cases': len(items), **{key: round(statistics.mean(item[key] for item in items), 6)
                                  for key in ('hit1', 'recall5', 'recall20', 'mrr5', 'ndcg5')}} if items else {'cases': 0}


def latency(values):
    values = sorted(values)
    return {'samples': len(values), 'p50Ms': round(statistics.median(values), 2),
            'p95Ms': round(values[math.ceil(.95 * len(values)) - 1], 2), 'maxMs': round(max(values), 2)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--local-config', type=Path, default=Path('.runtime/local-retrieval.json'))
    parser.add_argument('--dataset', type=Path, default=Path('tests/fixtures/retrieval-evaluation-20261208.json'))
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists():
        parser.error('报告已存在，请换文件名，保留首测')
    config = json.loads(args.local_config.read_text(encoding='utf-8'))
    dataset = json.loads(args.dataset.read_text(encoding='utf-8'))
    codePaths = [Path(name) for name in ('backend/local_retrieval.py', 'backend/services/hybrid_retrieval.py',
                 'backend/services/knowledge.py', 'backend/services/knowledge_extraction.py', 'tests/retrieval_model_evaluation.py')]
    hashes = {str(path): hashlib.sha256(path.read_bytes()).hexdigest() for path in codePaths}
    report = {'datasetHash': hashlib.sha256(args.dataset.read_bytes()).hexdigest(), 'codeHashes': hashes,
              'independentBlindTest': False, 'chatModelCalled': False, 'documents': len(dataset['documents']),
              'queries': len(dataset['queries']), 'repeats': 3, 'candidateCount': 20, 'finalCount': 5,
              'results': [], 'serviceCalls': [], 'checks': []}
    fixture = EvaluationFixture()
    originalRequest = retrieval.request_json
    forbidden = set()

    def traced(url, key, payload, label):
        # 不允许评测配置外发合成资料，也不在报告保存请求凭据。
        if urlsplit(url).hostname != '127.0.0.1':
            raise ValueError('本入口仅评测127.0.0.1本机服务')
        text = json.dumps(payload, ensure_ascii=False)
        started = time.perf_counter()
        result = originalRequest(url, key, payload, label)
        report['serviceCalls'].append({'label': label, 'elapsedMs': round((time.perf_counter() - started) * 1000, 2),
                                       'forbiddenInput': any(marker in text for marker in forbidden),
                                       'items': len(payload.get('input', payload.get('documents', [])))})
        return result

    def check(name, passed, **detail):
        report['checks'].append({'name': name, 'passed': bool(passed), **detail})

    def upload(name, text, client=None, approved=True, category='规章制度', **extra):
        item = fixture.ok((client or fixture.owner).post('/api/documents', params={
            'name': name + '.txt', 'category': category, 'access': 'members', **extra}, content=text.encode()))['id']
        if approved:
            fixture.ok(fixture.owner.put(f'/api/documents/{item}/decision', json={'approved': True}))
        return item

    try:
        fixture.setUp()
        encrypted = secret_cipher().encrypt(config['accessKey'].encode()).decode()
        settings = {'embedding_base_url': 'http://127.0.0.1:8001/v1', 'embedding_model': config['embeddingModel'],
                    'embedding_key': encrypted, 'rerank_url': 'http://127.0.0.1:8001/rerank',
                    'rerank_model': config['rerankModel'], 'rerank_key': encrypted,
                    'candidate_count': 20, 'final_count': 5, 'min_rerank_score': 0}
        report['models'] = {'embedding': settings['embedding_model'], 'rerank': settings['rerank_model']}
        idMap = {upload(item['id'], item['text']): item['id'] for item in dataset['documents']}
        with closing(connect()) as db, patch('backend.services.hybrid_retrieval.request_json', side_effect=traced):
            actor = dict(db.execute("SELECT * FROM members WHERE role='president'").fetchone())
            documents = list(visible_documents(db, actor))
            index_documents(db, documents)
            chunks = retrieval.authorized_chunks(db, documents)
            started = time.perf_counter();vectors = retrieval.ensure_vectors(db, chunks, settings)
            report['coldIndexMs'] = round((time.perf_counter() - started) * 1000, 2)
            report['chunks'] = len(chunks)
            calls = len(report['serviceCalls']);retrieval.ensure_vectors(db, chunks, settings)
            check('向量缓存命中不重复请求文档Embedding', len(report['serviceCalls']) == calls)
            queryVectors = []
            for start in range(0, len(dataset['queries']), 32):
                queryVectors.extend(retrieval.embed_texts(settings, [item['question'] for item in dataset['queries'][start:start + 32]]))
            dense = np.array([vectors[item['id']] for item in chunks])
            check('向量维度有限且归一化', dense.shape[1] == 1024 and np.isfinite(dense).all()
                  and np.allclose(np.linalg.norm(dense, axis=1), 1., atol=1e-5))
            for query, vector in zip(dataset['queries'], queryVectors):
                scores = dense @ np.array(vector)
                vectorRanks = sorted(range(len(chunks)), key=lambda index: (-scores[index], chunks[index]['id']))[:20]
                lexical = retrieval.lexical_ranks(chunks, query['question'], 20)
                fused = retrieval.fuse_ranks(vectorRanks, lexical, 40)
                stages = {'bm25': lexical, 'embedding': vectorRanks, 'rrf': fused}
                started = time.perf_counter()
                ranked = retrieval.rerank_texts(settings, query['question'], [chunks[index]['content'] for index in fused])
                stages['rerank'] = [fused[index] for index, score in ranked]
                names = {name: list(dict.fromkeys(idMap[chunks[index]['document_id']] for index in indices))
                         for name, indices in stages.items()}
                result = {**query, 'rankings': names, 'metrics': {name: metrics(ids, query['relevant']) for name, ids in names.items()},
                          'rerankScores': [score for _, score in ranked], 'rerankMs': round((time.perf_counter() - started) * 1000, 2),
                          'allEvidenceInCandidates': set(query['relevant']) <= set(names['rrf']) if query['relevant'] else None}
                report['results'].append(result)
                print(query['id'], 'top=' + str(names['rerank'][:2]), flush=True)
            # 原生产入口三次重复，热缓存、串行，不把批处理预编码冒充线上耗时。
            timings = []
            for repeat in range(3):
                for query in dataset['queries'][:5]:
                    started = time.perf_counter();actual, _ = retrieval.hybrid_retrieve(db, documents, query['question'], settings)
                    timings.append((time.perf_counter() - started) * 1000)
                    expected = next(item for item in report['results'] if item['id'] == query['id'])['rankings']['rerank']
                    actualNames=[idMap[item.metadata['id']] for item in actual]
                    check('生产入口重复排序一致-' + query['id'] + '-' + str(repeat + 1), actualNames == expected)
                    report.setdefault('repeatRankings',[]).append({'queryId':query['id'],'repeat':repeat+1,'ranking':actualNames,'exactOrderMatchesPrepared':actualNames==expected})
            report['warmProductionLatency'] = latency(timings)
            # 真实服务权限/类别/缓存复用：模型调用仍只看到合法文档。
            allowed = upload('本部应急', '合成应急登记，请联系值班负责人。', fixture.managers[0])
            markers = ['CANARY_OTHER_DEPT', 'CANARY_PENDING', 'CANARY_REJECTED', 'CANARY_TEMPLATE', 'CANARY_CATEGORY', 'CANARY_DELETED']
            other = upload('跨部应急', markers[0] + ' 应急登记。', fixture.managers[1])
            upload('待审应急', markers[1], fixture.managers[0], approved=False)
            rejected = upload('驳回应急', markers[2], fixture.managers[0], approved=False)
            fixture.ok(fixture.owner.put(f'/api/documents/{rejected}/decision', json={'approved': False, 'reason': '合成拒绝'}))
            upload('模板应急', markers[3], fixture.managers[0], category='会议记录', isTemplate=True)
            upload('其他类别', markers[4], fixture.managers[0], category='团建')
            deleted = upload('已删应急', markers[5], fixture.managers[0]);fixture.ok(fixture.owner.delete(f'/api/documents/{deleted}'))
            allDocs = list(visible_documents(db, actor))
            index_documents(db, allDocs);retrieval.ensure_vectors(db, retrieval.authorized_chunks(db, allDocs), settings)
            forbidden.update(markers)
            member = dict(db.execute('SELECT * FROM members WHERE id=?', (fixture.memberIds[0],)).fetchone())
            ownDocs = list(visible_documents(db, member, category='规章制度'))
            callStart = len(report['serviceCalls'])
            actual, _ = retrieval.hybrid_retrieve(db, ownDocs, '合成应急登记联系谁？', settings)
            ids = {item.metadata['id'] for item in actual}
            check('获授权资料可召回', allowed in ids)
            check('跨部待审驳回其他类别模板及删除在模型输入前排除', not any(item['forbiddenInput'] for item in report['serviceCalls'][callStart:]) and other not in ids)
            with db:db.execute('UPDATE documents SET access=? WHERE id=?', ('admins', allowed))
            ownDocs = list(visible_documents(db, member, category='规章制度'))
            actual, _ = retrieval.hybrid_retrieve(db, ownDocs, '合成应急登记联系谁？', settings)
            check('已缓存但改为管理员可见后不返回旧来源', allowed not in {item.metadata['id'] for item in actual})
            forbidden.clear()
            # 截断压力：相同前缀、不同尾部的Embedding是否无法区分。
            filler = '常规记录仅说明现场座椅摆放与清扫安排。' * 100
            clue = '停电后联系应急协调员，在十三分钟内报备。'
            tail = filler + clue
            front = clue + filler
            values = retrieval.embed_texts(settings, [filler, tail, front, '停电联系谁，多久报备？'])
            longScores = retrieval.rerank_texts(settings, '停电联系谁，多久报备？', [tail, front])
            report['truncation'] = {'characters': len(tail), 'prefixVsTailCosine': float(np.dot(values[0], values[1])),
                                    'queryVsTailCosine': float(np.dot(values[3], values[1])),
                                    'queryVsFrontCosine': float(np.dot(values[3], values[2])), 'rerank': longScores,
                                    'note': '直接长文本压力样例；另按生产900字符分块核对证据覆盖，不代表所有真实长文档'}
            from tokenizers import Tokenizer
            tokenizer = Tokenizer.from_file(str(Path(config['embeddingDirectory']) / 'tokenizer.json'))
            from langchain_text_splitters import RecursiveCharacterTextSplitter
            text = '常规记录仅说明现场座椅摆放与清扫安排。' * 36 + clue + '常规安排。' * 90
            pieces = RecursiveCharacterTextSplitter(chunk_size=900, chunk_overlap=120, separators=['\n\n', '\n', '。', '；', ' ', '']).split_text(text)
            coverage = []
            for index, piece in enumerate(pieces):
                if clue in piece:
                    start = piece.index(clue);encoded = tokenizer.encode(piece)
                    covered = max(end for begin, end in encoded.offsets[:511]) >= start + len(clue)
                    coverage.append({'chunk': index + 1, 'characters': len(piece), 'tokens': len(encoded.ids), 'clueStart': start,
                                     'clueStartToken': next((i for i, (a,b) in enumerate(encoded.offsets) if a <= start < b), None),
                                     'truncatedTextContainsClue': clue in tokenizer.decode(encoded.ids[:511]) or covered})
            report['truncation']['productionChunks'] = coverage
        report['summary'] = {name: aggregate(item['metrics'][name] for item in report['results']) for name in ('bm25', 'embedding', 'rrf', 'rerank')}
        report['groups'] = {group: {name: aggregate(item['metrics'][name] for item in report['results'] if item['group'] == group)
                                   for name in ('bm25', 'embedding', 'rrf', 'rerank')}
                            for group in sorted({item['group'] for item in report['results']})}
        answerable = [item for item in report['results'] if item['relevant']]
        report['rerankComparison'] = {label: sum((item['metrics']['rerank']['mrr5'] - item['metrics']['rrf']['mrr5']) * sign > 0 for item in answerable)
                                     for label, sign in [('improved', 1), ('regressed', -1)]}
        report['rerankComparison']['unchanged'] = len(answerable) - sum(report['rerankComparison'].values())
        report['noAnswer'] = {'cases': 6, 'returnedResults': sum(bool(item['rankings']['rerank']) for item in report['results'] if not item['relevant']),
                              'note': 'minRerankScore=0；返回相关片段不等于存在答案，未自动选择阈值'}
        report['failedCases'] = [item['id'] for item in answerable if item['metrics']['rerank']['recall5'] < 1]
    except Exception as error:
        report['runError'] = type(error).__name__
        raise
    finally:
        fixture.doCleanups()
        report['codeUnchangedDuringRun'] = all(hashlib.sha256(path.read_bytes()).hexdigest() == hashes[str(path)] for path in codePaths)
        report['checksPassed'] = sum(item['passed'] for item in report['checks'])
        report['checksTotal'] = len(report['checks'])
        with args.output.open('x', encoding='utf-8') as output:
            json.dump(report, output, ensure_ascii=False, indent=2)
    print(json.dumps({'summary': report['summary'], 'checks': [report['checksPassed'], report['checksTotal']],
                      'latency': report['warmProductionLatency'], 'failedCases': report['failedCases']}, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
