import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { test, afterEach } from 'node:test'
import { createSSRApp, h, nextTick, reactive } from 'vue'
import { renderToString } from '@vue/server-renderer'
import { createPinia, setActivePinia } from 'pinia'
import { api, onSessionExpired, request } from '../src/api/index.js'
import { useSession } from '../src/store/session.js'
import { confirmCredentialLoss, createCredentialBatch, protectCredentialBatch } from '../src/store/credentials.js'
import { useListControls } from '../src/components/list-controls.js'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import Work from '../src/views/work.js'
import Inventory from '../src/views/inventory.js'
import Organization from '../src/views/organization.js'
import Knowledge from '../src/views/knowledge.js'
import AssistantChat from '../src/components/assistant-chat.js'
import{useAssistantChat}from'../src/store/assistant-chat.js'
import { createAdminRouter } from '../src/router/index.js'
import { canOpen, pages, sections } from '../src/router/pages.js'
import { categoryName, folderTrail } from '../src/components/document-library.js'
import { annotationSegments, textAnchor } from '../src/components/plan-annotations.js'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch; onSessionExpired(undefined) })
const reply = (data, status = 200) => new Response(JSON.stringify({ code: status === 200 ? 0 : status, msg: '测试响应', data }), { status })

test('会话过期清理身份，上传统一处理，登录密码错误不触发过期处理', async () => {
  setActivePinia(createPinia())
  const session = useSession()
  session.account = { id: 1 }
  let count = 0
  onSessionExpired(() => { count++; session.expire() })
  globalThis.fetch = async () => reply(null, 401)
  await assert.rejects(api('/tasks'), { status: 401 })
  assert.equal(session.account, null)
  assert.equal(session.ready, true)
  await assert.rejects(request('/roster-imports', { method: 'POST', body: new Uint8Array() }), { status: 401 })
  await assert.rejects(api('/admin-sessions', 'POST', { username: 'x', password: 'wrong' }), { status: 401 })
  await assert.rejects(api('/workspace-sessions', 'POST', { username: 'x', password: 'wrong' }), { status: 401 })
  assert.equal(count, 2)
})

test('网络故障可重试恢复会话，并发恢复仅请求一次', async () => {
  setActivePinia(createPinia())
  const session = useSession()
  globalThis.fetch = async () => { throw new TypeError('offline') }
  await session.restore()
  assert.equal(session.ready, false)
  assert.ok(session.error)
  let count = 0
  globalThis.fetch = async () => { count++; return reply({ id: 1, role: 'president' }) }
  await Promise.all([session.restore(), session.restore()])
  assert.equal(count, 1)
  assert.equal(session.account.id, 1)
  assert.equal(session.ready, true)
  assert.equal(session.error, '')
  await session.restore()
  assert.equal(count, 1)
})

test('导入错误保留行号，非 JSON 响应显示明确错误', async () => {
  globalThis.fetch = async () => reply({ errors: [{ row: 4, message: '姓名不能为空' }] }, 422)
  await assert.rejects(request('/roster-imports'), error => error.details.errors[0].row === 4)
  globalThis.fetch = async () => new Response('upstream failed', { status: 502 })
  await assert.rejects(api('/members'), { message: '服务返回异常，请稍后重试', status: 502 })
})

test('未导出初始密码禁止覆盖，离开与退出使用同一保护', () => {
  const batch = createCredentialBatch()
  const release = protectCredentialBatch(batch)
  batch.replace([{ memberId: 1, username: 'member-1', password: 'temporary' }])
  assert.equal(batch.pending(), true)
  assert.throws(() => batch.replace([]), /请先导出/)
  const originalWindow = globalThis.window
  globalThis.window = { confirm: () => false }
  try {
    assert.equal(confirmCredentialLoss(), false)
    assert.equal(batch.accounts.value[0].memberId, 1)
    batch.exported.value = true
    assert.equal(confirmCredentialLoss(), true)
    batch.replace([{ memberId: 2 }])
    assert.equal(batch.pending(), true)
  } finally { release(); globalThis.window = originalWindow }
})

test('正在生成账号时阻止离开，避免响应返回前丢失一次性密码', () => {
  const release = protectCredentialBatch({ pending: () => false, busy: () => true })
  try { assert.equal(confirmCredentialLoss(), false) }
  finally { release() }
})

