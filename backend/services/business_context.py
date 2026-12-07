"""按固定查询读取实时业务摘要；身份取自会话，不接受用户自述身份或模型生成的SQL。"""
import re
from datetime import datetime
from langchain_core.documents import Document
from .assistant_context import chinaZone
from .permissions import requestCapability,effective_actor
from .assistant_intents import classify_question


def business_context(request, db, actor, web, question, intent=None):
    queries = (intent or classify_question(question)).businessQueries
    now = datetime.now(chinaZone).strftime('%Y-%m-%d %H:%M')
    chunks = []
    profile=actor.get('permissions')
    def scoped_call(code,callback):
        if actor.get('originalRole',actor['role'])!='president' and profile is not None and code not in profile:
            return None
        token=requestCapability.set(code)
        try:return callback(effective_actor(db,actor))
        finally:requestCapability.reset(token)
    if 'members' in queries:
        memberActor=scoped_call('members.read',lambda scoped:scoped)
        if memberActor is None:
            chunks.append(Document(page_content='当前账号未获成员查看权限，不能查询成员人数或名单。请联系社长分配权限。',metadata={'type':'business','name':'成员查询权限','path':'/my-todos'}))
        else:
            chunks.extend(member_context(db,memberActor,web,question,now))
    routes = []
    if 'tasks' in queries:
        from ..routes.work import list_tasks
        routes.append(('实时任务统计', '/tasks', scoped_call('tasks.read',lambda scoped:list_tasks(request, db)), 'status'))
    if 'inventory' in queries:
        from ..routes.office import list_inventory
        result = scoped_call('inventory.read',lambda scoped:list_inventory(request, db))
        if isinstance(result, dict):
            rows = result['data']
            text = f"当前授权范围物资共{len(rows)}种，总库存{sum(row['quantity'] for row in rows)}件，可用{sum(row['available'] for row in rows)}件。"
            chunks.append(Document(page_content=text, metadata={'type':'business','name':'实时物资统计','path':'/departments/inventory'}))
    if 'loans' in queries:
        from ..routes.office import list_loans
        routes.append(('实时借用统计', '/departments/loans', scoped_call('loans.read',lambda scoped:list_loans(request, db)), 'status'))
    if 'returns' in queries:
        from ..routes.loan_returns import list_returns
        routes.append(('实时归还统计', '/inventory/return-history', scoped_call('loans.read',lambda scoped:list_returns(request, db)), 'status'))
    if 'expenses' in queries:
        from ..routes.office import list_expenses
        routes.append(('实时报销统计', '/reimbursements/history', scoped_call('expenses.read',lambda scoped:list_expenses(request, db)), 'status'))
    labels = {'pending':'待处理','approved':'已批准','rejected':'已退回','returned':'已归还','paid':'已登记付款','doing':'进行中','review':'待验收','done':'已完成'}
    for title, path, result, field in routes:
        if not isinstance(result, dict):
            chunks.append(Document(page_content='当前账号未获此业务的查看权限，请联系社长分配。',metadata={'type':'business','name':title,'path':'/my-todos'}))
            continue
        rows = result['data']
        counts = {labels.get(status,status):sum(row[field] == status for row in rows) for status in dict.fromkeys(row[field] for row in rows)}
        text = f"当前账号可见记录共{len(rows)}条：" + ('；'.join(f'{label}{count}条' for label,count in counts.items()) or '暂无记录') + '。'
        chunks.append(Document(page_content=text, metadata={'type':'business','name':title,'path':path}))
    return chunks


def member_context(db,actor,web,question,now):
    own = db.execute('SELECT department_id FROM members WHERE id=?', (actor['id'],)).fetchone()[0]
    allDepartments = db.execute('SELECT id,name,archived FROM departments ORDER BY LENGTH(name) DESC,id').fetchall()
    def normalize(name):
        return re.sub(r'^(演示[·：:－-]?)|部门$|部$|[\s·]', '', name)
    mentioned = [row for row in allDepartments if row['name'] in question or (len(normalize(row['name'])) >= 2 and normalize(row['name']) in question)]
    ownRequested = any(word in question for word in ('我们部门', '我的部门', '本部门', '本部', '我们部'))
    president = actor['role'] == 'president'
    target = mentioned or ([row for row in allDepartments if row['id'] == own] if own is not None else [])
    if not target and president and not ownRequested:
        target = list(allDepartments)
    if not target:
        text = '当前账号未归属部门，请指定你有权查看的部门；不能根据自述“我是某部门成员”更改权限。'
    else:
        lines = []
        if not mentioned and president and not ownRequested and len(target) > 1:
            target = list(allDepartments)
        for department in target:
            if not president and department['id'] != own:
                lines.append('你无权查看该部门的成员统计；当前账号身份以系统登录记录为准。')
                continue
            total, active = db.execute('SELECT COUNT(*),COALESCE(SUM(active=1),0) FROM members WHERE department_id=?', (department['id'],)).fetchone()
            text = f"{department['name']}当前有 **{active} 名在职成员**，另有 {total-active} 名往届/停用成员。统计包含部长，按当前成员档案计算。"
            if department['archived']:
                text += '该部门已归档。'
            if any(word in question for word in ('名单', '都有谁', '有哪些成员', '有哪些社员', '成员名字', '社员名字')):
                if web and actor['role'] in ('president', 'department_admin'):
                    names = [row[0] for row in db.execute('SELECT display_name FROM members WHERE department_id=? AND active=1 ORDER BY id LIMIT 50', (department['id'],))]
                    text += '\n在职名单（最多50人）：' + ('、'.join(names) if names else '暂无')
                else:
                    text += '\n当前入口仅提供人数统计，成员名单请联系本部门部长。'
            lines.append(text)
        text = '\n\n'.join(lines)
        if mentioned and any(row['id'] != own for row in mentioned) and own is not None and not president and ownRequested:
            department = next((row for row in allDepartments if row['id'] == own), None)
            count = db.execute('SELECT COUNT(*) FROM members WHERE department_id=? AND active=1', (own,)).fetchone()[0]
            if department:
                text += f"\n当前账号所属{department['name']}，有 {count} 名在职成员。"
    return [Document(page_content=text + '\n查询时间：' + now + '（北京时间）。', metadata={'type': 'business', 'name': '实时成员统计', 'path': '/members'})]
