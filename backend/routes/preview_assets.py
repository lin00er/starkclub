"""固定白名单提供本地预览库，不接受文件路径或第三方URL。"""
from pathlib import Path
from fastapi import APIRouter
from fastapi.responses import FileResponse
from .admin import failure

router=APIRouter(prefix='/api')


@router.get('/preview-assets/{name}')
def preview_asset(name:str):
    if name not in ('jszip.min.js','docx-preview.min.js'):return failure(404,'资源不存在')
    path=Path(__file__).resolve().parents[1]/'preview_assets'/name
    return FileResponse(path,media_type='application/javascript',headers={'X-Content-Type-Options':'nosniff','Cache-Control':'public, max-age=3600'})
