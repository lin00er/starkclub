"""本机量化模型的兼容接口；只监听回环地址，文件路径只从本地配置读取。"""
import argparse
import hmac
import json
from pathlib import Path
from threading import Lock

import numpy as np
import onnxruntime as ort
from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field
from tokenizers import Tokenizer


defaultConfig = Path(__file__).resolve().parents[1] / '.runtime/local-retrieval.json'


class EmbeddingInput(BaseModel):
    model: str
    input: list[str] = Field(min_length=1, max_length=32)
    encoding_format: str = 'float'


class RerankInput(BaseModel):
    model: str
    query: str = Field(min_length=1, max_length=8000)
    documents: list[str] = Field(min_length=1, max_length=100)
    top_n: int = Field(default=5, ge=1, le=100)
    return_documents: bool = False


class LocalModels:
    def __init__(self, config):
        self.lock = Lock()
        self.embeddingName = config['embeddingModel']
        self.rerankName = config['rerankModel']
        self.models = {}
        options = ort.SessionOptions()
        options.intra_op_num_threads = 4
        options.inter_op_num_threads = 1
        for kind in ('embedding', 'rerank'):
            folder = Path(config[kind + 'Directory'])
            tokenizer = Tokenizer.from_file(str(folder / 'tokenizer.json'))
            tokenizer.enable_truncation(max_length=512)
            tokenizer.enable_padding(pad_id=1, pad_token='<pad>')
            session = ort.InferenceSession(str(folder / 'model_quantized.onnx'), sess_options=options,
                                           providers=['CPUExecutionProvider'])
            self.models[kind] = (session, tokenizer)

    def infer(self, kind, inputs):
        session, tokenizer = self.models[kind]
        outputName = 'dense_vecs' if kind == 'embedding' else session.get_outputs()[0].name
        result = []
        # CPU按小批次推理，避免32个长片段同时占用大量内存。
        with self.lock:
            for offset in range(0, len(inputs), 2):
                encoded = tokenizer.encode_batch(inputs[offset:offset + 2])
                values = {'input_ids': np.array([item.ids for item in encoded], dtype=np.int64),
                          'attention_mask': np.array([item.attention_mask for item in encoded], dtype=np.int64),
                          'token_type_ids': np.array([item.type_ids for item in encoded], dtype=np.int64)}
                result.extend(session.run([outputName], {item.name: values[item.name] for item in session.get_inputs()})[0])
        return np.asarray(result)


def create_app(config, runtime=None):
    accessKey = config['accessKey']
    if len(accessKey) < 24:
        raise ValueError('本地检索凭据长度不足')
    runtime = runtime or LocalModels(config)
    app = FastAPI(title='社栈本地知识检索', docs_url=None, redoc_url=None, openapi_url=None)

    def authorize(authorization: str = Header(default='')):
        if not hmac.compare_digest(authorization, 'Bearer ' + accessKey):
            raise HTTPException(401, '本地检索凭据无效')

    def validate_texts(texts):
        if any(not text.strip() or len(text) > 32000 for text in texts):
            raise HTTPException(422, '检索文本不能为空或超过32000字符')
        if sum(len(text) for text in texts) > 160000:
            raise HTTPException(422, '本次检索文本总量过大')

    @app.get('/health')
    def health():
        return {'code': 0, 'data': {'status': 'ok'}}

    @app.post('/v1/embeddings', dependencies=[Depends(authorize)])
    def embeddings(body: EmbeddingInput):
        if body.model != runtime.embeddingName or body.encoding_format != 'float':
            raise HTTPException(422, 'Embedding模型或输出格式不匹配')
        validate_texts(body.input)
        vectors = runtime.infer('embedding', body.input)
        if vectors.ndim != 2 or not np.isfinite(vectors).all():
            raise HTTPException(503, '本地向量输出无效')
        vectors = vectors / np.maximum(np.linalg.norm(vectors, axis=1, keepdims=True), 1e-12)
        return {'object': 'list', 'model': body.model, 'data': [
            {'object': 'embedding', 'index': index, 'embedding': vector.tolist()}
            for index, vector in enumerate(vectors)]}

    @app.post('/rerank', dependencies=[Depends(authorize)])
    def rerank(body: RerankInput):
        if body.model != runtime.rerankName:
            raise HTTPException(422, 'Rerank模型不匹配')
        validate_texts(body.documents)
        logits = runtime.infer('rerank', [(body.query, text) for text in body.documents]).reshape(-1)
        if len(logits) != len(body.documents) or not np.isfinite(logits).all():
            raise HTTPException(503, '本地重排输出无效')
        scores = 1 / (1 + np.exp(-np.clip(logits, -60, 60)))
        order = sorted(range(len(scores)), key=lambda index: (-float(scores[index]), index))[:body.top_n]
        return {'results': [{'index': index, 'relevance_score': float(scores[index]),
                             **({'document': {'text': body.documents[index]}} if body.return_documents else {})}
                            for index in order]}

    return app


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', type=Path, default=defaultConfig)
    args = parser.parse_args()
    config = json.loads(args.config.read_text(encoding='utf-8'))
    import uvicorn
    uvicorn.run(create_app(config), host='127.0.0.1', port=8001, access_log=False)


if __name__ == '__main__':
    main()
