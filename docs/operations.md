# StackClub 配置与维护

[返回项目首页](../README.md) · [业务规则](../PRD.md) · [验证证据](testing.md)

本文件面向本地开发和演示环境，记录详细配置、账号维护、备份与评测操作。首次安装见项目首页。

## 注册与多社团

网页端注册个人账号后进入“我的社团”。可创建社团（名称、唯一标识、可选介绍），也可输入社长发放的一次性邀请码加入；创建者为首任社长，受邀加入者为普通成员。一个个人账号可在多个社团拥有独立身份。普通成员默认进入“成员办事”，办理本人任务接收/交付、已批准活动查看与定位签到、共享资料预览下载、物资借用/归还和报销申请，策划案入口显示为“活动协作”。本人记录及公开/本部门已批准资料仍由原后端成员范围校验；默认不开放部门、人员管理、审核及权限配置，社长后续授权按既有规则生效。原试点社团保持原数据库和原账号入口，平台账号不自动接管原档案。

社长在“成员管理→邀请成员加入”选择部门和有效期后生成邀请码。每码限一人，明文仅显示一次，保存后私下交给受邀同学；支持撤销。现任社长身份、部门有效性在兑换时再次核验，换届后的旧邀请不能继续使用。邀请码仅用于注册账号入社，与指定成员的微信绑定邀请码不同。

- 管理端社团地址：`http://127.0.0.1:5173/?club=社团标识`；公开招新地址：`http://127.0.0.1:5174/?club=社团标识`。在“我的社团”卡片可打开公开主页，在工作区头像菜单可返回“我的社团”。切换采用整页导航，保留一次性密码、重置码和邀请码的离开确认。
- 平台目录默认位于当前默认数据库旁的同名`.clubs`目录，例如`.runtime/preview.sqlite3`对应`.runtime/preview.clubs/`。可用`STACKCLUB_CLUBS_DIR`指定绝对目录，须保持服务器维护及备份命令使用一致路径，且不在公开静态文件目录或版本库中。
- 目录中的`platform.sqlite3`保存个人账号、会话、社团目录、成员映射及邀请码散列；每个随机命名的社团子目录保存`club.sqlite3`、`uploads/`及独立`club.model-key`。子目录名由服务器生成，用户社团标识不能作为文件路径。不要单独更名或迁移某一个文件而不更新整套目录。
- 备份必须包含完整平台目录及各社团数据库、上传文件和密钥；SQLite在线备份仍使用backup接口，上传文件和密钥在维护窗口一致备份。恢复到新目录后设置`STACKCLUB_CLUBS_DIR`，启动时更新所有已登记社团的数据结构。原试点库仍按下文独立备份，未进行生产恢复演练。
- 新社团不会继承原社团微信AppID、AppSecret、地图和模型配置，需由各社团社长自行配置。社团接口统一`/api/c/{code}/...`，包括附件和招新素材；原`/api/...`继续访问原试点社团。
- 平台账号关联成员在账号设置修改的是全平台账号或密码，需当前个人会话和当前密码，修改会撤销所有设备及关联社团会话。社团的成员找回码不能重置平台账号，新个人账号自助找回暂未提供，请妥善保存密码。
- 本轮只新增网页平台注册与选社团。微信小程序仍沿用原社团成员账号入口，尚无平台个人登录和多社团选择页面。
- 若公开端和管理端不是默认5174/5173地址，分别设置构建环境变量`VITE_WORKSPACE_URL`（公开端指向管理端）及`VITE_PUBLIC_WEB_URL`（管理端指向公开端）。两端应部署在同一站点下，反向代理都转发`/api`到相同FastAPI；部署后需实际验证Cookie和专属社团链接。

原试点社团首次社长仍可命令行初始化，不影响平台注册：

```powershell
.\.venv\Scripts\python.exe -m backend.bootstrap_admin
```

## 服务与数据库

快捷入口后台启动管理端、公开端及API，检查就绪后复用现有实例；`start.cmd --no-open`不打开浏览器。关闭启动窗口不会停止服务。端口冲突时报告错误，不自动终止进程或换端口。日志和进程记录在`.runtime/`，停止前须核对实际端口与项目命令，不能仅凭历史PID。

分别调试时在三个终端执行：

```powershell
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
npm.cmd run --prefix frontend dev
npm.cmd run --prefix public-web dev
```

直接启动API默认使用backend/stackclub.sqlite3。快捷入口依次选择`--database`参数、STACKCLUB_DB_PATH、已存在的.runtime/preview.sqlite3，最后使用backend/stackclub.sqlite3。例如`start.cmd --database "D:\data\club.sqlite3"`，父目录须存在；复用中的API不会热切换数据库。初始化、维护、演示命令须与API使用同一数据库和上传目录。

