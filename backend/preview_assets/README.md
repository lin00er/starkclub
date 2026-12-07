# 本地Word版式预览依赖

- docx-preview 0.3.7（Apache-2.0）
- JSZip 3.10.2（MIT/GPL双授权，按MIT使用）

文件从 frontend/node_modules 对应包的 dist 目录复制，同目录保留授权文本。后续升级需同时更新前端锁文件及这里的两份库文件。只由固定白名单接口提供，不使用远程CDN。DOCX在CSP隔离页面中渲染，阻断外网请求；不保证与Microsoft Office逐像素一致。
