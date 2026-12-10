"""系统功能指南与只读活动上下文；不接受模型生成的 SQL 或操作指令。"""
from datetime import datetime, timedelta, timezone
import re

from langchain_core.documents import Document
from .assistant_intents import classify_question, normalized_text


chinaZone = timezone(timedelta(hours=8))
# 维护用户可操作的入口与权限说明，不把项目规则、日志或配置密钥送给模型。
guides = [
    ('工作台与部门', '/departments',
     '工作台提供概览、我的待办、部门管理、换届与权限转让。设置仅放在右上角，左侧一级导航不显示，集中账号设置、模型API配置、地图配置和微信提醒配置。我的待办汇总本人活动、任务、物资申请、文档、报销及待审核记录，均按一行一条展示。部门管理顶部统计和创建固定，已有部门卡片在明细内滚动，批量导入在弹窗；社长可创建、批量导入或归档部门，保留成员和历史。部长可将自己的职位交给同部门已开通账号的在职普通成员，需核对姓名并再次确认。权限分配为独立一级页面，只有社长可按具体功能及本部门/全社团范围授权，授权不改变角色身份。权限页默认部门卡片，展开部门勾选同学、按分类展开权限，可将同一权限批量授予最多100位同学；已有自定义授权保留，首次自定义仅含所选功能及必要只读权限，确认前会说明。支持全员默认和部门默认，按个人自定义、部门默认、全员默认、原角色默认依次生效，启用空策略表示不授予功能；停用则继承下一层，社长身份不受影响。目录删除、微信地图密钥、权限分配及社长换届保留最高权限；文件夹创建沿用文档上传权限。'),
    ('成员导入与账号', '/members/add',
     '成员管理→导入成员：下载六列模板（id、姓名、学院、专业、所处部门、部门职责），id 用文本，部门须存在，上传 Excel；错误整批不导入，按行修复。单独添加时展开手动新增。随后到成员管理→开通系统账号选择在职、未开通的普通成员，每批最多100人，新开通账号为member-成员内部ID，初始凭据仅在开通成功时一次性返回，以页面和导出清单为准；已有账号不重置，可导出账号清单并确认保存。导入档案不自动开账号。社长管全部，部长仅本部门；账号页地址 /members/accounts。本人在设置→账号设置修改账号名和密码，需要当前密码，保存后所有设备重新登录；账号名为3～80位字母、数字、下划线、横线或点，新密码8～128位。忘记密码时，已绑定微信可在小程序微信验证后自助重设，未绑定由社长核验身份并在账号设置签发15分钟一次性重置码，再在登录页找回。成员大屏不显示顶部出勤情况卡片，档案考勤仍保留；出勤情况可切换成员汇总与签到明细。成员大屏和成员出勤汇总可按部门展开，列表底部可选每页10、20、50或100条。点击成员姓名或查看按钮，在档案中切换近期活动、任务情况、考勤情况；每类按最近时间显示最多10条，长列表内部滚动。活动仅含本人组织、获派任务或已签到的可见活动并标记关联依据，任务含已完成状态；考勤仅列实际签到，不推断缺勤。三类分别遵守活动、任务和考勤权限，未授权或加载失败有独立提示。删除成员保留历史并撤销会话。'),
    ('招新', '/recruitment',
     '招新管理：先收集简历，可单份下载或ZIP导出。简历审阅（/recruitment/review）仅有审阅要求、AI审阅、人工审阅三个区域，不提供对话审阅或历史未选部门入口。先在审阅要求选择部门并逐项设置必备与优先项，保存沿用部门管理权限，无权限只读。AI审阅选择当前报名部门，勾选最多10人，点击按部门要求分析所选简历，逐份使用当前部门要求和所选材料生成合格、待判、不合格建议。显示每份处理状态、耗时及失败，可仅重试失败简历，停止后续审阅不会撤回当前已发送请求。人工审阅记录复核原因和依据，结论不同会提示；详情审阅历史可分页查看旧要求、证据和每次人工调整，历史结论不用于当前放行。提取范围与疑点提示缺页、OCR或截断；未提供证据不能判不会。历史虚拟评测弹窗已移除；演示部门和虚拟演示报名可在正常AI审阅列表查看实际生成的建议及依据。两区展示最终人工结论、复核人、时间和依据；有效人工结果为准，相同材料下重跑AI不会覆盖人工记录。列表显示结论、匹配与证据覆盖数量及理由；查看分组依据分开呈现判断理由、逐项要求、匹配状态、原文引文和页码/来源，可回溯原文标亮。必备全部匹配且原句可回溯才建议合格；必备明确冲突且有原句才建议不合格；部分匹配或缺证据待判，优先项不一票否决。AI不评分排名、不自动放行。人工审阅独立核对原件与当前要求，填写结论和依据并二次确认；至少一个部门人工合格且材料要求指纹有效才能进入人员录用。材料或要求变化后旧确认失效。简历支持PDF、DOCX、TXT、XLSX和常见图片，扫描与图片本地OCR，空要求不补造，OCR和节选须核对原件。人员录用页使用一人一行表格，点开个人查看报名资料及简历，选择录取或未录取并保存备注；不再要求先标记已面试；录取后入册再独立开账号。招新页面设置可配置主题、部门介绍和公开相册，相册明确发布才公开，游客从公开主页报名。所有功能切换使用导航，不在正文提供跨功能跳转。'),
    ('创建活动与日程', '/activities/calendar',
     '活动管理→创建活动（/activities/create）：填写名称、地点、预估人数、起止时间、举办部门及预期预算，可单条或批量创建；预算为元、最多两位小数，范围0至100万元，不要求应急方案。批准后到签到管理（/activities/check-ins）设置独立签到时间范围、地点坐标和半径，默认500米可调；地图中可搜索、点击选点、定位到我的位置并查看围栏，直接通过高德地图选点设置签到地点，不再提供手动经纬度输入。活动填写和详情只显示到分钟。保存后生成签到码，修改设置会使旧码失效。小程序签到需要定位并校验距离和时间。活动详情优先按时间展示即将举办的已批准活动，已结束的活动放末尾并偏灰，详情不显示上传/审批策划案、查看/进行分工及前往签到管理入口；卡片点击展开，分工在原页展开；社长和本部门部长删除活动须名称和二次确认，保留历史。'),
    ('策划案协作', '/activities/plan-review',
     '活动管理仅保留策划案上传（/activities/plans/upload）和策划案批注（/activities/plan-review）。上传时选择审核人并提交DOCX、文字PDF、TXT或Markdown新版本；批注页先选择活动与版本，再进入版本审阅页：左侧原格式预览，右侧AI辅助审阅、审核及评论，不另设文字预览卡片。上传与批注页没有互跳按钮。可选中原件文字定位批注；PDF等预览无法选中时，在意见区粘贴唯一原文定位，或添加整体意见。成员可查看及回复，操作以服务端权限为准；仅指定审核人可审核，真实社长可兜底，仍校验原权限及部门。版本审阅页按权限删除，必须具备plans.delete及对应部门范围，输入版本号和原因并再次确认，保留审计记录。新稿经审核才发布到文档库和AI；普通文件审批接口不处理策划案版本。AI仅生成建议，不自动批准。'),
    ('出勤', '/members/attendance',
     '成员管理→出勤情况：查看签到汇总及明细，按部门、成员、活动筛选并导出；个人详情也有出勤。活动日程保留签到二维码与明细入口，成员在小程序扫码签到。仅统计实际签到次数，不推算出勤率；部长仅见本部门成员在有权限活动中的签到。'),
    ('任务', '/tasks',
     '任务管理→任务分配（/tasks/assign）：常用分工与分配表单并排，一屏可用，长预设列表内部滚动，配置常用分工在弹窗。填写任务、要求、执行人/部门、截止时间及可选活动。任务完成情况采用紧凑表格，统计、筛选和分页优先保持一屏可见，长列表内部滚动；按部门、人员、活动、状态及截止情况筛选导出，点“详情 / 处理”查看要求、附件并办理交付或验收；执行人接收→进行中→提交审核，创建人验收完成或驳回补交。活动分工展示关联进度。普通成员通过小程序处理自己的任务；截止前24小时及逾期提醒随通知查询生成。'),
    ('物资台账', '/departments/inventory',
     '物资管理→物资大屏查看总量、可用与借出。社长在物资批量导入页下载模板，填写物资名称、数量、地点、入库时间；数量非负整数，同名不能覆盖，整批有错均不入库。已有物资在大屏单条维护；在物资大屏下载测试物资列表；批量导入页 /departments/inventory/import 上传工作簿。大屏同时显示库存图表。'),
    ('借用审批与废弃', '/departments/loans',
     '物资管理→物资借用申请（/inventory/requests）：页面无重复左上角标题及审批跳转按钮，物资行与申请信息并排，多行仅在物资明细区滚动，可添加多行物资及数量，共用部门、用途、归还期限及凭据，一次提交最多100项，任一校验失败整批不保存。申请审批（/inventory/approvals）合并借用、归还、废弃三个页签，默认待审，支持筛选及批量处理。借用批准才占库存；物资归还申请仅可批量选择本人借用的整单并上传凭证，管理员也不能代他人申请；普通成员只看本人归还情况及凭证，授权账号按查看或审批功能及部门范围查看，通过审批后才恢复库存；物资废弃申请填写数量和原因，社长、物资管理员或获授权者批准后仅扣未借出库存，保留记录，不能直接扣库存。归还申请不显示大屏，直接勾选借用记录，右侧填写审核人、说明及凭据；物资归还情况只保留数字和历史明细，不显示复杂图表，状态保留颜色及文字。借用、归还凭据在当前页面预览，Web最多5份、每份3MB、共10MB，小程序一次1份。角色默认社长/物资管理员全社团，部长本部门；自定义功能权限以社长明确授权为准。'),
    ('文档库与模板', '/documents',
     '文档管理分文档库预览、文件上传、上传记录、文件审批、文件删除。上传记录（/documents/uploads）单独按行展示本人上传，上传页不再混排记录。预览页选类别与最多10层文件夹，原页显示DOCX版式、PDF、图片或其他支持格式。上传页（/documents/upload）选择类别、文件夹、可见范围及文件，先待审；默认部长审本部门、社长审全部，驳回需理由。文档库和文件上传页提供“新建文件夹”弹窗，有文档上传权限的社长、部长和获授权成员可以创建，只填写名称，位置沿用当前类别和父目录，全部文档库首页新建时放入社团文档分类；上传页创建后自动选作存放位置，保留已选文件。父目录须同类别且有上传权限，查看范围不能扩大写入权限，部长限本部门及共享目录；删除空目录仍仅社长，需核对名称和再次确认。审批与删除按目录筛选，文件支持批量选择删除，策划案版本须单独确认。软删除后预览下载与AI失效。预设会议记录、活动策划案、规章制度、团建、活动照片，其他自填；会议及策划案支持模板，审核通过后参与AI检索并标注模板来源，仅供结构、填写要求与示例参考，不能把示例当真实业务事实。DOCX字体和复杂排版可能与Office有差异，保留下载原件。'),
    ('AI与模型', '/documents/assistant',
     'AI社团助手支持系统操作、授权活动日程和已批准文档问答。社长在设置→模型API配置（/workbench/models）分别设置OpenAI兼容聊天/Embedding地址、模型名及密钥，以及完整/rerank地址；密钥独立加密，留空保留。保存后测试连接、更新索引。启用混合检索后向量与BM25召回、RRF融合、Rerank重排；未启用明确使用BM25，失败不会静默降级。简历AI审阅与策划案AI审阅共用此聊天模型。助手可读取当前账号授权范围的实时成员人数、任务、库存及借还报销汇总，不要求先上传业务数据文档。文件类别只筛文档，不限制操作指南与活动查询。'),
    ('报销', '/reimbursements/request',
     '报销管理→报销申请填写事由、金额、事务起止日期、可选活动、审核人及凭证，单号按起止日期、部门编号和流水生成。仅所选审核人可处理，社长可兜底，仍校验功能与部门范围；任何人不能自审，社长本人申请需其他获授权者审核。社长在权限分配授予报销审核权限。报销审核与付款、历史共用逐行表格，点查看/审核进入详情提交，驳回说明必填；只显示可见待审单；付款登记（/reimbursements/payment）单独显示可见已批准或已付款单，确认线下付款后登记，不执行转账。两个页面按部门和活动筛选，无审核状态筛选；无操作权限的可见单据仍展示并说明原因。历史报销单按行列出，点开查看金额、日期、凭证和审核意见，不显示大屏；报销申请页没有历史按钮。旧PUT状态为paid的接口已停用。'),

    ('多页面与通知', '/overview',
     '管理端共用一屏工作区，顶部栏和标签保持可见，内容区不重复显示左上角页面名称，概览、成员及物资大屏保留原区域顺序和图表排列，只收紧尺寸，长列表在明细内部滚动，切换标签保留正文滚动位置。二级导航已收窄；再次点击当前一级分组收起或展开，不跳转或丢失草稿，切换分组自动展开。点击菜单打开标签，新页追加末尾，重复访问原位切换；点×关闭，左右箭头按访问历史返回/前进。拖动点状手柄或Alt+左右键排序。所有业务刷新统一在顶部栏最右侧，刷新不清空未提交草稿。切换保留草稿；关闭页面清空未提交草稿，助手对话按本人历史保存，可在对话列表重新打开；简历旧对话仅兼容保留，当前页面不提供对话审阅。未导出初始密码关闭或退出有确认。设置仅放在右上角，左侧一级导航不显示，集中账号设置、模型API、地图和微信提醒配置。右上角通知仅展示未读，有未读红点，支持单条与全部已读，操作只影响本人点击时已加载的消息；每30秒刷新；后台每分钟生成活动前24小时、任务临期及逾期提醒。发布任务、审核结果、策划批注和手动催办可生成微信订阅提醒，需要社长先配置小程序AppID、AppSecret、订阅模板及字段映射，成员绑定微信并主动授权；额度不足时不能保证微信送达，站内提醒仍保留。右下角图标展开原页面右侧助手框，不跳转；完整页面从一级导航进入，侧边框与页面共用本人当前对话和草稿，统一小书本形象；默认宽度为视口1/4、高度为整页视口高度，可拖动左边、上边或左上角调整大小，拖动标题栏移动；位置及尺寸在当前工作区保留，账号切换重置。对话列表和轮次定位从助手侧边展开，新对话/列表/轮次作为输入区工具，不提供刷新对话和完整页面按钮。侧边框不提供模型配置入口，引用默认折叠为紧凑内容。AI社团助手和权限分配直接进入单页，不显示二级导航。聊天旁有对话列表，可新建、搜索、切换或移除；交互问答在本地概括近期话题，不额外等待模型生成标题，权限变化时遮蔽旧主题；轮次定位侧栏可点击任意历史问题跳转至那一轮；Enter发送、Shift+Enter换行，中文输入确认不发送。记忆分为最近问题、用户原述约束、已核验系统流程方案及主动设置的回答偏好；不记住角色权限，实时事实每轮重查。完整助手页占剩余一屏，输入区和操作区保持可见，长对话只在聊天区域滚动，轮次定位不滚动整个页面。两处助手共用“你好，我是社栈AI助手”的开场白，可在业务正文选中文字点击“问社栈AI”，查看或移除引用后输入问题发送，不自动读取输入框或发送到模型。建议话题最初在开场白下方，后续随最近问题与轮次更新到最新回答下方，点击直接提问。'),
    ('公开招新与照片', '/recruitment/settings',
     '社长在招新管理→招新页面设置配置公开招新页。有效部门默认匹配预设介绍，可编辑文案/亮点并选择卡片、杂志、聚焦样式，也可取消公开。整体可选紫色、森林绿、日落橙；团建相册支持轮播、拼贴、胶片，活动展示支持卡片、时间线、大图。新建相册后上传PNG/JPG/GIF/WebP照片（单张3MB、相册最多30张），填写说明并公开发布；活动相册须关联已批准活动，发布会公开活动时间地点。可隐藏或恢复单张照片，内部文档照片不会自动公开。部门卡片有演示照片及预设方向，点击打开原页详情查看介绍、实践方向和收获，素材有演示标注。首屏浮动照片、卡片悬停和滚动渐入可暂停，也遵循减少动态效果设置。公开端点击部门报名按钮后追加选中报名部门，报名必填姓名、联系方式、学院、专业、自我介绍及简历，并可多选意向部门，提交前二次确认，最终入册部门由负责人确认，照片轮播可暂停。'),
]