test('过期后跳转登录并保留原路径，重新登录可返回原任务', async () => {
  const pinia = createPinia()
  setActivePinia(pinia)
  const session = useSession()
  session.account = { id: 1, role: 'president' }
  session.ready = true
  const originalDocument = globalThis.document
  globalThis.document = { title: '' }
  try {
    const router = createAdminRouter(pinia, createMemoryHistory())
    await router.push('/tasks?id=8')
    globalThis.fetch = async () => reply(null, 401)
    await assert.rejects(api('/tasks'), { status: 401 })
    for (let attempt = 0; attempt < 50 && router.currentRoute.value.name !== 'login'; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.equal(router.currentRoute.value.name, 'login')
    assert.equal(router.currentRoute.value.query.next, '/tasks?id=8')
    globalThis.fetch = async () => reply({ id: 1, role: 'president' })
    assert.equal(await session.login('owner', 'password'), true)
    await router.replace(router.currentRoute.value.query.next)
    assert.equal(router.currentRoute.value.fullPath, '/tasks?id=8')
  } finally { globalThis.document = originalDocument }
})

test('分页和筛选一致，缩小数据范围后不会落在空页', async () => {
  const rows = reactive(Array.from({ length: 45 }, (_, index) => ({ id: index + 1, name: '成员' + index, status: index < 22 ? 'active' : 'inactive' })))
  const controls = useListControls(() => rows, item => item.name, [{ key: 'status', label: '状态', value: item => item.status, options: () => [['active', '在职']] }])
  assert.equal(controls.rows.value.length, 20)
  let tree = controls.pagination()
  tree.children.at(-1).props.onClick()
  assert.equal(controls.rows.value[0].id, 21)
  tree = controls.controls()
  tree.children[1].children[1].props.onChange({ target: { value: 'active' } })
  assert.equal(controls.filtered.value.length, 22)
  assert.equal(controls.rows.value[0].id, 1)
  controls.pagination().children.at(-1).props.onClick()
  assert.equal(controls.rows.value.length, 2)
  rows.splice(2)
  await nextTick()
  assert.equal(controls.rows.value.length, 2)
  assert.equal(controls.rows.value[0].id, 1)
  controls.controls().children[0].children[1].props.onInput({ target: { value: '无结果' } })
  assert.equal(controls.rows.value.length, 0)
})

function miniProgram(failPath) {
  let definition
  const requests = []
  const scrolls = []
  const context = vm.createContext({
    require: () => ({ apiBaseUrl: 'http://localhost' }),
    Page: page => { definition = page },
    wx: {
      pageScrollTo(options) { scrolls.push(options) },
      request(options) {
        const path = options.url.replace('http://localhost/api', '')
        requests.push(path)
        if (path === '/member-password-sessions') {
          options.success({ statusCode: 200, data: { code: 0, data: { token: 'session', memberId: 2 } } })
        } else if (path === failPath) {
          options.success({ statusCode: 503, data: { code: 503, msg: '模块暂不可用' } })
        } else {
          const data = path === '/tasks' ? [{ id: 8, title: '任务', status: 'doing', deadline: 2000000000 }]
            : path === '/inventory' ? [{ id: 1, name: '相机', location: '仓库', available: 10 }, { id: 2, name: '支架', location: '仓库', available: 10 }] : []
          options.success({ statusCode: 200, data: { code: 0, data } })
        }
      },
    },
  })
  vm.runInContext(readFileSync(new URL('../../miniprogram/pages/home/index.js', import.meta.url), 'utf8'), context)
  const page = { ...definition, data: structuredClone(definition.data), setData(values, callback) {
    for (const [key, value] of Object.entries(values)) {
      if (key.includes('.')) { const [root, field] = key.split('.'); this.data[root][field] = value }
      else this.data[key] = value
    }
    callback?.()
  } }
  page.run = function (action) {
    this.lastAction = definition.run.call(this, action)
    return this.lastAction
  }
  return { page, requests, context, scrolls }
}

test('小程序某模块失败仍显示任务，并且只重试失败模块', async () => {
  const { page, requests } = miniProgram('/inventory')
  await page.passwordLogin({ detail: { value: { username: 'member', password: 'password' } } })
  await page.lastAction
  assert.equal(page.data.memberId, 2)
  assert.equal(page.data.tasks[0].id, 8)
  assert.equal(page.data.moduleErrors.length, 1)
  assert.equal(page.data.moduleErrors[0].key, 'inventory')
  const count = requests.length
  await page.retryModule({ currentTarget: { dataset: { key: 'inventory' } } })
  await page.lastAction
  assert.deepEqual(requests.slice(count), ['/inventory'])
  assert.equal(page.data.tasks[0].id, 8)
})

test('小程序并发请求出现 401 后清空旧账号数据', async () => {
  const { page, context } = miniProgram()
  await page.passwordLogin({ detail: { value: {} } })
  await page.lastAction
  assert.equal(page.data.tasks.length, 1)
  context.wx.request = options => options.success(options.url.endsWith('/tasks')
    ? { statusCode: 401, data: { code: 401, msg: '已失效' } }
    : { statusCode: 200, data: { code: 0, data: [] } })
  await page.run(() => page.refresh())
  assert.equal(page.data.memberId, null)
  assert.equal(page.data.tasks.length, 0)
  assert.equal(page.data.documents.length, 0)
  assert.match(page.data.error, /登录已失效/)
})

test('小程序申请必须选择审核人，报销提交携带数字审核人ID',async()=>{
  const {page,requests,context}=miniProgram()
  await page.passwordLogin({detail:{value:{}}});await page.lastAction
  const before=requests.length
  page.borrowBatch({detail:{value:{resources:['1'],returnDate:'2099-12-31'}}});await page.lastAction
  assert.match(page.data.error,/请选择借用审核人/);assert.equal(requests.length,before)
  const values={amount:'12.50',purpose:'活动材料',expenseStartDate:'2026-12-01',expenseEndDate:'2026-12-01'}
  page.reimburse({detail:{value:values}});await page.lastAction
  assert.match(page.data.error,/请选择报销审核人/);assert.equal(requests.length,before)
  let sent
  const original=context.wx.request
  context.wx.request=options=>{if(options.url.endsWith('/reimbursements')&&options.method==='POST')sent=options.data;original(options)}
  page.reimburse({detail:{value:{...values,reviewerId:'9'}}});await page.lastAction
  assert.equal(sent.reviewerId,9);assert.equal(sent.amountCents,1250)
})

test('小程序借用凭据按物资隔离并随申请提交，成功后清理已提交附件', async () => {
  const { page, context } = miniProgram()
  const proof = { name: '借用说明.pdf', base64: 'dGVzdA==' }
  page.attachments = { loan8: proof, loan9: { name: '另一份.txt', base64: 'dGVzdA==' } }
  let submitted
  context.wx.request = options => {
    if (options.url.endsWith('/loans') && options.method === 'POST') submitted = options.data
    options.success({ statusCode: 200, data: { code: 0, data: [] } })
  }
  page.refresh = async () => {}
  page.borrow({ detail: { value: { resourceId: '8', quantity: '1', purpose: '例会', returnDate: '2099-01-01', reviewerId: '1' } } })
  await page.lastAction
  assert.equal(submitted.attachments[0].name, proof.name)
  assert.equal(page.attachments.loan8, undefined)
  assert.equal(page.attachments.loan9.name, '另一份.txt')
})

test('文档与 AI 导航独立，设置集中配置入口，部门维护归入工作台', () => {
  assert.deepEqual(sections.find(section => section.label === '文档管理').pages.map(page => page.name), ['documents', 'document-upload', 'document-uploads', 'document-approvals', 'document-delete'])
  assert.deepEqual(sections.find(section => section.label === 'AI 社团助手').pages.map(page => page.name), ['knowledge-assistant'])
  assert.deepEqual(sections.find(section => section.label === '工作台').pages.map(page => page.name), ['overview', 'my-todos', 'member-home', 'departments', 'member-handover'])
  assert.deepEqual(sections.find(section => section.label === '设置').pages.map(page=>page.name), ['account-settings','model-settings','map-settings','wechat-settings'])
  assert.equal(sections.find(section => section.label === '设置').primary, false)
  assert.equal(sections.some(section => section.label === '社团管理'), false)
  assert.equal(canOpen(pages.find(page => page.name === 'member-handover'), { role:'department_admin' }), true)
  assert.deepEqual(sections.find(section => section.label === '物资管理').pages.map(page => page.name), ['inventory', 'inventory-import', 'loans', 'loan-request', 'inventory-approvals', 'loan-returns', 'loan-return-history', 'inventory-disposal'])
  assert.equal(pages.find(page => page.name === 'member-attendance').group, '成员管理')
  const manager = { role: 'department_admin' }
  for (const name of ['documents', 'knowledge-assistant', 'inventory', 'loans']) {
    assert.equal(canOpen(pages.find(page => page.name === name), manager), true)
  }
  for (const name of ['model-settings', 'inventory-import']) {
    assert.equal(canOpen(pages.find(page => page.name === name), manager), false)
    assert.equal(canOpen(pages.find(page => page.name === name), { role: 'president' }), true)
  }
  assert.equal(canOpen(pages.find(page => page.name === 'inventory'), { role: 'member', specialty: 'assets' }), true)
})

test('部门、人员与活动条件可组合筛选，清空后恢复所有任务', () => {
  const tasks = [
    { id: 1, department: 1, member: 10, activity: 100 },
    { id: 2, department: 1, member: 11, activity: 100 },
    { id: 3, department: 1, member: 10, activity: 200 },
    { id: 4, department: 2, member: 12, activity: 100 },
  ]
  const filters = ['department', 'member', 'activity'].map(key => ({ key, label: key,
    value: item => item[key], options: () => [] }))
  const controls = useListControls(() => tasks, item => String(item.id), filters)
  for (const [index, value] of [[1, '1'], [2, '10'], [3, '100']]) {
    controls.controls().children[index].children[1].props.onChange({ target: { value } })
  }
  assert.deepEqual(controls.filtered.value.map(item => item.id), [1])
  controls.reset()
  assert.equal(controls.filtered.value.length, 4)
})

test('其他类别必须填写具体名称，拒绝无效路径和空白类别', () => {
  assert.equal(categoryName('其他', '  培训资料  '), '培训资料')
  assert.equal(categoryName('会议记录', ''), '会议记录')
  for (const value of ['', '其他', '会议/私密', '部门\\文件', 'a'.repeat(81)]) {
    assert.throws(() => categoryName('其他', value), /类别/)
  }
})

test('多层目录返回正确面包屑，损坏路径或循环目录不会造成死循环', () => {
  const folders = [{ id: 1, name: '2026', parent_id: null }, { id: 2, name: '例会', parent_id: 1 }]
  assert.deepEqual(folderTrail(folders, 2).map(item => item.name), ['2026', '例会'])
  assert.deepEqual(folderTrail(folders, 99), [])
  assert.equal(folderTrail([{ id: 1, parent_id: 2 }, { id: 2, parent_id: 1 }], 1).length, 2)
})

test('物资废弃申请开放给部长，审核权限集中到权限分配', () => {
  const disposal = pages.find(page => page.name === 'inventory-disposal')
  assert.equal(canOpen(disposal, {role:'department_admin'}), true)
  assert.equal(canOpen(disposal, {role:'member',specialty:'assets'}), true)
  assert.equal(pages.some(page=>page.name==='reimbursement-permissions'),false)
  const assignment = pages.find(page => page.name === 'permissions')
  assert.equal(canOpen(assignment, {role:'department_admin'}), false)
  assert.equal(canOpen(assignment, {role:'president'}), true)
  assert.equal(canOpen(pages.find(page => page.name === 'office'), {role:'member',specialty:'finance'}), false)
})

test('活动与任务导航分开，成员协作入口开放策划案和本人账号设置', () => {
  assert.deepEqual(sections.find(section => section.label === '活动管理').pages.map(page => page.name), ['activities', 'activity-details', 'check-in-management', 'activity-create', 'activity-plan-upload', 'activity-plan-review'])
  assert.deepEqual(sections.find(section => section.label === '任务管理').pages.map(page => page.name), ['task-assign', 'tasks'])
  assert.deepEqual(pages.filter(page => canOpen(page, { id: 3, role: 'member', planningOnly: true })).map(page => page.name), ['activity-plan-upload','activity-plan-review','account-settings'])
  assert.equal(canOpen(pages.find(page => page.name === 'activity-plan-review'), { role: 'department_admin' }), true)
})

test('重复文字和表情的批注位置保留，重叠批注不丢字、不执行 HTML', () => {
  const text = '😀预算500元，预算500元。<script>原文</script>'
  const anchor = textAnchor(text, '😀预算500元，', '预算500元')
  assert.equal(anchor.startOffset, 8)
  assert.equal(anchor.endOffset, 14)
  assert.equal(textAnchor(text, '错误前缀', '预算500元'), null)
  assert.equal(textAnchor(text, '', '  '), null)
  const comments = [
    { id: 1, parent_id: null, start_offset: 8, end_offset: 14 },
    { id: 2, parent_id: null, start_offset: 10, end_offset: 15 },
    { id: 3, parent_id: 1, start_offset: 0, end_offset: 5 },
  ]
  const segments = annotationSegments(text, comments)
  assert.equal(segments.map(item => item.text).join(''), text)
  assert.deepEqual(segments.find(item => item.text === '500元').ids, [1, 2])
  assert.equal(segments.some(item => item.ids.includes(3)), false)
  assert.equal(segments.at(-1).text, '<script>原文</script>')
})

test('成员登录使用独立会话，刷新恢复协作身份，退出撤销成员会话', async () => {
  setActivePinia(createPinia())
  const session = useSession(), calls = []
  globalThis.fetch = async (path, options = {}) => {
    if(path.startsWith('/api/platform/'))return new Response(JSON.stringify({code:401,msg:'请先登录个人账号'}),{status:401})
    calls.push([path, options.method])
    return reply({ id: 3, role: 'member', planningOnly: true })
  }
  assert.equal(await session.login('member', 'password'), true)
  assert.equal(calls[0][0], '/api/workspace-sessions')
  session.ready = false
  await session.restore()
  assert.equal(calls[1][0], '/api/workspace-sessions/current')
  assert.equal(await session.logout(), true)
  assert.deepEqual(calls[2], ['/api/planning-sessions/current', 'DELETE'])
})

test('后台退出失败保留当前身份，重试成功清理会话及助手内存', async () => {
  setActivePinia(createPinia())
  const session=useSession(),assistant=useAssistantChat(),calls=[]
  session.account={id:1,role:'president'};session.ready=true
  assistant.draft='未发送草稿'
  globalThis.fetch=async(path,options)=>{calls.push([path,options.method]);return new Response('Internal Server Error',{status:500})}
  assert.equal(await session.logout(),false)
  assert.equal(session.account.id,1);assert.equal(assistant.draft,'未发送草稿')
  assert.equal(session.busy,false);assert.match(session.error,/服务返回异常/)
  globalThis.fetch=async(path,options)=>{calls.push([path,options.method]);return reply(null)}
  assert.equal(await session.logout(),true)
  assert.equal(session.account,null);assert.equal(assistant.draft,'');assert.equal(session.error,'')
  assert.deepEqual(calls,[['/api/admin-sessions/current','DELETE'],['/api/admin-sessions/current','DELETE']])
})

async function renderWorkspace(component, mode, path) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{
    path: '/:all(.*)*', component, props: { mode, account: { id: 1, role: 'president' } },
  }] })
  await router.push(path)
  return renderToString(createSSRApp({ render: () => h(RouterView) }).use(createPinia()).use(router))
}

