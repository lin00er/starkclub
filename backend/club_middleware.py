"""在路由、权限及后台线程开始前固定社团范围，并隔离浏览器会话 Cookie。"""
import re
from http.cookies import SimpleCookie

from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from .club_context import currentClub
from .services.platform_accounts import find_club, PlatformError


class ClubScopeMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope['type'] != 'http':
            return await self.app(scope, receive, send)
        path = scope['path']
        match = re.fullmatch(r'/api/c/([^/]+)(/.*)?', path)
        if not match:
            return await self.app(scope, receive, send)
        try:
            club = await run_in_threadpool(find_club, match[1])
        except PlatformError as error:
            return await JSONResponse({'code': error.status, 'msg': error.message, 'data': None}, status_code=error.status)(scope, receive, send)
        scoped = dict(scope)
        scoped['path'] = '/api' + (match[2] or '/')
        if scoped['path'].startswith('/api/platform'):
            return await JSONResponse({'code': 404, 'msg': '平台账号操作请使用平台入口', 'data': None}, status_code=404)(scope, receive, send)
        scoped['raw_path'] = scoped['path'].encode()
        cookieNames = ('stackclub_admin', 'stackclub_planning')
        incoming = SimpleCookie()
        for key, value in scope['headers']:
            if key.lower() == b'cookie':
                incoming.load(value.decode('latin-1'))
        cookies = {key: item.value for key, item in incoming.items() if not key.startswith(cookieNames)}
        for name in cookieNames:
            item = incoming.get(name + '_' + club['code'])
            if item:
                cookies[name] = item.value
        clean = SimpleCookie()
        for key, value in cookies.items():
            clean[key] = value
        scoped['headers'] = [(key, value) for key, value in scope['headers'] if key.lower() != b'cookie']
        scoped['headers'].append((b'cookie', '; '.join(item.OutputString() for item in clean.values()).encode('latin-1')))

        async def scoped_send(message):
            if message['type'] == 'http.response.start':
                headers = []
                for key, value in message['headers']:
                    if key.lower() == b'set-cookie':
                        for name in cookieNames:
                            if value.startswith((name + '=').encode()):
                                value = (name + '_' + club['code']).encode() + value[len(name):]
                                break
                    headers.append((key, value))
                message = dict(message, headers=headers)
            await send(message)

        token = currentClub.set(club)
        try:
            await self.app(scoped, receive, scoped_send)
        finally:
            currentClub.reset(token)