def system_context(question, intent=None):
    """使用统一识别结果选取可信操作指南，未识别领域保留资料检索。"""
    intent = intent or classify_question(question)
    if intent.overview:
        selected = guides
    else:
        byTitle = {entry[0]: entry for entry in guides}
        selected = [byTitle[title] for title in intent.guideTopics if title in byTitle][:4]
    return [Document(page_content=content, metadata={'type': 'system', 'name': title, 'path': path})
            for title, path, content in selected]


def schedule_context(db, actor, web, question, now=None, intent=None):
    """按与活动列表相同的权限生成实时快照，时间统一为北京时间。"""
    if not (intent or classify_question(question)).schedule:
        return []
    question = normalized_text(question)
    from ..routes.work import visible_activities
    from .permissions import requestCapability,effective_actor
    if actor.get('originalRole',actor['role'])!='president' and actor.get('permissions') is not None and 'activities.read' not in actor['permissions']:
        return [Document(page_content='当前账号未获活动查看权限。',metadata={'type':'activity','name':'活动查询权限','path':'/my-todos'})]
    token=requestCapability.set('activities.read')
    try:actor=effective_actor(db,actor)
    finally:requestCapability.reset(token)

    now = now or datetime.now(chinaZone)
    now = now.astimezone(chinaZone)
    today = now.replace(hour=0, minute=0, second=0, microsecond=0)
    start, end, label = now, None, '当前及后续'
    if '下周' in question or '本周' in question or '这周' in question:
        start = today - timedelta(days=today.weekday()) + timedelta(days=7 if '下周' in question else 0)
        end, label = start + timedelta(days=7), '下周' if '下周' in question else '本周'
    elif '明天' in question or '今天' in question or '后天' in question:
        label = '后天' if '后天' in question else '明天' if '明天' in question else '今天'
        start = today + timedelta(days={'今天': 0, '明天': 1, '后天': 2}[label])
        end = start + timedelta(days=1)
    elif '本月' in question or '这个月' in question:
        start = today.replace(day=1)
        end = (start.replace(day=28) + timedelta(days=4)).replace(day=1)
        label = '本月'
    match = re.search(r'(20\d{2})[-年/](\d{1,2})[-月/](\d{1,2})日?', question)
    if match:
        try:
            start = datetime(*map(int, match.groups()), tzinfo=chinaZone)
            end, label = start + timedelta(days=1), match.group(0)
        except ValueError:
            return [Document(page_content='日期无效，请使用有效的 YYYY-MM-DD 日期。', metadata={'type': 'activity', 'name': '活动日程查询', 'path': '/activities/calendar'})]
    rows = [row for row in visible_activities(db, actor, web)
            if row['end_at'] > start.timestamp() and (end is None or row['start_at'] < end.timestamp())]
    statuses = {'pending': '待审批', 'approved': '已批准', 'rejected': '已退回'}
    window = f'{start:%Y-%m-%d %H:%M}' + (f' 至 {end:%Y-%m-%d %H:%M}（不含结束时刻）' if end else ' 起')
    content = f'只读活动日程快照；查询时间 {now:%Y-%m-%d %H:%M:%S} 北京时间。范围：{label}，{window}。当前身份可见共{len(rows)}场，最多列出前50场。不可将不可见活动推断为不存在。\n'
    if not rows:
        content += '此范围当前没有你有权查看的活动记录。'
    for row in rows[:50]:
        begin = datetime.fromtimestamp(row['start_at'], chinaZone)
        finish = datetime.fromtimestamp(row['end_at'], chinaZone)
        content += f"\n活动#{row['id']}：{row['title']}；地点：{row['location']}；开始：{begin:%Y-%m-%d %H:%M}；结束：{finish:%Y-%m-%d %H:%M}；状态：{statuses.get(row['status'], '未知')}；预估人数：{row['expected_attendees']}。"
    return [Document(page_content=content, metadata={'type': 'activity', 'name': '实时活动日程', 'path': '/activities/calendar'})]