test('助手展示系统操作与实时活动咨询提示，文档类别筛选不限制日程', async () => {
  const markup = await renderWorkspace(Knowledge, 'knowledge-assistant', '/documents/assistant')
  assert.match(markup, /系统有哪些功能/)
  assert.match(markup, /本周有哪些活动安排/)
  assert.match(markup, /检索资料类别/)
  assert.doesNotMatch(markup, /类别仅筛选文档/)
  assert.match(markup, /chat-markdown/)
  assert.doesNotMatch(markup, /不会直接替你提交或审批/)
})

test('点击助手默认问题直接发起请求，重复点击不会重复提交', async () => {
  let render
  const pinia=createPinia()
  const Wrapped={...AssistantChat,setup(props,context){render=AssistantChat.setup(props,context);return render}}
  await renderToString(createSSRApp({render:()=>h(Wrapped,{account:{id:1,role:'president'}})}).use(pinia))
  const chat=useAssistantChat(pinia);chat.current={id:1,revision:0,messages:[]}
  function find(node) {
    if (node?.type==='button' && node.children==='系统有哪些功能？') return node
    for (const child of Array.isArray(node?.children)?node.children:[]) { const found=find(child);if(found)return found }
  }
  const suggestion=find(render())
  assert.ok(suggestion)
  let calls=0, complete
  globalThis.fetch=async (path,options)=>{
    calls++
    assert.equal(path,'/api/assistant-conversations/1/messages')
    assert.equal(JSON.parse(options.body).question,'系统有哪些功能？')
    await new Promise(resolve=>{complete=resolve})
    return reply({id:1,revision:1,title:'系统有哪些功能？',messages:[{id:1,role:'assistant',text:'可以查看活动与任务',sources:[],retrieval:{mode:'system'}}]})
  }
  const sending=suggestion.props.onClick()
  suggestion.props.onClick()
  assert.equal(calls,1)
  complete()
  await sending
})

