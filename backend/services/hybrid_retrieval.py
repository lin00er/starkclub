"""双路召回、RRF 融合及 API 重排；调用者仅可传入已经授权的文档。"""
import hashlib
import json
import math
from collections import defaultdict

import httpx
from langchain_core.documents import Document
from rank_bm25 import BM25Okapi


class RetrievalServiceError(RuntimeError):
    """只向客户端传递可操作的错误，不返回外部响应或密钥。"""


def config_signature(settings):
    value = settings['embedding_base_url'] + '\n' + settings['embedding_model']
    return hashlib.sha256(value.encode()).hexdigest()


def request_json(url, key, payload, label):
    from .knowledge import secret_cipher

    try:
        headers = {'Content-Type': 'application/json'}
        if key:
            token = secret_cipher().decrypt(key.encode()).decode()
            headers['Authorization'] = 'Bearer ' + token
        # 不跟随跨站重定向，防止模型凭证随重定向发送到其他服务。
        with httpx.Client(timeout=35, follow_redirects=False) as client:
            response = client.post(url, json=payload, headers=headers)
            response.raise_for_status()
            return response.json()
    except Exception:
        raise RetrievalServiceError(label + ' 服务调用失败，请检查地址、模型名、密钥或服务状态') from None


def normalized_vector(vector):
    if not isinstance(vector, list) or not vector or len(vector) > 65536:
        raise ValueError('向量形状无效')
    if any(isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) for value in vector):
        raise ValueError('向量数值无效')
    norm = math.hypot(*vector)
    if not norm or not math.isfinite(norm):
        raise ValueError('向量范数无效')
    return [float(value / norm) for value in vector]


def embed_texts(settings, texts):
    data = request_json(settings['embedding_base_url'].rstrip('/') + '/embeddings', settings['embedding_key'],
                        {'model': settings['embedding_model'], 'input': texts, 'encoding_format': 'float'}, 'Embedding')
    try:
        entries = data['data']
        if not isinstance(entries, list) or len(entries) != len(texts):
            raise ValueError('返回向量数量不符')
        byIndex = {}
        for entry in entries:
            index = entry['index']
            if type(index) is not int or not 0 <= index < len(texts) or index in byIndex:
                raise ValueError('向量索引无效')
            byIndex[index] = normalized_vector(entry['embedding'])
        vectors = [byIndex[index] for index in range(len(texts))]
        if len({len(vector) for vector in vectors}) != 1:
            raise ValueError('向量维度不一致')
        return vectors
    except (KeyError, ValueError, TypeError):
        raise RetrievalServiceError('Embedding 返回格式无效，需要 OpenAI 兼容的浮点向量响应') from None


def authorized_chunks(db, documents):
    """权限在读取候选前确定，批准模板与正文均可检索；审批和删除状态再次核验。"""
    ids = {row['id'] for row in documents}
    if not ids:
        return []
    result = []
    # 避免 SQLite 参数上限；无权文件的内容不会进入后续处理或模型请求。
    documentIds = sorted(ids)
    for start in range(0, len(documentIds), 400):
        batch = documentIds[start:start + 400]
        placeholders = ','.join('?' for _ in batch)
        result.extend(db.execute(f'''SELECT c.id,c.document_id,c.chunk_index,c.content,d.is_template FROM knowledge_chunks c
            JOIN documents d ON d.id=c.document_id WHERE c.document_id IN ({placeholders})
            AND d.deleted_at IS NULL AND d.approval_status='approved' ORDER BY c.id''', batch).fetchall())
    return result


def ensure_vectors(db, rows, settings, force=False):
    signature = config_signature(settings)
    cached = {}
    rowIds = [row['id'] for row in rows]
    for start in range(0, len(rowIds), 400):
        batch = rowIds[start:start + 400]
        placeholders = ','.join('?' for _ in batch)
        for row in db.execute(f'SELECT * FROM knowledge_vectors WHERE model_signature=? AND chunk_id IN ({placeholders})', [signature, *batch]):
            cached[row['chunk_id']] = row
    vectors, pending = {}, []
    for row in rows:
        digest = hashlib.sha256(row['content'].encode()).hexdigest()
        saved = cached.get(row['id'])
        try:
            if force or saved is None or saved['content_hash'] != digest:
                raise ValueError('需要更新')
            vector = normalized_vector(json.loads(saved['vector_json']))
            if len(vector) != saved['dimensions']:
                raise ValueError('维度无效')
            vectors[row['id']] = vector
        except (ValueError, TypeError):
            pending.append((row, digest))
    from .assistant_runtime import checkpoint
    for start in range(0, len(pending), 32):
        checkpoint('正在建立授权资料向量')
        batch = pending[start:start + 32]
        embedded = embed_texts(settings, [row['content'] for row, _ in batch])
        with db:
            for (row, digest), vector in zip(batch, embedded):
                # 并发修改或删除后不回填旧片段，外键同时防止写入孤立向量。
                current = db.execute('''SELECT 1 FROM knowledge_chunks c JOIN documents d ON d.id=c.document_id
                    WHERE c.id=? AND c.content=? AND d.approval_status='approved' AND d.deleted_at IS NULL''',
                                     (row['id'], row['content'])).fetchone()
                if current is None:
                    continue
                db.execute('''INSERT INTO knowledge_vectors(chunk_id,model_signature,content_hash,dimensions,vector_json)
                    VALUES (?,?,?,?,?) ON CONFLICT(chunk_id,model_signature) DO UPDATE SET content_hash=excluded.content_hash,
                    dimensions=excluded.dimensions,vector_json=excluded.vector_json,update_time=CURRENT_TIMESTAMP''',
                           (row['id'], signature, digest, len(vector), json.dumps(vector, separators=(',', ':'))))
                vectors[row['id']] = vector
    if len({len(vector) for vector in vectors.values()}) > 1:
        raise RetrievalServiceError('缓存向量维度不一致，请在模型配置页重建当前模型的向量索引')
    return vectors


