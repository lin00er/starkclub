"""启动本地后端与两个 Web 端，复用已就绪服务，保留现有数据。"""
import argparse
import concurrent.futures
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import time
import webbrowser
from urllib.request import urlopen


def isReady(service):
    try:
        with urlopen(service['url'], timeout=2) as response:
            content = response.read().decode('utf-8')
            if service['name'] in ('api', 'local-retrieval'):
                body = json.loads(content)
                return body.get('code') == 0 and body.get('data', {}).get('status') == 'ok'
            return '<title>StackClub 社栈</title>' in content
    except (OSError, ValueError, UnicodeError):
        return False


def portBusy(port):
    try:
        with socket.create_connection(('127.0.0.1', port), timeout=0.5):
            return True
    except OSError:
        return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--no-open', action='store_true', help='不自动打开浏览器')
    parser.add_argument('--database', help='指定数据库，父目录须已存在')
    options = parser.parse_args()
    projectRoot = Path(__file__).resolve().parent
    runtimePath = projectRoot / '.runtime'
    pythonPath = projectRoot / '.venv/Scripts/python.exe'
    nodePath = shutil.which('node.exe') or shutil.which('node')
    if not pythonPath.is_file() or not nodePath:
        raise RuntimeError('请先按 README 安装 Python 虚拟环境和 Node.js。')
    for directory in ('frontend', 'public-web'):
        if not (projectRoot / directory / 'node_modules/vite/bin/vite.js').is_file():
            raise RuntimeError(f'请先执行 npm.cmd ci --prefix {directory}')
    environment = os.environ.copy()
    previewPath = runtimePath / 'preview.sqlite3'
    defaultPath = previewPath if previewPath.exists() else projectRoot / 'backend/stackclub.sqlite3'
    databasePath = Path(options.database or environment.get('STACKCLUB_DB_PATH') or defaultPath)
    if not databasePath.is_absolute():
        databasePath = projectRoot / databasePath
    databasePath = databasePath.resolve()
    if not databasePath.parent.is_dir():
        raise RuntimeError(f'数据库父目录不存在：{databasePath.parent}')
    environment['STACKCLUB_DB_PATH'] = str(databasePath)
    environment.setdefault('STACKCLUB_UPLOAD_DIR', str(projectRoot / 'backend/uploads'))
    services = [
        {'name': 'api', 'port': 8000, 'url': 'http://127.0.0.1:8000/api/health', 'directory': projectRoot,
         'command': [str(pythonPath), '-m', 'uvicorn', 'backend.main:app', '--host', '127.0.0.1', '--port', '8000']},
        {'name': 'admin', 'port': 5173, 'url': 'http://127.0.0.1:5173/', 'directory': projectRoot / 'frontend',
         'command': [nodePath, 'node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5173', '--strictPort']},
        {'name': 'public', 'port': 5174, 'url': 'http://127.0.0.1:5174/', 'directory': projectRoot / 'public-web',
         'command': [nodePath, 'node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5174', '--strictPort']},
    ]
    if (runtimePath / 'local-retrieval.json').is_file():
        services.append({'name': 'local-retrieval', 'port': 8001, 'url': 'http://127.0.0.1:8001/health',
                         'directory': projectRoot, 'command': [str(pythonPath), '-m', 'backend.local_retrieval']})
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        readiness = list(pool.map(isReady, services))
    # 全部检查后再启动，不停止其他程序，也不自动改用其他端口。
    for service, ready in zip(services, readiness):
        service['ready'] = ready
        if not ready and portBusy(service['port']):
            raise RuntimeError(f"端口 {service['port']} 已占用，但未返回预期的 StackClub 服务。")
    runtimePath.mkdir(exist_ok=True)
    logTag = time.strftime('%Y%m%d-%H%M%S') + '-' + str(os.getpid())
    for service in services:
        if service['ready']:
            print(f"{service['name']} 已在运行，直接复用。")
            continue
        logPrefix = runtimePath / f"{service['name']}-{logTag}"
        if os.name == 'nt':
            # Windows 虚拟环境的 Python 启动器不适合由短生命周期 Python 父进程直接分离。
            # 使用系统 Start-Process 保持后台服务存活，参数通过环境 JSON 传递，避免路径拼接执行。
            launchEnvironment = environment.copy()
            pidPath = Path(str(logPrefix) + '.pid')
            launchEnvironment['STACKCLUB_LAUNCH_SPEC'] = json.dumps({
                'executable': service['command'][0], 'arguments': service['command'][1:],
                'directory': str(service['directory']), 'output': str(logPrefix) + '.out.log',
                'errors': str(logPrefix) + '.err.log',
                'pidFile': str(pidPath),
            })
            command = (
                "$spec = $env:STACKCLUB_LAUNCH_SPEC | ConvertFrom-Json; "
                "Remove-Item Env:STACKCLUB_LAUNCH_SPEC; "
                "$ErrorActionPreference = 'Stop'; "
                "$process = Start-Process -FilePath $spec.executable -ArgumentList $spec.arguments "
                "-WorkingDirectory $spec.directory -WindowStyle Hidden "
                "-RedirectStandardOutput $spec.output -RedirectStandardError $spec.errors -PassThru; "
                "$process.Id | Set-Content -LiteralPath $spec.pidFile -Encoding Ascii"
            )
            # 服务会继承部分系统句柄，不能用捕获管道等待 EOF，否则启动入口无法结束。
            subprocess.run(['powershell.exe', '-NoProfile', '-Command', command], env=launchEnvironment,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
            processId = int(pidPath.read_text(encoding='ascii').strip())
        else:
            with Path(str(logPrefix) + '.out.log').open('ab') as output, Path(str(logPrefix) + '.err.log').open('ab') as errors:
                process = subprocess.Popen(service['command'], cwd=service['directory'], env=environment,
                                           stdin=subprocess.DEVNULL, stdout=output, stderr=errors, start_new_session=True)
            service['process'] = process
            processId = process.pid
        with (runtimePath / 'preview-processes.txt').open('a', encoding='utf-8') as records:
            records.write(str(processId) + '\n')
        print(f"{service['name']} 正在启动，PID {processId}，日志：{logPrefix}.*.log")
    deadline = time.monotonic() + 30
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        while True:
            pending = [service for service in services if not service['ready']]
            for service, ready in zip(pending, pool.map(isReady, pending)):
                service['ready'] = ready
                if not ready and service.get('process') and service['process'].poll() is not None:
                    raise RuntimeError(f"{service['name']} 启动退出，请查看 .runtime/{service['name']}-{logTag}.err.log")
            if all(service['ready'] for service in services):
                break
            if time.monotonic() >= deadline:
                raise RuntimeError('服务未能及时就绪，请查看 .runtime 中本次日志；已启动的服务保持运行。')
            time.sleep(0.3)
    print(f'新启动 API 使用的数据库：{databasePath}；复用 API 时保持原配置。')
    print('管理端：http://127.0.0.1:5173/')
    print('公开端：http://127.0.0.1:5174/')
    print('接口文档：http://127.0.0.1:8000/docs')
    if not options.no_open:
        webbrowser.open('http://127.0.0.1:5173/')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, RuntimeError, subprocess.CalledProcessError) as error:
        print(f'启动失败：{error}', file=sys.stderr)
        sys.exit(1)
