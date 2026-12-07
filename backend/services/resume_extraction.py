"""简历格式分流、限量文字提取及本地OCR；只在业务鉴权后调用。"""
import io
import json
import subprocess
import sys
import tempfile
import zipfile
from functools import lru_cache
from pathlib import Path

from defusedxml.ElementTree import fromstring
from pypdf import PdfReader

resumeSuffixes = {'.pdf','.docx','.txt','.md','.xlsx','.png','.jpg','.jpeg','.webp'}


def has_pdf_image(resources, depth=0):
    """检查图片及嵌套图形，覆盖同页含文字标题和扫描正文的PDF。"""
    if not resources or depth>3:
        return False
    resources=resources.get_object() if hasattr(resources,'get_object') else resources
    objects=resources.get('/XObject',{})
    objects=objects.get_object() if hasattr(objects,'get_object') else objects
    for reference in objects.values():
        item=reference.get_object()
        if item.get('/Subtype')=='/Image':
            return True
        if item.get('/Subtype')=='/Form' and has_pdf_image(item.get('/Resources'),depth+1):
            return True
    return False


def ocr_pages(content, suffix, pages):
    with tempfile.TemporaryDirectory(prefix='stackclub-resume-') as directory:
        path = Path(directory)/('resume'+suffix)
        path.write_bytes(content)
        process = subprocess.run([sys.executable,'-m','backend.services.resume_ocr',str(path),json.dumps(pages)],
                                 cwd=str(Path(__file__).resolve().parents[2]), capture_output=True, timeout=90,
                                 creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == 'win32' else 0)
        if process.returncode:
            raise ValueError('本地OCR不可用，请检查依赖或人工核对原件')
        return json.loads(process.stdout.decode('utf-8'))


@lru_cache(maxsize=8)
def extract_resume(name, content):
    """返回带页码/来源和方法的文字，缓存仅限进程内，不增加任何访问权限。"""
    suffix = Path(name).suffix.lower()
    segments, warnings = [], []
    if suffix not in resumeSuffixes:
        return {'text':'','segments':[],'warning':'此格式暂不支持文字提取，请使用PDF、DOCX、TXT、Markdown、XLSX或图片','status':'unsupported'}
    try:
        if len(content) > 3*1024*1024:
            raise ValueError('简历文件不能超过3 MB')
        if suffix in ('.txt','.md'):
            try:
                text = content.decode('utf-8-sig')
            except UnicodeDecodeError:
                text = content.decode('gb18030')
            segments.append({'source':'正文','text':text,'method':'text'})
        elif suffix in ('.docx','.xlsx'):
            with zipfile.ZipFile(io.BytesIO(content)) as archive:
                if sum(item.file_size for item in archive.infolist()) > 30*1024*1024:
                    raise ValueError('简历解压内容过大')
                if suffix == '.docx':
                    parts = ['word/document.xml'] + sorted(item for item in archive.namelist() if item.startswith(('word/header','word/footer')) and item.endswith('.xml'))
                    for part in parts:
                        root = fromstring(archive.read(part))
                        paragraphs = [''.join(node.itertext()) for node in root.iter('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}p')]
                        segments.append({'source':'正文及表格' if part=='word/document.xml' else part,'text':'\n'.join(paragraphs),'method':'text'})
            if suffix == '.xlsx':
                from openpyxl import load_workbook
                workbook = load_workbook(io.BytesIO(content),read_only=True,data_only=True,keep_links=False)
                try:
                    if len(workbook.sheetnames)>10:
                        warnings.append('仅提取前10个工作表')
                    for sheet in list(workbook)[:10]:
                        if sheet.max_row>1000 or sheet.max_column>30:
                            warnings.append('表格仅提取前1000行、30列')
                        text='\n'.join(' | '.join(str(value) for value in row if value is not None) for row in sheet.iter_rows(max_row=min(sheet.max_row,1000),max_col=min(sheet.max_column,30),values_only=True))
                        segments.append({'source':'工作表：'+sheet.title,'text':text,'method':'text'})
                finally:
                    workbook.close()
        elif suffix == '.pdf':
            reader = PdfReader(io.BytesIO(content))
            if reader.is_encrypted:
                raise ValueError('加密简历无法提取，请上传未加密文件')
            if len(reader.pages)>8:
                warnings.append('仅提取PDF前8页')
            scans=[]
            for index,page in enumerate(reader.pages[:8],1):
                text=page.extract_text() or ''
                if len(''.join(text.split()))<15 or has_pdf_image(page.get('/Resources')):
                    scans.append(index)
                segments.append({'page':index,'source':'第'+str(index)+'页','text':text,'method':'text'})
            if scans:
                try:
                    recognized={item['page']:item for item in ocr_pages(content,suffix,scans)}
                    merged=[]
                    for segment in segments:
                        result=recognized.get(segment['page'])
                        if result and result['text'].strip():
                            if segment['text'].strip():merged.append(segment)
                            merged.append(dict(result,source=segment['source']+' · OCR'))
                        else:
                            merged.append(segment)
                            if result is not None:warnings.append('部分页面未识别到文字，请查看原件')
                    segments=merged
                    warnings.append('扫描页采用本地OCR，识别文字和页码须结合原件核对')
                except (ValueError,OSError,subprocess.TimeoutExpired):
                    warnings.append('扫描页OCR失败或超时，已有文字保留，请人工核对缺失页面')
        else:
            segments = [dict(item,source='图片') for item in ocr_pages(content,suffix,[1])]
            warnings.append('图片采用本地OCR，识别文字须结合原件核对')
        used=0;bounded=[]
        for segment in segments:
            original=segment['text']
            if used>=24000:
                warnings.append('文字超过24000字，仅展示节选');break
            text=original[:24000-used]
            if len(text)<len(original):warnings.append('文字超过24000字，仅展示节选')
            used+=len(text)
            bounded.append(dict(segment,text=text))
        segments=bounded
    except Exception:
        return {'text':'','segments':[],'warning':'简历无法提取文字，可能为加密、损坏、内容过大或OCR不可用，请人工查看原件','status':'failed'}
    text='\n\n'.join('【'+segment['source']+'】\n'+segment['text'] for segment in segments if segment['text'].strip())
    if not text.strip():warnings.append('未提取到文字，不代表候选人缺少相关能力，请人工预览原件')
    return {'text':text,'segments':segments,'warning':'；'.join(dict.fromkeys(warnings)),
            'status':'extracted' if text.strip() else 'empty'}
