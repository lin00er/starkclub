"""每次回答独立的进度和取消上下文；不保存账号资料或扩展业务权限。"""
from contextvars import ContextVar
from threading import Event


currentRun = ContextVar('assistantRun', default=None)


class AnswerCancelled(Exception):
    """本轮被停止，不能保存消息。"""


class AnswerRun:
    def __init__(self, report=lambda stage: None):
        self.cancelled = Event()
        self.report = report


def checkpoint(stage=None):
    run = currentRun.get()
    if run is not None:
        if run.cancelled.is_set():
            raise AnswerCancelled()
        if stage:
            run.report(stage)


def invoke_model(model, messages):
    """供应商支持流式时在分片间响应取消；正文经核验后才交给浏览器。"""
    checkpoint('正在整理回答')
    from langchain_openai import ChatOpenAI
    if (isinstance(model, ChatOpenAI) or getattr(model,'_assistant_stream',False) is True) and currentRun.get() is not None:
        result = None
        for piece in model.stream(messages):
            checkpoint()
            result = piece if result is None else result + piece
        if result is None:
            raise ValueError('模型未返回内容')
    else:
        result = model.invoke(messages)
    checkpoint()
    return result
