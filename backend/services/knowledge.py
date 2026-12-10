"""文档提取、LangChain 分块检索及模型配置。检索集合必须由接口先完成权限过滤。"""
import os
import io
import re
import zipfile
from pathlib import Path

from cryptography.fernet import Fernet
from langchain_core.documents import Document
from langchain_core.runnables import RunnableLambda
from langchain_openai import ChatOpenAI
from langchain_text_splitters import RecursiveCharacterTextSplitter
from rank_bm25 import BM25Okapi


answerStyle = (
    '用活泼可爱、自然亲切的中文回答，像陪同学一起打理社团的小书本助手。直接回应问题，不使用固定开场白或反复自我介绍。'
    '可以偶尔用“好呀”“一起看看”等轻松表达，每次最多1～2个贴合内容的表情，不强行卖萌，不堆叠语气词。'
    '涉及金额、审核、权限、失败或缺失信息时准确直说，不用可爱语气淡化风险或编造成功结果。'
    '使用Markdown排版，按需要用简短小标题、加粗、编号步骤、列表或表格；不强制套用同一种结构。'
    '默认简洁易懂，先给结论，再列3～5个关键点；能用一句话说清就不展开，避免术语和重复说明。操作问题写清入口、关键步骤和结果；'
    '日程问题列出具体日期、起止时间、地点和审批状态；资料问题解释结论与关键依据。'
    '只有用户明确要求详细时才展开。涉及多角色审批、分支或4步以上的复杂事务，附一张简短流程图。'
    '流程图使用flowchart代码围栏，内容为JSON：{"nodes":[{"id":"a","label":"提交申请"},{"id":"b","label":"负责人审批"}],"edges":[{"from":"a","to":"b","label":""}]}。'
    '最多12节点、20连线，不使用循环；退回步骤使用单独节点，label只写纯文本。图外只补充关键条件，不重复整段流程。'
    '保留必要的角色限制、缺失信息和[1]式来源，不堆砌检索术语、免责声明、重复提醒或结尾邀约。'
    '不虚构流程、按钮、活动或事实，资料不足简短说清缺什么。'
)


def secret_cipher():
    """API Key 加密入库；本地密钥与 SQLite 同目录，可通过环境变量另行托管。"""
    from ..club_context import database_path, currentClub
    key = None if currentClub.get() else os.getenv('STACKCLUB_MODEL_ENCRYPTION_KEY')
    if not key:
        dbPath = database_path()
        keyPath = dbPath.with_suffix('.model-key')
        if not keyPath.exists():
            keyPath.parent.mkdir(parents=True, exist_ok=True)
            try:
                with keyPath.open('xb') as output:
                    output.write(Fernet.generate_key())
                keyPath.chmod(0o600)
            except FileExistsError:
                pass
        key = keyPath.read_bytes()
    return Fernet(key)


def extract_text(path, name):
    suffix = Path(name).suffix.lower()
    if suffix in ('.txt', '.md'):
        content = path.read_bytes()
        try:
            return content.decode('utf-8-sig')
        except UnicodeDecodeError:
            return content.decode('gb18030')
    if suffix == '.pdf':
        from pypdf import PdfReader
        reader = PdfReader(path)
        if len(reader.pages) > 300:
            raise ValueError('文档超过 300 页')
        return '\n'.join(page.extract_text() or '' for page in reader.pages)
    if suffix in ('.docx', '.xlsx'):
        with zipfile.ZipFile(path) as archive:
            if sum(item.file_size for item in archive.infolist()) > 30 * 1024 * 1024:
                raise ValueError('文档解压内容过大')
            if suffix == '.docx':
                from defusedxml.ElementTree import fromstring
                root = fromstring(archive.read('word/document.xml'))
                ns = {'w': 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}
                return '\n'.join(''.join(p.itertext()) for p in root.findall('.//w:p', ns))
        from openpyxl import load_workbook
        workbook = load_workbook(io.BytesIO(path.read_bytes()), read_only=True, data_only=True, keep_links=False)
        try:
            lines = []
            for sheet in workbook:
                lines.append(sheet.title)
                for row in sheet.iter_rows(max_row=10000, max_col=50, values_only=True):
                    lines.append(' '.join(str(item) for item in row if item is not None))
            return '\n'.join(lines)
        finally:
            workbook.close()
    return ''