test('任务分配独立呈现表单，完成情况仅展示进度筛选和处理，旧链接保持有效', async () => {
  const assignment = await renderWorkspace(Work, 'task-assign', '/tasks/assign')
  assert.match(assignment, /name="title"/)
  assert.match(assignment, /派发任务/)
  assert.doesNotMatch(assignment, /导出筛选后的任务台账/)
  const progress = await renderWorkspace(Work, 'tasks', '/tasks?id=8')
  assert.match(progress, /任务完成情况/)
  assert.match(progress, /任务总数/)
  assert.match(progress, /导出筛选后的任务台账/)
  assert.doesNotMatch(progress, /name="title"|派发新任务/)
  assert.equal(pages.find(page => page.name === 'tasks').path, 'tasks')
})

test('借用审批显式默认待审批，清空筛选可以查看全部状态', async () => {
  const markup = await renderWorkspace(Inventory, 'loan-approvals', '/inventory/approvals')
  assert.match(markup, /select value="pending"/)
  assert.match(markup, /查看全部借用记录/)
  assert.match(markup, /没有待审批申请/)
  const direct = await renderWorkspace(Inventory, 'loan-approvals', '/inventory/approvals?id=3')
  assert.doesNotMatch(direct, /select value="pending"/)
  const rows = reactive([{id:1,status:'pending'},{id:2,status:'approved'},{id:3,status:'returned'}])
  const controls = useListControls(() => rows, item => String(item.id), [{key:'status',label:'状态',value:item=>item.status,options:()=>[]}])
  controls.selected.value.status='pending'
  assert.deepEqual(controls.rows.value.map(item=>item.id),[1])
  controls.reset()
  assert.deepEqual(controls.rows.value.map(item=>item.id),[1,2,3])
})

