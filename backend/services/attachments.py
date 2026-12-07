import base64
import binascii
from pathlib import Path

from pydantic import BaseModel, Field


class AttachmentInput(BaseModel):
    name: str = Field(min_length=1, max_length=180)
    base64: str = Field(min_length=4, max_length=4 * 1024 * 1024)


def decode_attachment(attachment):
    if attachment is None:
        return None
    name = attachment.name.strip()
    if "/" in name or "\\" in name or any(ord(character) < 32 for character in name):
        raise ValueError("附件文件名无效")
    contentType = {
        ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
        ".txt": "text/plain", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }.get(Path(name).suffix.lower())
    if contentType is None:
        raise ValueError("附件格式不受支持")
    try:
        content = base64.b64decode(attachment.base64, validate=True)
    except binascii.Error:
        raise ValueError("附件内容无效") from None
    if not content:
        raise ValueError("附件不能为空")
    return name, contentType, content


def save_attachment(db, key, recordId, data):
    if data is None:
        return
    db.execute(
        f"""INSERT INTO attachments ({key}, name, content_type, content) VALUES (?, ?, ?, ?)
            ON CONFLICT({key}) DO UPDATE SET name = excluded.name, content_type = excluded.content_type,
            content = excluded.content, update_time = CURRENT_TIMESTAMP""",
        (recordId, *data),
    )


def decode_loan_attachment(attachment):
    """借用凭据额外支持常见音视频及演示文稿，仍限制格式与大小。"""
    extra = {'.gif': 'image/gif', '.webp': 'image/webp', '.md': 'text/plain', '.csv': 'text/csv',
             '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.mp4': 'video/mp4',
             '.webm': 'video/webm', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation'}
    name = attachment.name.strip()
    if '/' in name or '\\' in name or any(ord(character) < 32 for character in name):
        raise ValueError('附件文件名无效')
    suffix = Path(name).suffix.lower()
    if suffix not in extra:
        return decode_attachment(attachment)
    # 复用文件名、Base64 和内容非空校验，最后使用真实扩展名对应的类型。
    checked = decode_attachment(AttachmentInput(name=Path(attachment.name).stem + '.txt', base64=attachment.base64))
    return attachment.name.strip(), extra[suffix], checked[2]


def decode_resume_attachment(attachment):
    """简历专用白名单，不扩大报销或其他附件允许的类型。"""
    if attachment is None:
        return None
    from .resume_extraction import resumeSuffixes
    if Path(attachment.name).suffix.lower() not in resumeSuffixes:
        raise ValueError('简历支持PDF、DOCX、TXT、Markdown、XLSX、PNG/JPG/WebP，旧版DOC请转为DOCX或PDF')
    result = decode_loan_attachment(attachment)
    if len(result[2])>3*1024*1024:
        raise ValueError('简历文件不能超过3 MB')
    return result