| 配置 | 用途 |
| --- | --- |
| STACKCLUB_DB_PATH | SQLite文件路径 |
| STACKCLUB_UPLOAD_DIR | 上传目录，默认backend/uploads |
| STACKCLUB_MODEL_ENCRYPTION_KEY | 可选Fernet密钥；未设时使用数据库同目录的同名.model-key文件 |
| STACKCLUB_CHAT_CONTEXT_TOKENS | 简历上下文窗口，默认32768，限制8192～1048576；按UTF-8字节保守估算，预留3500输出及协议预算 |
| STACKCLUB_WECHAT_APP_ID / STACKCLUB_WECHAT_APP_SECRET | 未保存微信服务配置时的兼容环境配置，秘密只放服务端 |
| VITE_PUBLIC_WEB_URL | 管理端预览使用的公开站点地址，本地默认5174端口 |

API启动通过schema.sql和兼容字段补齐升级SQLite；升级前先备份。新增Python依赖后重新安装requirements.txt并重启对应API。

## 账号与工作区

社长在“工作台→部门管理”创建部门，再到“成员管理→导入成员”导入六列Excel：id、姓名、学院、专业、所处部门、部门职责。id用文本保留前导零，部门必须存在；整批失败按错误行修复。

在“成员大屏”展开部门并点击成员姓名或查看按钮，可查看个人档案和近期活动、任务、考勤三个标签。动态仅包含当前权限范围内的本人关联记录，每类显示最近10条，列表内部滚动；任务含已完成状态，活动标明组织、分工或签到依据，考勤只统计实际签到，不据此推算缺勤。

“开通系统账号”独立于导入，从在职且未开通账号的普通成员中按部门筛选选择，每批最多100人。新账号名为member-成员内部ID，已有账号不重置；初始凭据以页面返回及导出清单为准，服务端只保存密码哈希。离开、关闭、刷新或退出前保存一次性凭据；未导出清单和未确认保存的重置码有独立保护。

Web 登录页仅填写账号和密码，服务端自动识别职位和授权；普通成员进入策划案协作及本人账号设置，有功能授权时显示对应工作区。退出撤销当前会话，可安全重试。