test('导入成员与账号开通为独立二级页面，导入不再附带开通操作', async () => {
  const memberPages = sections.find(section => section.label === '成员管理').pages
  assert.equal(memberPages.find(page => page.name === 'member-add').label, '导入成员')
  assert.equal(memberPages.find(page => page.name === 'member-accounts').path, 'members/accounts')
  for (const role of ['president', 'department_admin']) {
    assert.equal(canOpen(pages.find(page => page.name === 'member-accounts'), { role }), true)
  }
  assert.equal(canOpen(pages.find(page => page.name === 'member-accounts'), { role: 'member', planningOnly: true }), false)
  const imports = await renderWorkspace(Organization, 'member-add', '/members/add')
  assert.match(imports, /上传成员名单/)
  assert.doesNotMatch(imports, /href=/)
  assert.match(imports, /手动新增成员/)
  assert.doesNotMatch(imports, /createAccounts|开通所选账号/)
  const accounts = await renderWorkspace(Organization, 'member-accounts', '/members/accounts')
  assert.match(accounts, /开通所选账号/)
  assert.match(accounts, /暂无待开通账号的成员/)
  assert.doesNotMatch(accounts, /type="file"|手动新增成员/)
})


test('小程序微信找回只提交新凭证与新密码，成功清空敏感输入及旧会话',async()=>{
  const {page,context}=miniProgram()
  let sent
  context.wx.login=options=>options.success({code:'fresh-code'})
  context.wx.request=options=>{sent={path:options.url,data:options.data};options.success({statusCode:200,data:{code:0,data:{username:'demo-user',message:'已重设'}}})}
  page.setData({recoveryPassword:'new-password',recoveryConfirmation:'new-password'})
  page.recoverPassword({detail:{value:{newPassword:'new-password',confirmPassword:'new-password'}}})
  await page.lastAction
  assert.equal(sent.data.code,'fresh-code');assert.equal(sent.data.memberId,undefined);assert.equal(page.data.recoveryPassword,'');assert.equal(page.data.memberId,null);assert.match(page.data.notice,/demo-user/)
})

