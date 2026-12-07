"""为通过各业务鉴权的附件生成安全的原页预览，不增加任何访问权限。"""
import html
import io
from urllib.parse import quote

from fastapi.responses import HTMLResponse, Response


class MemoryFile(io.BytesIO):
    def read_bytes(self):
        return self.getvalue()


def preview_response(name, contentType, content):
    headers = {'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'}
    native = {'application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/gif',
              'audio/mpeg', 'audio/wav', 'audio/mp4', 'video/mp4', 'video/webm'}
    if contentType in native:
        return Response(content, media_type=contentType, headers=headers | {
            'Content-Disposition': "inline; filename*=UTF-8''" + quote(name, safe='')})
    if name.lower().endswith('.docx'):
        from .docx_preview import original_docx_preview
        try:return original_docx_preview(name,content)
        except Exception:
            return HTMLResponse('<p>此Word文件无法生成版式预览，请下载原文件查看。</p>',headers=headers)
    try:
        from .document_library import preview_markup
        if name.lower().endswith(('.csv', '.md', '.txt')):
            try:
                text = content.decode('utf-8-sig')
            except UnicodeDecodeError:
                text = content.decode('gb18030')
            markup = '<!doctype html><meta charset="utf-8"><pre style="white-space:pre-wrap;overflow-wrap:anywhere">' + html.escape(text[:200000]) + '</pre>'
        elif name.lower().endswith('.pptx'):
            import zipfile
            from defusedxml.ElementTree import fromstring
            with zipfile.ZipFile(io.BytesIO(content)) as archive:
                if sum(item.file_size for item in archive.infolist()) > 30 * 1024 * 1024:
                    raise ValueError('文档内容过大')
                slides = sorted(item for item in archive.namelist() if item.startswith('ppt/slides/slide') and item.endswith('.xml'))
                texts = [' '.join(fromstring(archive.read(slide)).itertext()) for slide in slides[:100]]
            markup = '<!doctype html><meta charset="utf-8"><pre style="white-space:pre-wrap">' + html.escape('\n\n'.join(texts)[:200000]) + '</pre>'
        else:
            markup = preview_markup(MemoryFile(content), name)
    except Exception:
        markup = '<!doctype html><meta charset="utf-8"><p>此文件暂时无法生成预览，可使用上方的下载按钮查看原文件。</p>'
    return HTMLResponse(markup, headers=headers | {
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'; sandbox"})
