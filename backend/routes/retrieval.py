"""社长独立配置 Embedding、Rerank 服务；密钥不返回客户端。"""
from urllib.parse import urlsplit

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from .admin import Database, success, failure
from .membership import admin
from ..services.knowledge import secret_cipher
from ..services.hybrid_retrieval import RetrievalServiceError, embed_texts, rerank_texts

router = APIRouter(prefix='/api')


class RetrievalSettings(BaseModel):
    enabled: bool = True
    embeddingBaseUrl: str = Field(min_length=1, max_length=500)
    embeddingModel: str = Field(min_length=1, max_length=200)
    embeddingKey: str = Field(default='', max_length=4000)
    clearEmbeddingKey: bool = False
    rerankUrl: str = Field(min_length=1, max_length=500)
    rerankModel: str = Field(min_length=1, max_length=200)
    rerankKey: str = Field(default='', max_length=4000)
    clearRerankKey: bool = False
    candidateCount: int = Field(default=20, ge=5, le=50)
    finalCount: int = Field(default=5, ge=1, le=10)
    minRerankScore: float = Field(default=0, ge=0, le=1, allow_inf_nan=False)


def valid_url(value):
    try:
        parsed = urlsplit(value)
        return (parsed.scheme in ('http', 'https') and parsed.hostname and not parsed.username and not parsed.password
                and not parsed.query and not parsed.fragment and not any(ord(char) < 33 for char in value))
    except ValueError:
        return False


@router.get('/retrieval-settings')
def get_retrieval_settings(request: Request, db: Database):
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    row = db.execute('SELECT * FROM retrieval_settings WHERE id=1').fetchone()
    if row is None:
        return success({'enabled': False, 'embeddingBaseUrl': '', 'embeddingModel': '', 'hasEmbeddingKey': False,
                        'rerankUrl': '', 'rerankModel': '', 'hasRerankKey': False, 'candidateCount': 20,
                        'finalCount': 5, 'minRerankScore': 0})
    return success({'enabled': bool(row['enabled']), 'embeddingBaseUrl': row['embedding_base_url'],
                    'embeddingModel': row['embedding_model'], 'hasEmbeddingKey': bool(row['embedding_key']),
                    'rerankUrl': row['rerank_url'], 'rerankModel': row['rerank_model'], 'hasRerankKey': bool(row['rerank_key']),
                    'candidateCount': row['candidate_count'], 'finalCount': row['final_count'], 'minRerankScore': row['min_rerank_score']})


@router.put('/retrieval-settings')
def save_retrieval_settings(body: RetrievalSettings, request: Request, db: Database):
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    embeddingUrl = body.embeddingBaseUrl.strip().rstrip('/')
    if embeddingUrl.endswith('/embeddings'):
        embeddingUrl = embeddingUrl[:-len('/embeddings')]
    rerankUrl = body.rerankUrl.strip().rstrip('/')
    if not valid_url(embeddingUrl) or not valid_url(rerankUrl) or not body.embeddingModel.strip() or not body.rerankModel.strip():
        return failure(422, '请填写有效的服务地址和模型名称')
    if body.finalCount > body.candidateCount:
        return failure(422, '最终片段数不能超过每路候选数')
    prior = db.execute('SELECT * FROM retrieval_settings WHERE id=1').fetchone()
    keys = []
    for field, newValue, clear in [('embedding_key', body.embeddingKey, body.clearEmbeddingKey), ('rerank_key', body.rerankKey, body.clearRerankKey)]:
        key = '' if clear else (prior[field] if prior else '')
        if newValue.strip():
            key = secret_cipher().encrypt(newValue.strip().encode()).decode()
        keys.append(key)
    with db:
        db.execute('''INSERT INTO retrieval_settings(id,enabled,embedding_base_url,embedding_model,embedding_key,
                      rerank_url,rerank_model,rerank_key,candidate_count,final_count,min_rerank_score)
                      VALUES (1,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,
                      embedding_base_url=excluded.embedding_base_url,embedding_model=excluded.embedding_model,
                      embedding_key=excluded.embedding_key,rerank_url=excluded.rerank_url,rerank_model=excluded.rerank_model,
                      rerank_key=excluded.rerank_key,candidate_count=excluded.candidate_count,
                      final_count=excluded.final_count,min_rerank_score=excluded.min_rerank_score,update_time=CURRENT_TIMESTAMP''',
                   (body.enabled, embeddingUrl, body.embeddingModel.strip(), keys[0], rerankUrl, body.rerankModel.strip(), keys[1],
                    body.candidateCount, body.finalCount, body.minRerankScore))
    return success()


@router.post('/retrieval-settings/tests')
def test_retrieval_settings(request: Request, db: Database):
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    settings = db.execute('SELECT * FROM retrieval_settings WHERE id=1').fetchone()
    if settings is None:
        return failure(409, '请先保存混合检索配置')
    try:
        vectors = embed_texts(settings, ['社团活动需要提前提交策划案。', '费用报销应附发票。'])
        results = rerank_texts(settings, '活动如何立项？', ['社团活动需要提前提交策划案。', '费用报销应附发票。'])
        return success({'message': 'Embedding 与 Rerank 连接成功', 'dimensions': len(vectors[0]), 'reranked': len(results)})
    except RetrievalServiceError as error:
        return failure(502, str(error))