test('小程序批量借用只提交勾选物资及各自数量，共用凭据且失败保留输入',async()=>{
  const {page,context}=miniProgram()
  await page.passwordLogin({detail:{value:{username:'demo',password:'demo'}}});await page.lastAction
  let sent
  context.wx.request=options=>{if(options.url.endsWith('/loan-application-batches')){sent=options.data;options.success({statusCode:200,data:{code:0,data:{count:2}}})}else options.success({statusCode:200,data:{code:0,data:[]}})}
  page.refresh=async()=>{}
  page.attachments={'loan-batch':{name:'证明.txt',base64:'b2s='}}
  page.borrowBatch({detail:{value:{resources:['1','2'],'qty-1':'2','qty-2':'3',purpose:'活动拍摄',returnDate:'2099-12-01',reviewerId:'1'}}})
  await page.lastAction
  assert.deepEqual(JSON.parse(JSON.stringify(sent.items)),[{resourceId:1,quantity:2},{resourceId:2,quantity:3}]);assert.equal(sent.attachments[0].name,'证明.txt');assert.match(page.data.notice,/2 项/)
  page.attachments={'loan-batch':{name:'保留凭据.txt',base64:'b2s='}}
  context.wx.request=options=>options.success({statusCode:422,data:{code:422,msg:'整批未提交'}})
  page.borrowBatch({detail:{value:{resources:['1'],'qty-1':'2',purpose:'借用',returnDate:'2099-12-01',reviewerId:'1'}}});await page.lastAction
  assert.equal(page.attachments['loan-batch'].name,'保留凭据.txt');assert.match(page.data.error,/整批未提交/)
})

test('小程序只加载成员入口，申请待办显示退回依据，审批提示电脑端', async () => {
  const { page, context, requests } = miniProgram()
  page.loadClub(); await page.lastAction
  assert.deepEqual(requests, ['/clubs/current'])
  const original = context.wx.request
  context.wx.request = options => {
    if (options.url.endsWith('/my-todos')) options.success({ statusCode: 200, data: { code: 0, data: {
      documents: [{ id: 1, title: '会议记录.txt', status: 'rejected', review_note: '缺少参会人员' }],
      pendingReviews: [{ id: 7, title: '部门申请' }],
    } } })
    else original(options)
  }
  page.passwordLogin({ detail: { value: {} } }); await page.lastAction
  assert.equal(requests.some(path => /recruitment|polls/.test(path)), false)
  assert.equal(page.data.applicationRecords[0].review_note, '缺少参会人员')
  assert.equal(page.data.applicationRecords[0].statusLabel, '已退回')
  assert.equal(page.data.pendingReviewCount, 1)
  let modal
  context.wx.showModal = options => { modal = options }
  page.computerOnly()
  assert.match(modal.title, /电脑端/)
  assert.equal(page.reviewExpense, undefined)
  const markup = readFileSync(new URL('../../miniprogram/pages/home/index.wxml', import.meta.url), 'utf8')
  assert.doesNotMatch(markup, /bindsubmit="(?:apply|lookup|reviewExpense)"|社团招新|匿名投票/)
  assert.match(markup, /hidden="\{\{section !== 'applications'\}\}"/)
})