def index_documents(db, documents):
    from ..routes.documents import storage_path
    from .assistant_runtime import checkpoint

    report = []
    splitter = RecursiveCharacterTextSplitter(chunk_size=900, chunk_overlap=120,
                                              separators=['\n\n', '\n', '。', '；', ' ', ''])
    for document in documents:
        checkpoint('正在读取文档与本地OCR')
        count = db.execute('SELECT COUNT(*) FROM knowledge_chunks WHERE document_id = ?', (document['id'],)).fetchone()[0]
        from .knowledge_extraction import parserVersion,extract_sections,split_sections
        first=db.execute('SELECT content FROM knowledge_chunks WHERE document_id=? ORDER BY chunk_index LIMIT 1',(document['id'],)).fetchone()
        current=bool(first and first[0].startswith(parserVersion))
        status = '已建立索引' if current else '无可提取文字'
        if not current:
            try:
                chunks = split_sections(extract_sections(storage_path(document['storage_key']),document['name']),splitter)
                with db:
                    db.execute('DELETE FROM knowledge_vectors WHERE chunk_id IN (SELECT id FROM knowledge_chunks WHERE document_id=?)',(document['id'],))
                    db.execute('DELETE FROM knowledge_chunks WHERE document_id=?',(document['id'],))
                    db.executemany('INSERT OR IGNORE INTO knowledge_chunks(document_id, chunk_index, content) VALUES (?, ?, ?)',
                                   [(document['id'], index, chunk) for index, chunk in enumerate(chunks)])
                count = len(chunks)
                if count:
                    status = '已建立索引'
            except Exception:
                status = '提取失败，请检查文件或人工阅读'
        warnings=[row[0].split('；注意：',1)[1].split('】',1)[0] for row in db.execute('SELECT content FROM knowledge_chunks WHERE document_id=?',(document['id'],)) if '；注意：' in row[0]]
        if warnings:status+=' · '+'；'.join(dict.fromkeys(warnings))
        report.append({'id': document['id'], 'name': document['name'], 'chunks': count, 'status': status})
    return report


def tokens(text):
    """英文按词、中文按单字及相邻双字切分，支持无需嵌入服务的本地检索。"""
    words = re.findall(r'[a-z0-9]+|[\u4e00-\u9fff]+', text.lower())
    result = []
    for word in words:
        if re.match(r'[\u4e00-\u9fff]', word):
            result.extend(word)
            result.extend(word[index:index + 2] for index in range(len(word) - 1))
        else:
            result.append(word)
    return result


def retrieve(db, documents, question):
    names = {row['id']: row['name'] for row in documents}
    if not names:
        return []
    # 先按已授权文件集合过滤，再排序，绝不把其他部门片段放进模型上下文。
    from .hybrid_retrieval import authorized_chunks
    rows = authorized_chunks(db, documents)
    if not rows:
        return []
    corpus = [tokens(row['content']) for row in rows]
    query = tokens(question)
    if not query:
        return []
    ranker = BM25Okapi(corpus, epsilon=0.5)
    scores = ranker.get_scores(query)
    # 极小语料的 BM25 分数可能为零，用命中率作为稳定的次排序。
    ranked = sorted(range(len(rows)), key=lambda index: (scores[index], sum(token in corpus[index] for token in set(query))), reverse=True)
    from .knowledge_extraction import retrieval_document
    return [retrieval_document(rows[index], names[rows[index]['document_id']])
            for index in ranked[:5] if set(query) & set(corpus[index])]


def model_client(settings, *, timeout=60, maxTokens=3000):
    key = secret_cipher().decrypt(settings['api_key'].encode()).decode() if settings['api_key'] else 'not-required'
    return ChatOpenAI(base_url=settings['base_url'], model=settings['model_name'], api_key=key,
                      temperature=0, timeout=timeout, max_retries=0, max_tokens=maxTokens)


def retrieve_context(db, documents, question):
    from .hybrid_retrieval import hybrid_retrieve
    from .assistant_runtime import checkpoint
    checkpoint('正在检索授权资料')
    settings = db.execute('SELECT * FROM retrieval_settings WHERE id=1').fetchone()
    if settings is not None and settings['enabled']:
        return hybrid_retrieve(db, documents, question, settings)
    chunks = retrieve(db, documents, question)
    return chunks, {'mode': 'bm25', 'returned': len(chunks), 'warning': '混合检索尚未启用，当前使用BM25'}


def answer_question(db, documents, question, settings, memory=None, extraChunks=None):
    from .assistant_evidence import grounded_answer
    chunks, retrieval = retrieve_context(db, documents, question)
    chunks = list(extraChunks or []) + chunks
    if not chunks:
        return {'answer': '当前可访问的文档中没有找到相关依据，请上传相关资料或换一种问法。', 'sources': [], 'retrieval': retrieval}
    answer, evidence = grounded_answer(chunks, question, settings, memory)
    if extraChunks:
        retrieval = {**retrieval, 'mode': 'combined', 'documentMode': retrieval['mode'], 'returned': len(chunks)}
    return {'answer': answer, 'retrieval': retrieval, 'citationCheck': evidence,
            'sources': [chunk.metadata | {'citation': index, 'excerpt': chunk.page_content[:1200]}
                        for index, chunk in enumerate(chunks, 1)]}
