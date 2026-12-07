import io
import zipfile

from fastapi import APIRouter, Request
from openpyxl import load_workbook

from ..services.member_invitations import write_transaction
from .admin import Database, failure, success
from .membership import MemberInput, admin, department_allowed, insert_member

router = APIRouter(prefix="/api")
maxUpload = 2 * 1024 * 1024


def parse_roster(content, departmentId):
    workbookFile = io.BytesIO(content)
    with zipfile.ZipFile(workbookFile) as package:
        files = package.infolist()
        if len(files) > 200 or sum(item.file_size for item in files) > 20 * 1024 * 1024:
            raise ValueError("Excel 文件内容过大")
    workbook = load_workbook(workbookFile, read_only=True, data_only=True, keep_links=False)
    try:
        rows = workbook.active.iter_rows(max_col=4, values_only=True)
        if next(rows, None) != ("姓名", "学号", "联系方式", "技能标签"):
            raise ValueError("表头依次填写姓名、学号、联系方式、技能标签")
        records = []
        for index, row in enumerate(rows, start=2):
            if index > 1001:
                raise ValueError("每次最多导入 1000 行")
            values = [str(item).strip() if item is not None else "" for item in row]
            if not any(values):
                continue
            try:
                records.append(MemberInput(
                    displayName=values[0], departmentId=departmentId,
                    studentNumber=values[1], contact=values[2], skills=values[3],
                ))
            except ValueError:
                raise ValueError(f"第 {index} 行信息无效") from None
        if not records:
            raise ValueError("表格中没有可导入的成员")
        return records
    finally:
        workbook.close()


@router.post("/member-imports")
async def import_members(request: Request, db: Database, departmentId: int):
    actor, error = admin(request, db)
    if error is not None:
        return error
    if not department_allowed(db, actor, departmentId, activeOnly=True):
        return failure(403, "无权导入该部门")
    content = bytearray()
    async for chunk in request.stream():
        if len(content) + len(chunk) > maxUpload:
            return failure(413, "Excel 文件超过 2 MB")
        content.extend(chunk)
    try:
        records = parse_roster(content, departmentId)
    except ValueError as error:
        return failure(422, str(error))
    except (zipfile.BadZipFile, KeyError, OSError):
        return failure(422, "请上传有效的 .xlsx 文件")
    with write_transaction(db):
        if not department_allowed(db, actor, departmentId, activeOnly=True):
            return failure(403, "无权导入该部门")
        existing = {row[0] for row in db.execute(
            "SELECT student_number FROM member_profiles WHERE student_number != ''"
        )}
        for member in records:
            if member.studentNumber and member.studentNumber in existing:
                return failure(409, "工作簿中包含重复或已经录入的学号")
            if member.studentNumber:
                existing.add(member.studentNumber)
        for member in records:
            insert_member(db, member)
    return success({"count": len(records)})
