"""请求级社团上下文；独立数据库、文件和凭据，不修改进程环境变量。"""
import os
from contextvars import ContextVar
from pathlib import Path

currentClub = ContextVar('stackclub_current_club', default=None)


def database_path():
    club = currentClub.get()
    return club['directory'] / 'club.sqlite3' if club else Path(os.getenv(
        'STACKCLUB_DB_PATH', str(Path(__file__).with_name('stackclub.sqlite3'))))


def upload_directory():
    club = currentClub.get()
    return club['directory'] / 'uploads' if club else Path(os.getenv(
        'STACKCLUB_UPLOAD_DIR', str(Path(__file__).with_name('uploads'))))


def legacy_wechat_setting(name):
    # 新社团必须自行配置微信服务，不能继承原社团的应用身份和密钥。
    return '' if currentClub.get() else os.getenv(name, '')


def api_path(path):
    club = currentClub.get()
    return '/api/c/' + club['code'] + path.removeprefix('/api') if club else path
