"""分类文件夹组织及安全内容预览；文件可见性继续由文档接口统一判定。"""
import html
import io
import zipfile
from pathlib import Path

presetCategories = ('会议记录', '活动策划案', '规章制度', '团建', '活动照片')
templateCategories = ('会议记录', '活动策划案')


def validate_category(category):
    return bool(category and len(category) <= 80 and category != '其他'
                and not any(char in category for char in '/\\')
                and not any(ord(char) < 32 for char in category))


def writable_folder(db, actor, folderId, category):
    """按文档上传权限组织本人/本部门或共享目录，不能借查看范围取得写权限。"""
    row = db.execute('''SELECT f.*, m.department_id,m.role AS owner_role FROM document_folders f
                        JOIN members m ON m.id = f.owner_id WHERE f.id = ? AND f.category = ?''',
                     (folderId, category)).fetchone()
    if not row:
        return False
    if row['deleted_at']:
        return False
    from .permissions import department_scope_allows
    originalRole = actor.get('originalRole', actor['role'])
    if originalRole == 'president':
        return True
    profile = actor.get('permissions')
    if profile is not None and not profile.get('documents.upload'):
        return False
    if profile is None and originalRole != 'department_admin':
        return False
    if not department_scope_allows(actor, row['department_id'], public=row['owner_role'] == 'president'):
        return False
    if profile is not None and profile.get('documents.upload') == 'all':
        return True
    departmentId = db.execute('SELECT department_id FROM members WHERE id = ?', (actor['id'],)).fetchone()[0]
    return (row['owner_id'] == actor['id'] or row['owner_role'] == 'president'
            or departmentId is not None and row['department_id'] == departmentId)


def library_folders(db, actor, documents):
    """空目录仅管理者可见，其他目录必须包含可访问文件；同时补齐祖先目录。"""
    rows = list(db.execute('SELECT id, owner_id, parent_id, category, name FROM document_folders WHERE deleted_at IS NULL ORDER BY name, id'))
    byId = {row['id']: row for row in rows}
    allowed = {row['id'] for row in rows if writable_folder(db, actor, row['id'], row['category'])}
    allowed.update(row['folder_id'] for row in documents if row['folder_id'] in byId)
    for folderId in list(allowed):
        seen = set()
        while folderId in byId and folderId not in seen:
            seen.add(folderId)
            allowed.add(folderId)
            folderId = byId[folderId]['parent_id']
    return [dict(row) | {'can_write': writable_folder(db, actor, row['id'], row['category'])}
            for row in rows if row['id'] in allowed]


def preview_markup(path, name):
    """非原生预览格式只输出转义后的文字与表格，不运行上传文件中的脚本。"""
    if Path(name).suffix.lower() == '.xlsx':
        from openpyxl import load_workbook
        with zipfile.ZipFile(path) as archive:
            if sum(item.file_size for item in archive.infolist()) > 30 * 1024 * 1024:
                raise ValueError('工作簿内容过大')
        workbook = load_workbook(io.BytesIO(path.read_bytes()), read_only=True, data_only=True, keep_links=False)
        try:
            sections = []
            for sheet in list(workbook)[:10]:
                rows = []
                for row in sheet.iter_rows(max_row=min(sheet.max_row or 1000, 1000), max_col=min(sheet.max_column or 30, 30), values_only=True):
                    rows.append('<tr>' + ''.join('<td>' + html.escape(str(value) if value is not None else '') + '</td>' for value in row) + '</tr>')
                sections.append('<h2>' + html.escape(sheet.title) + '</h2><div class="scroll"><table>' + ''.join(rows) + '</table></div>')
            body = '<p>表格预览最多展示前 10 个工作表，每表 1000 行、30 列；完整内容可下载原文件。</p>' + ''.join(sections)
        finally:
            workbook.close()
    else:
        from .knowledge import extract_text
        text = extract_text(path, name)
        if not text.strip():
            text = '未提取到可预览文字，请下载原文件查看。'
        body = '<pre>' + html.escape(text[:200000]) + '</pre>'
        if len(text) > 200000:
            body += '<p>预览已截取前 20 万字，完整内容请下载原文件。</p>'
        if Path(name).suffix.lower() == '.docx':
            body = '<p>Word 文档以文字形式预览，原始排版和插图请下载查看。</p>' + body
    return '''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
        <title>''' + html.escape(name) + '''</title><style>
        body{margin:0;padding:24px;font:15px/1.7 system-ui,sans-serif;color:#172033;background:white}
        h1{font-size:21px}h2{font-size:18px}p{color:#667085}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}
        table{border-collapse:collapse}td{border:1px solid #e6e7ea;padding:6px 12px;white-space:pre-wrap;min-width:80px}
        .scroll{overflow:auto}</style><h1>''' + html.escape(name) + '</h1>' + body + '</html>'