def operational_answer(chunks, question, settings, actor,memory=None):
    """有模型时组织答案，未配置时直接显示可信指南或实时日程。"""
    from .knowledge import model_client, answerStyle

    sources = [chunk.metadata | {'citation': index} for index, chunk in enumerate(chunks, 1)]
    context = '\n\n'.join(f"### {chunk.metadata['name']} [{index}]\n\n{chunk.page_content}" for index, chunk in enumerate(chunks, 1))
    if settings:
        from .assistant_evidence import grounded_answer
        answer, citationCheck = grounded_answer(chunks,question,settings,memory)
    else:
        answer = '一起看看这次能查到的信息吧～ 📖\n\n' + context
    from .assistant_runtime import checkpoint
    checkpoint()
    import re
    numbers=[int(value) for value in re.findall(r'\[(\d+)\]',answer)]
    invalid=any(value<1 or value>len(sources) for value in numbers)
    if invalid:
        from .assistant_evidence import extractive_answer
        answer=extractive_answer(chunks)
    return {'answer': answer, 'citationCheck':citationCheck if settings else {'status':'extractive','semanticVerified':False}, 'sources': sources, 'retrieval': {'mode': 'system', 'returned': len(chunks), 'warning': '来源：系统指南 / 当前账号有权查看的实时业务数据；未执行业务操作'}}