test('小程序筛选仅展示可用库存，切换分区保留附件，超库存禁止提交', async () => {
  const { page, context } = miniProgram()
  const original = context.wx.request
  context.wx.request = options => options.url.endsWith('/inventory')
    ? options.success({ statusCode: 200, data: { code: 0, data: [{ id: 1, name: '相机', available: 2, location: 'A' }, { id: 2, name: '支架', available: 3, location: 'B' }, { id: 3, name: '无库存', available: 0 }] } })
    : original(options)
  page.passwordLogin({ detail: { value: {} } }); await page.lastAction
  assert.equal(page.data.inventory.length, 2)
  page.attachments = { 'loan-batch': { name: '凭据.txt', base64: 'b2s=' } }
  page.inventoryInput({ detail: { value: '相机' } })
  assert.equal(page.data.inventory.filter(item => item.borrowVisible).length, 1)
  assert.equal(page.data.inventory.length, 2)
  page.changeLocation({ currentTarget: { dataset: { kind: 'disposal' } }, detail: { value: '2' } })
  assert.equal(page.data.inventory.find(item => item.id === 2).disposalVisible, true)
  assert.equal(page.data.inventory.find(item => item.id === 2).borrowVisible, false)
  page.switchSection({ currentTarget: { dataset: { key: 'attendance' } } })
  assert.equal(page.attachments['loan-batch'].name, '凭据.txt')
  page.borrowBatch({ detail: { value: { reviewerId: '1', resources: ['1'], 'qty-1': '3', returnDate: '2099-12-01', purpose: '测试' } } }); await page.lastAction
  assert.match(page.data.error, /超过可用量/)
  assert.equal(page.attachments['loan-batch'].name, '凭据.txt')
})

test('小程序归还凭证必填，归还与资料失败保留附件，成功进入待审', async () => {
  const { page, context } = miniProgram()
  page.passwordLogin({ detail: { value: {} } }); await page.lastAction
  page.returnLoan({ currentTarget: { dataset: { id: '8' } }, detail: { value: { reviewerId: '1', note: '完好归还' } } }); await page.lastAction
  assert.match(page.data.error, /上传归还凭证/)
  const proof = { name: '凭证.txt', base64: 'b2s=' }
  page.attachments = { return8: proof, document: proof }
  const sent = []
  context.wx.request = options => { sent.push(options); options.success({ statusCode: 403, data: { code: 403, msg: '审核人已撤权' } }) }
  page.uploadDocument({ detail: { value: { reviewerId: '1', category: '会议记录', departmentId: 999 } } }); await page.lastAction
  assert.equal(page.attachments.document.name, proof.name)
  assert.equal(sent[0].data.departmentId, undefined)
  context.wx.request = options => { sent.push(options); options.success({ statusCode: 200, data: { code: 0, data: { id: 10 } } }) }
  page.refresh = async () => {}
  page.returnLoan({ currentTarget: { dataset: { id: '8' } }, detail: { value: { reviewerId: '1', note: '完好归还' } } }); await page.lastAction
  assert.match(sent.at(-1).url, /loan-return-submissions$/)
  assert.deepEqual(Array.from(sent.at(-1).data.loanIds), [8])
  assert.equal(sent.at(-1).data.attachments[0].name, proof.name)
  assert.equal(page.attachments.return8, undefined)
  page.uploadDocument({ detail: { value: { reviewerId: '1', category: '会议记录' } } }); await page.lastAction
  assert.match(sent.at(-1).url, /member-document-submissions$/)
  assert.equal(page.attachments.document, undefined)
  assert.match(page.data.notice, /提交待审/)
})