def lexical_ranks(rows, question, limit):
    from .knowledge import tokens

    if not rows:
        return []
    corpus = [tokens(row['content']) or [''] for row in rows]
    query = tokens(question)
    if not query:
        return []
    scores = BM25Okapi(corpus, epsilon=0.5).get_scores(query)
    matched = [index for index in range(len(rows)) if set(query) & set(corpus[index])]
    return sorted(matched, key=lambda index: (scores[index], len(set(query) & set(corpus[index])), -rows[index]['id']), reverse=True)[:limit]


def fuse_ranks(vectorRanks, lexicalRanks, limit):
    scores = defaultdict(float)
    for ranks in (vectorRanks, lexicalRanks):
        for rank, index in enumerate(ranks, 1):
            scores[index] += 1 / (60 + rank)
    return sorted(scores, key=lambda index: (-scores[index], index))[:limit]


def rerank_texts(settings, question, candidates):
    if not candidates:
        return []
    result = request_json(settings['rerank_url'], settings['rerank_key'], {
        'model': settings['rerank_model'], 'query': question, 'documents': candidates,
        'top_n': min(settings['final_count'], len(candidates)), 'return_documents': False,
    }, 'Rerank')
    try:
        entries = result['results']
        if not isinstance(entries, list) or len(entries) > min(settings['final_count'], len(candidates)):
            raise ValueError('重排数量无效')
        seen, scored = set(), []
        for entry in entries:
            index, score = entry['index'], entry['relevance_score']
            if (type(index) is not int or not 0 <= index < len(candidates) or index in seen
                    or isinstance(score, bool) or not isinstance(score, (int, float)) or not math.isfinite(score)):
                raise ValueError('重排索引或分数无效')
            seen.add(index)
            if score >= settings['min_rerank_score']:
                scored.append((index, float(score)))
        return sorted(scored, key=lambda item: (-item[1], item[0]))
    except (KeyError, ValueError, TypeError):
        raise RetrievalServiceError('Rerank 返回格式无效，需要 results 中的 index 和 relevance_score') from None


def hybrid_retrieve(db, documents, question, settings):
    from .assistant_runtime import checkpoint
    from .knowledge_extraction import retrieval_document
    checkpoint('正在检索授权资料')
    rows = authorized_chunks(db, documents)
    if not rows:
        return [], {'mode': 'hybrid', 'vectorCandidates': 0, 'bm25Candidates': 0, 'fusedCandidates': 0, 'returned': 0}
    vectors = ensure_vectors(db, rows, settings)
    rows = [row for row in rows if row['id'] in vectors]
    queryVector = embed_texts(settings, [question])[0]
    if any(len(vector) != len(queryVector) for vector in vectors.values()):
        raise RetrievalServiceError('查询向量与缓存维度不一致，请检查模型并重建向量索引')
    limit = settings['candidate_count']
    similarities = {index: sum(a * b for a, b in zip(queryVector, vectors[row['id']]))
                    for index, row in enumerate(rows) if row['id'] in vectors}
    vectorRanks = sorted(similarities, key=lambda index: (-similarities[index], rows[index]['id']))[:limit]
    lexicalRanks = lexical_ranks(rows, question, limit)
    fused = fuse_ranks(vectorRanks, lexicalRanks, min(2 * limit, 100))
    checkpoint('正在重排相关依据')
    ranked = rerank_texts(settings, question, [rows[index]['content'] for index in fused])
    names = {row['id']: row['name'] for row in documents}
    chunks = []
    for position, score in ranked:
        index = fused[position]
        row = rows[index]
        chunks.append(retrieval_document(row, names[row['document_id']], rerankScore=score, vectorScore=similarities.get(index),
            channels=[name for name, ranks in [('vector', vectorRanks), ('bm25', lexicalRanks)] if index in ranks]))
    return chunks, {'mode': 'hybrid', 'vectorCandidates': len(vectorRanks), 'bm25Candidates': len(lexicalRanks),
                    'fusedCandidates': len(fused), 'returned': len(chunks)}
