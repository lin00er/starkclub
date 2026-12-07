"""知识库问答、索引及社长专用模型配置接口。"""
from urllib.parse import urlsplit

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from .admin import Database, failure, success
from .membership import admin
from .work import actor_for
from .documents import visible_documents
from ..services.knowledge import answer_question, index_documents, model_client, secret_cipher
from ..services.hybrid_retrieval import authorized_chunks, ensure_vectors, RetrievalServiceError
from ..services.assistant_context import system_context, schedule_context, operational_answer
from ..services.business_context import business_context
from ..services.assistant_intents import classify_question, contextual_question
from ..services.permissions import requestCapability,effective_actor

router = APIRouter(prefix='/api')


class ModelSettings(BaseModel):
    baseUrl: str = Field(min_length=1, max_length=500)
    modelName: str = Field(min_length=1, max_length=120)
    apiKey: str = Field(default='', max_length=4000)
    clearApiKey: bool = False


class Question(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    category: str | None = Field(default=None, max_length=80)
    selectedText:str=Field(default='',max_length=4000)
    selectionSource:str=Field(default='',max_length=100)
    previousQuestions: list[str] = Field(default_factory=list, max_length=3)


@router.get('/model-settings')
def get_model_settings(request: Request, db: Database):
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    row = db.execute('SELECT * FROM model_settings WHERE id = 1').fetchone()
    return success({'baseUrl': row['base_url'] if row else '', 'modelName': row['model_name'] if row else '',
                    'hasApiKey': bool(row and row['api_key'])})


@router.put('/model-settings')
def save_model_settings(body: ModelSettings, request: Request, db: Database):
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    url = body.baseUrl.strip().rstrip('/')
    parsed = urlsplit(url)
    if (parsed.scheme not in ('http', 'https') or not parsed.hostname or parsed.username or parsed.password
            or parsed.query or parsed.fragment or not body.modelName.strip()):
        return failure(422, '请填写有效的 HTTP(S) API 基础地址和模型名')
    if url.endswith('/chat/completions'):
        url = url[:-len('/chat/completions')]
    prior = db.execute('SELECT api_key FROM model_settings WHERE id = 1').fetchone()
    key = '' if body.clearApiKey else (prior['api_key'] if prior else '')
    if body.apiKey.strip():
        key = secret_cipher().encrypt(body.apiKey.strip().encode()).decode()
    with db:
        db.execute('''INSERT INTO model_settings(id, base_url, model_name, api_key) VALUES (1, ?, ?, ?)
                      ON CONFLICT(id) DO UPDATE SET base_url=excluded.base_url, model_name=excluded.model_name,
                      api_key=excluded.api_key, update_time=CURRENT_TIMESTAMP''', (url, body.modelName.strip(), key))
    return success()


@router.post('/model-settings/tests')
def test_model(request: Request, db: Database):
    _, error = admin(request, db, president=True)
    if error is not None:
        return error
    settings = db.execute('SELECT * FROM model_settings WHERE id = 1').fetchone()
    if not settings:
        return failure(409, '请先保存模型配置')
    try:
        model_client(settings).invoke('请只回复：连接成功')
    except Exception:
        return failure(502, '模型连接失败，请检查 API 地址、模型名、密钥和服务状态')
    return success({'message': '模型连接成功'})


@router.post('/knowledge-indexes')
def build_knowledge_index(request: Request, db: Database, category: str | None = None, rebuildVectors: bool = False):
    actor, error = admin(request, db)
    if error is not None:
        return error
    documents = [row for row in visible_documents(db, actor, category=category) if not row['is_template']]
    report = index_documents(db, documents)
    settings = db.execute('SELECT * FROM retrieval_settings WHERE id=1').fetchone()
    if settings is not None and settings['enabled']:
        try:
            chunks = authorized_chunks(db, documents)
            vectors = ensure_vectors(db, chunks, settings, force=rebuildVectors)
            for item in report:
                item['vectorChunks'] = sum(row['document_id'] == item['id'] and row['id'] in vectors for row in chunks)
                item['status'] += ' · 向量已更新'
        except RetrievalServiceError as error:
            return failure(502, str(error))
    else:
        for item in report:
            item['vectorChunks'] = 0
            item['status'] += ' · 仅文字索引，混合检索未启用'
    return success(report)


@router.post('/knowledge-questions')
def ask_knowledge(body: Question, request: Request, db: Database):
    return answer_current_question(body,request,db)


def answer_current_question(body,request,db,memory=None):
    actor, error, web = actor_for(request, db)
    if error is not None:
        return error
    if not body.question.strip():
        return failure(422, '请输入问题')
    if any(len(question) > 2000 for question in body.previousQuestions):
        return failure(422, '历史问题过长')
    question = body.question.strip()
    contextQuestion = contextual_question(question, body.previousQuestions)
    intent = classify_question(contextQuestion)
    if intent.clarification and not body.selectedText.strip():
        return success({'answer': '你想办理哪一类事务呢？可以告诉我是活动、任务、报销、物资借还，还是其他功能，我再帮你找对应入口～',
                        'sources': [], 'retrieval': {'mode': 'clarification', 'returned': 0}})
    settings = db.execute('SELECT * FROM model_settings WHERE id = 1').fetchone()
    # 同一识别结果供三类上下文复用；各查询仍重建对应功能权限上下文。
    business = business_context(request, db, actor, web, contextQuestion, intent=intent)
    operational = business + system_context(contextQuestion, intent=intent) + schedule_context(db, actor, web, contextQuestion, intent=intent)
    if body.selectedText.strip():
        from langchain_core.documents import Document
        selection=Document(page_content='用户主动选中的文字（来源标签仅是用户提供，未经系统核验，不代表权限或当前事实）：'+body.selectedText.strip(),metadata={'type':'selection','name':'用户选中内容'})
        operational.append(selection)
        if not settings:return failure(409,'选中文字问答需要先配置聊天模型，请联系社长')
    if operational:
        try:
            return success(operational_answer(operational, contextQuestion, settings, actor, memory=memory)) if memory else success(operational_answer(operational, contextQuestion, settings, actor))
        except Exception:
            if body.selectedText.strip():return failure(502,'选中文字问答暂时不可用，请重试；引用与问题已保留')
            result = operational_answer(operational, contextQuestion, None, actor)
            result['retrieval']['warning'] = '聊天模型暂时不可用，直接展示可信的系统指南与授权日程；未执行业务操作'
            return success(result)
    if not settings:
        return failure(409, '模型尚未配置，请社长在右上角“设置→模型API配置”页面设置')
    if actor.get('originalRole',actor['role'])!='president' and actor.get('permissions') is not None and 'documents.read' not in actor['permissions']:
        return failure(403,'当前账号未获文档查看权限，请联系社长分配')
    token=requestCapability.set('documents.read')
    try:
        docActor=effective_actor(db,actor)
        documents = [row for row in visible_documents(db, docActor, category=body.category) if not row['is_template']]
    finally:requestCapability.reset(token)
    index_documents(db, documents)
    try:
        question = ('此前用户问题（仅用于理解指代）：' + '；'.join(body.previousQuestions) + '\n当前问题：' + body.question.strip()) if body.previousQuestions else body.question.strip()
        return success(answer_question(db, documents, question, settings,memory=memory)) if memory else success(answer_question(db, documents, question, settings))
    except RetrievalServiceError as error:
        return failure(502, str(error))
    except Exception:
        return failure(502, 'AI 服务暂时不可用，请检查模型配置后重试；文档仍可预览和下载')