test('小程序申请大厅按需展开，切换及返回保留审核人日期、物资选择和附件', () => {
  const { page, scrolls } = miniProgram()
  page.data.loanReviewers = [{ id: 7, display_name: '部长' }]
  page.attachments = { 'loan-batch': { name: '活动说明.txt', base64: 'b2s=' } }
  page.openApplication({ currentTarget: { dataset: { key: 'borrow' } } })
  assert.equal(page.data.applicationOpen, true)
  page.selectReviewer({ currentTarget: { dataset: { key: 'borrow', source: 'loanReviewers' } }, detail: { value: '0' } })
  page.selectDate({ currentTarget: { dataset: { key: 'borrow' } }, detail: { value: '2099-12-01' } })
  page.selectLoanResources({ detail: { value: ['1', '2'] } })
  page.closeApplication()
  assert.equal(page.data.applicationOpen, false)
  page.openApplication({ currentTarget: { dataset: { key: 'expense' } } })
  page.openApplication({ currentTarget: { dataset: { key: 'borrow' } } })
  assert.equal(page.data.reviewerSelections.borrow.id, 7)
  assert.equal(page.data.dateValues.borrow, '2099-12-01')
  assert.equal(page.data.selectedLoanCount, 2)
  assert.equal(page.attachments['loan-batch'].name, '活动说明.txt')
  page.toggleTask({ currentTarget: { dataset: { id: 8 } } }); page.toggleTask({ currentTarget: { dataset: { id: 8 } } })
  assert.equal(page.data.expandedTasks[8], false)
  page.onPageScroll({ scrollTop: 480 })
  page.switchSection({ currentTarget: { dataset: { key: 'mine' } } })
  page.onPageScroll({ scrollTop: 120 })
  page.switchSection({ currentTarget: { dataset: { key: 'applications' } } })
  assert.equal(scrolls.at(-1).scrollTop, 480)
  const markup = readFileSync(new URL('../../miniprogram/pages/home/index.wxml', import.meta.url), 'utf8')
  assert.match(markup, /hidden="\{\{!applicationOpen\}\}"/)
  assert.match(markup, /hidden="\{\{!expandedTasks\[item.id\]\}\}"/)
  assert.match(markup, /mode="date"/)
})

test('小程序刷新清理失效审核人，任务统计不把待验收当作待处理，通知展开目标卡片', () => {
  const { page, scrolls } = miniProgram()
  page.setData({ tasks: [{ id: 1, status: 'done' }, { id: 2, status: 'review' }, { id: 3, status: 'doing' }],
    applicationRecords: [{ status: 'pending' }, { status: 'approved' }], notifications: [{ read_at: null }, { read_at: '2026-12-09' }],
    loanReviewers: [{ id: 9, display_name: '新审核人' }], reviewerSelections: { borrow: { id: 7, name: '已撤权' } } })
  page.updateOverview()
  assert.equal(page.data.taskOpenCount, 1)
  assert.equal(page.data.pendingApplicationCount, 1)
  assert.equal(page.data.unreadCount, 1)
  assert.equal(page.data.reviewerSelections.borrow, undefined)
  page.openNotification({ currentTarget: { dataset: { type: 'tasks', id: 1 } } })
  assert.equal(page.data.taskFilter, 'all')
  assert.equal(page.data.expandedTasks[1], true)
  assert.equal(scrolls.at(-1).selector, '#task-1')
  page.openNotification({ currentTarget: { dataset: { type: 'reimbursements', id: 8 } } })
  assert.equal(page.data.section, 'applications')
  assert.equal(page.data.applicationOpen, true)
  assert.equal(page.data.historyPanels.expense, true)
  assert.equal(scrolls.at(-1).selector, '#expense-8')
})

test('小程序日期和审核人选择器值进入真实提交表单，重新登录清理旧界面草稿', async () => {
  const { page, context } = miniProgram()
  page.passwordLogin({ detail: { value: {} } }); await page.lastAction
  page.data.documentReviewers = [{ id: 7, display_name: '资料审核人' }]
  page.selectReviewer({ currentTarget: { dataset: { key: 'document', source: 'documentReviewers' } }, detail: { value: '0' } })
  page.selectDate({ currentTarget: { dataset: { key: 'borrow' } }, detail: { value: '2099-12-10' } })
  page.attachments = { document: { name: '会议记录.txt', base64: 'b2s=' } }
  page.data.attachments.document = '会议记录.txt'
  let payload
  const original = context.wx.request
  context.wx.request = options => { if (options.url.endsWith('/member-document-submissions')) payload = options.data; original(options) }
  const refresh = page.refresh
  page.refresh = async () => {}
  page.uploadDocument({ detail: { value: { reviewerId: String(page.data.reviewerSelections.document.id), category: '会议记录' } } }); await page.lastAction
  assert.equal(payload.reviewerId, 7)
  assert.equal(page.data.attachments.document, '')
  page.attachments = { return8: { name: '旧凭据.txt', base64: 'b2s=' } }
  page.data.expandedTasks = { 8: true }
  page.refresh = refresh
  page.passwordLogin({ detail: { value: {} } }); await page.lastAction
  assert.equal(Object.keys(page.attachments).length, 0)
  assert.equal(Object.keys(page.data.dateValues).length, 0)
  assert.equal(Object.keys(page.data.reviewerSelections).length, 0)
  assert.equal(Object.keys(page.data.expandedTasks).length, 0)
  const markup = readFileSync(new URL('../../miniprogram/pages/home/index.wxml', import.meta.url), 'utf8')
  assert.match(markup, /name="reviewerId" value="\{\{selection.id\}\}"/)
  assert.match(markup, /input hidden name="\{\{name\}\}" value="\{\{value\}\}"/)
})
