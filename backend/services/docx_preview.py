"""本地DOCX版式预览：保留段落、表格、分页和图片，在隔离页面中渲染，不访问外网。"""
import base64,html,io,secrets,zipfile
from fastapi.responses import HTMLResponse


def original_docx_preview(name,content):
    with zipfile.ZipFile(io.BytesIO(content)) as archive:
        if len(archive.infolist())>2000 or sum(item.file_size for item in archive.infolist())>30*1024*1024:
            raise ValueError('文档解压内容过大')
        if 'word/document.xml' not in archive.namelist():
            raise ValueError('不是有效DOCX文档')
    nonce=secrets.token_hex(20)
    payload=base64.b64encode(content).decode()
    title=html.escape(name)
    markup='''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>'''+title+'''</title>
    <style>body{margin:0;background:#e9ecf2;font:14px/1.6 system-ui;color:#27314a}header{position:sticky;top:0;z-index:10;background:white;padding:12px 20px;box-shadow:0 2px 10px #0001}.document-stage{overflow:auto;max-width:100%}.docx-wrapper{padding:24px!important}#error{padding:24px;color:#b42318}header small{color:#68738a}</style>
    <header><strong>'''+title+'''</strong><br><small>Word 版式预览 · 保留页面、表格及图片；字体、复杂域和特殊排版可能与Office有差异。</small></header>
    <div id="loading">正在加载文档版式…</div><div id="error" hidden></div><main id="document" class="document-stage"></main>
    <script src="/api/preview-assets/jszip.min.js"></script><script src="/api/preview-assets/docx-preview.min.js"></script>
    <script nonce="'''+nonce+'''">
    (async function(){try{
      const bytes=Uint8Array.from(atob("'''+payload+'''"),c=>c.charCodeAt(0));
      await docx.renderAsync(bytes,document.getElementById('document'),null,{inWrapper:true,breakPages:true,
        ignoreWidth:false,ignoreHeight:false,ignoreFonts:false,useBase64URL:true,renderHeaders:true,renderFooters:true,renderFootnotes:true,renderEndnotes:true});
      for(const link of document.querySelectorAll('a')){link.removeAttribute('href');link.removeAttribute('target')}
      document.getElementById('loading').hidden=true;
    }catch{document.getElementById('loading').hidden=true;const error=document.getElementById('error');error.hidden=false;error.textContent='此Word文档无法生成版式预览，请下载原文件查看。'}})();
    </script></html>'''
    return HTMLResponse(markup,headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
        'Content-Security-Policy':"default-src 'none'; script-src 'self' 'nonce-"+nonce+"'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; frame-ancestors 'self'; sandbox allow-scripts"})
