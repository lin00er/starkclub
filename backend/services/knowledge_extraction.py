"""知识库按页/段落/表格保留来源，本地OCR与简历共用受限进程。"""
import re

from .assistant_runtime import checkpoint


parserVersion = '【解析版本：2；'


def extract_sections(path, name):
    from .knowledge import extract_text
    from .resume_extraction import has_pdf_image, ocr_pages
    from pathlib import Path
    suffix = Path(name).suffix.lower()
    if suffix != '.pdf':
        text = extract_text(path, name)
        # 常规文档用明确来源标记；DOCX段落和整张小表格保持为独立单元。
        if suffix == '.docx':
            from zipfile import ZipFile
            from defusedxml.ElementTree import fromstring
            ns = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
            with ZipFile(path) as archive:
                root = fromstring(archive.read('word/document.xml'))
                body = root.find(ns + 'body')
                sections = []
                heading = ''
                for index, node in enumerate(body if body is not None else [], 1):
                    if node.tag == ns + 'tbl':
                        rows = [' | '.join(' '.join(''.join(p.itertext()) for p in cell.iter(ns+'p')) for cell in row.findall(ns+'tc')) for row in node.findall(ns+'tr')]
                        sections.append(((heading+' / ' if heading else '')+'表格'+str(index), '\n'.join(rows), '表格按行提取，请核对合并单元格'))
                    elif node.tag == ns + 'p':
                        paragraph=''.join(node.itertext())
                        style=node.find(ns+'pPr/'+ns+'pStyle')
                        if style is not None and re.search(r'heading|标题',style.get(ns+'val',''),re.I):heading=paragraph[:120]
                        sections.append(((heading+' / ' if heading else '')+'段落'+str(index), paragraph, ''))
                return sections
        if suffix == '.xlsx':
            from openpyxl import load_workbook
            import io
            workbook=load_workbook(io.BytesIO(path.read_bytes()),read_only=True,data_only=True,keep_links=False)
            try:
                sections=[]
                for sheet in workbook:
                    rows=[' | '.join(str(value) if value is not None else '' for value in row) for row in sheet.iter_rows(max_row=min(sheet.max_row or 1,10000),max_col=min(sheet.max_column or 1,50),values_only=True)]
                    header=rows[0][:300] if rows else ''
                    sections.append(('工作表：'+sheet.title+'；首行：'+header,'\n'.join(rows),'表格按行提取，复杂合并单元格须核对原件'))
                return sections
            finally:workbook.close()
        return [('正文', text, '')]
    from pypdf import PdfReader
    reader = PdfReader(path)
    if reader.is_encrypted or len(reader.pages) > 300:
        raise ValueError('加密或超过300页的PDF无法索引')
    sections, scans = [], []
    for index, page in enumerate(reader.pages, 1):
        checkpoint()
        text = page.extract_text() or ''
        needsOcr = len(''.join(text.split())) < 15 or has_pdf_image(page.get('/Resources'))
        if needsOcr and len(scans) < 8:
            scans.append(index)
        sections.append(('PDF第'+str(index)+'页', text, '图片/扫描内容须核对原件' if needsOcr else ''))
    if scans:
        checkpoint('正在本地识别扫描文档')
        try:
            recognized = ocr_pages(path.read_bytes(), '.pdf', scans)
            for item in recognized:
                index = item['page']-1
                source, text, warning = sections[index]
                if item['text'].strip():
                    sections[index] = (source, text+'\n'+item['text'], '含本地OCR，识别文字须核对原件')
                else:
                    sections[index] = (source, text, '本地OCR未识别到文字，请人工核对原件')
        except Exception:
            sections = [(source,text,'扫描页OCR失败或超时，内容可能缺失，请查看原件' if index+1 in scans else warning)
                        for index,(source,text,warning) in enumerate(sections)]
    if any(warning for _,_,warning in sections):
        sections.insert(0, ('解析范围', '本文含扫描或图片内容；每份PDF最多对8页进行本地OCR，未覆盖页面或OCR失败不能据此断言原件没有相关信息。', '解析范围限制'))
    return sections


def split_sections(sections, splitter):
    total = 0
    chunks = []
    for source, text, warning in sections:
        total += len(text)
        if total > 1000000:
            raise ValueError('文档文字超过100万字')
        prefix = parserVersion + '来源：'+source+('；注意：'+warning if warning else '')+'】\n'
        for piece in splitter.split_text(text):
            chunks.append(prefix+piece)
    return chunks


def source_metadata(text):
    match = re.match(r'【解析版本：2；来源：([^】]*?)(?:；注意：([^】]+))?】', text)
    return {'location': match[1], 'warning': match[2] or ''} if match else {'location': '历史文字片段', 'warning': '旧索引无页码，请核对原件'}


def retrieval_document(row, name, **extra):
    """正文及模板共用来源；模板明确标注用途，不能把示例内容当作已发生事实。"""
    from langchain_core.documents import Document
    template = bool(row['is_template'])
    content = row['content']
    if template:
        content = '【文档类型：模板；用于格式、填写要求与示例参考，不代表实际活动或已发生事实】\n' + content
    return Document(page_content=content, metadata={
        'id': row['document_id'], 'name': name + ('（模板）' if template else ''),
        'isTemplate': template, 'chunk': row['chunk_index'] + 1,
        **source_metadata(row['content']), **extra,
    })