右上角头像展开账号卡片，选择“账号设置”可修改本人账号名、密码，需当前密码；保存后全部设备重新登录。已绑定微信的成员在小程序用新的微信凭证找回；未绑定由社长核验身份，签发15分钟一次性重置码，在Web登录页兑换。完整规则见[身份、权限与登录](../PRD.md#2-身份权限与登录)。

未绑定微信的社长无法登录时，由服务器维护者核验身份、确认目标数据库后交互恢复，不能重新初始化或清空数据库：

~~~powershell
$env:STACKCLUB_DB_PATH = (Resolve-Path .runtime/preview.sqlite3).Path
.\.venv\Scripts\python.exe -m backend.reset_president_password
~~~

## 签到地图与微信提醒配置

“设置→地图配置”填写高德Web端(JS API) Key、securityJsCode及Web服务Key，并配置域名白名单。签到管理选已批准活动，在地图搜索/点击地点或主动定位，设置时间与半径后保存；默认500米，可设30～5000米。已移除手动经纬度输入，未配置时提示先配置地图。修改未保存不能生成新码，保存后旧码失效。刷新保留未提交选点，保存成功后以服务端地点重建表单；切换活动不接受旧请求的签到码或反馈。

高德GCJ-02选点由后端换算WGS84校验距离，已存地点显示时转换。浏览器定位需授权及安全环境；小程序须定位权限、隐私声明，服务端核对时间、距离和精度。真实高德Key及配额尚未联调。

“设置→微信提醒配置”保存真实AppID、AppSecret、订阅模板及字段映射并启用。成员须绑定OpenID并主动订阅；密码登录不等于微信绑定，一次性额度不足不发送。后台可查发送状态，未知网络结果不自动重发。HTTPS、合法域名和真机要求见[小程序说明](../miniprogram/README.md)。真实送达及微信找回仍待验收。

## AI与模型配置

“设置→模型API配置”分聊天模型和可选知识检索，切换保留未提交字段。每组底部统一保存、测试和反馈；测试只使用已保存值，高级参数与向量维护默认折叠。三套密钥独立，留空保留旧值，明确清除才移除。

| 服务 | 地址与协议 |
| --- | --- |
| 聊天 | OpenAI兼容基础地址，通常以/v1结尾；助手、简历和策划案审阅共用 |
| Embedding | OpenAI兼容基础地址，调用/embeddings，返回data中的index、embedding |
| Rerank | 含/rerank完整地址；请求model/query/documents/top_n/return_documents=false，返回results中的index、relevance_score |

可选的本地CPU量化检索实现：Embedding为`bge-m3-local-int8`（1024维），Rerank为`bge-reranker-v2-m3-local-int8`。服务仅监听`127.0.0.1:8001`，Embedding基础地址为`http://127.0.0.1:8001/v1`，Rerank完整地址为`http://127.0.0.1:8001/rerank`；聊天与检索的凭据分别配置并加密保存。本地配置文件`.runtime/local-retrieval.json`保存模型绝对路径和本机专用凭据，勿提交或分享；依赖安装命令为`.\.venv\Scripts\python.exe -m pip install -r backend/requirements-local-retrieval.txt`。

`start.cmd`发现该配置后自动启动或复用本机检索服务，独立启动命令为`.\.venv\Scripts\python.exe -m backend.local_retrieval`。模型不存在或端口被其他程序占用时报告错误，不擅自切换服务。恢复到新电脑须迁移模型、更新配置路径，并同时保留配置/数据库及对应.model-key；服务凭据与库内加密值须一致。暂时停用时在模型配置中关闭知识检索即可恢复BM25。

每段Embedding和每组查询/文档对最多512 token，长材料按该窗口截断；这套ONNX服务不宣称支持原模型完整长窗口。CPU小批量串行推理限制内存，首次索引量大时等待时间会增加；小样本连接时延不代表批量性能。模型权重需自行准备；本地验证使用的模型来源、版本及下载校验见[验证记录](testing.md)。

启用检索后测试连接、重建获授权文档向量，再聊天核对引用；未启用显示本地BM25，已启用故障明确报错。连接测试用内置文字，索引和问答发送获授权片段，简历仅发送所选报名资料。真实模型质量需人工体验，算法和权限见[PRD](../PRD.md#9-混合检索与模型配置)。

## 数据备份与恢复

备份包含SQLite、对应.model-key或环境提供的Fernet密钥、上传目录。缺失密钥会使已保存的模型/地图/微信秘密无法解密；不要将备份放到公开站点。数据库在线备份使用SQLite backup接口，不能只复制可能正在写入的主文件。

以下仅备份数据库，执行前核对源路径。应在无业务写入的维护窗口同时复制对应上传目录及密钥，以保持整套数据一致；禁止覆盖已有备份。

~~~powershell
@'
from contextlib import closing
from datetime import datetime
from pathlib import Path
import sqlite3

source = Path('.runtime/preview.sqlite3').resolve()
if not source.is_file():
    raise SystemExit('请先确认数据库路径')
target = source.with_name('preview-backup-' + datetime.now().strftime('%Y%m%d-%H%M%S') + '.sqlite3')
target.touch(exist_ok=False)
with closing(sqlite3.connect(source.as_uri() + '?mode=ro', uri=True)) as original:
    with closing(sqlite3.connect(target)) as backup:
        original.backup(backup)
print(target)
'@ | .\.venv\Scripts\python.exe -
~~~

恢复前保留现有数据，将整套备份放到新的非公开目录并核对配套；由维护者停止对应服务、设置路径、启动及验收，不覆盖正在使用的库。当前没有生产恢复演练证据。

## 演示数据

先确认脚本与API使用同一数据库及上传目录，再执行：

```powershell
.\.venv\Scripts\python.exe -m backend.seed_demo
.\.venv\Scripts\python.exe -m backend.seed_preview_materials
```

脚本补充演示资料，不重置账号或覆盖既有记录。`outputs/`为演示输入，`backend/preview_assets/`为运行依赖及封面，不能当作缓存清理；素材来源见[授权说明](../outputs/recruitment-samples/SOURCES.md)。

需要复现简历AI与模拟人工复核时，先配置聊天模型，再执行：

```powershell
.\.venv\Scripts\python.exe -m backend.seed_resume_demo --database .runtime/preview.sqlite3 --run-ai --simulate-human
```

脚本先在线备份，只为空白的指定演示部门补要求；已有虚拟报名不重复创建，不覆盖已有人工结果，不录用或入册。人工依据会标明模拟记录。操作说明见[系统内演示](resume-system-demo.md)。

## 助手真实模型评测

使用已配置聊天模型和隔离合成库，不读取真实成员、文档或聊天，不改预览业务库。会产生供应商调用费用，输出须使用新文件名：

```powershell
.\.venv\Scripts\python.exe -m tests.assistant_model_evaluation --config-database .runtime/preview.sqlite3 --progress --output .runtime/assistant-evaluation-new.json
```

此入口记录逐题断言、输入范围、耗时、usage与代码哈希，当前采用BM25。自动通过率不代表独立盲测或人工语义准确率；真实Embedding/Rerank需单独运行下方评测。

## 本地检索分阶段评测

使用48份合成资料和42题，只调用本机Embedding/Rerank，不调用聊天或读取真实业务。需预先配置并启动本地模型，结果写入新文件：

```powershell
.\.venv\Scripts\python.exe -m tests.retrieval_model_evaluation --output .runtime/retrieval-model-new-run.json
```

指标、首次失败、无答案阈值和长文本截断见[检索评测](retrieval-evaluation.md)。历史成绩不能视为修改后代码的复测结果。

## 数据与版本管理

Git不替代运行数据备份。`.runtime/`、虚拟环境、依赖、构建产物、上传文件、数据库、日志及密钥由`.gitignore`排除；迁移机器时须另行迁移数据库、上传目录、加密密钥和可选本地模型配置/权重。

生产部署需另行验证HTTPS、两个Web站点的`/api`代理、备份恢复、微信合法域名与隐私配置。当前没有生产恢复演练或微信正式发布验收记录。
