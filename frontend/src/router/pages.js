const administrators = ['president', 'department_admin']
import {pageCapabilities} from '../components/feature-access.js'
const membership = () => import('../views/membership.js')
const organization = () => import('../views/organization.js')
const president = ['president']
const work = () => import('../views/work.js')
const inventory = () => import('../views/inventory.js')
const reimbursements = () => import('../views/reimbursements.js')
const documents = () => import('../views/documents.js')

export const sections = [
  { label: '工作台', pages: [
    { name: 'overview', path: 'overview', label: '概览', load: () => import('../views/overview.js') },
    { name: 'my-todos', path: 'my-todos', label: '我的待办', load: () => import('../views/my-todos.js'), roles:['president','department_admin','member','finance','assets'] },
    {name:'member-home',path:'member/home',label:'成员办事',load:()=>import('../views/member-home.js'),roles:['member'],clubOnly:true},
    { name: 'departments', path: 'departments', label: '部门管理', load: organization, roles: president },
    { name: 'member-handover', path: 'members/handover', label: '换届与权限转让', load: organization },
  ] },
  { label: '成员管理', pages: [
    { name: 'members', path: 'members', label: '成员大屏', load: membership },
    { name: 'member-attendance', path: 'members/attendance', label: '出勤情况', load: () => import('../views/attendance.js') },
    { name: 'member-add', path: 'members/add', label: '导入成员', load: organization },
    { name: 'member-accounts', path: 'members/accounts', label: '开通系统账号', load: organization },
    {name:'club-invitations',path:'members/invitations',label:'邀请成员加入',load:()=>import('../views/club-invitations.js'),roles:president,clubOnly:true},
    { name: 'member-delete', path: 'members/delete', label: '删除成员', load: organization, roles: president },
  ] },
  { label: '物资管理', pages: [
    { name: 'inventory', path: 'departments/inventory', label: '物资大屏', load: () => import('../views/inventory.js'), roles: [...administrators, 'assets'] },
    { name: 'inventory-import', path: 'departments/inventory/import', label: '物资批量导入', load: () => import('../views/inventory.js'), roles: president },
    { name: 'loans', path: 'departments/loans', label: '物资借用情况', load: () => import('../views/inventory.js'), roles: [...administrators, 'assets'] },
    { name: 'loan-request', path: 'inventory/requests', label: '物资借用申请', load: inventory, roles: [...administrators, 'assets'] },
    { name: 'inventory-approvals', path: 'inventory/approvals', label: '申请审批', load: () => import('../views/inventory-approvals.js'), roles: [...administrators, 'assets'] },
    { name: 'loan-returns', path: 'inventory/returns', label: '物资归还申请', load: () => import('../views/loan-returns.js'), roles: [...administrators, 'assets'] },
    { name: 'loan-return-history', path: 'inventory/return-history', label: '物资归还情况', load: () => import('../views/loan-return-history.js'), roles: [...administrators, 'assets'] },
    { name: 'inventory-disposal', path: 'inventory/disposals', label: '物资废弃申请', load: ()=>import('../views/disposal-requests.js'), roles: [...administrators, 'assets'] },
  ] },
  { label: '活动管理', pages: [
    { name: 'activities', path: 'activities/calendar', label: '活动日程', load: work },
    { name: 'activity-details', path: 'activities/details', label: '活动详情', load: work },
    { name: 'check-in-management', path: 'activities/check-ins', label: '签到管理', load: () => import('../views/check-in-management.js') },
    { name: 'activity-create', path: 'activities/create', label: '创建活动', load: work },
    { name: 'activity-plan-upload', path: 'activities/plans/upload', label: '策划案上传', load: () => import('../views/activity-plans.js'), roles: [...administrators, 'member', 'finance', 'assets'] },
    { name: 'activity-plan-review', path: 'activities/plan-review', label: '策划案批注', load: () => import('../views/activity-plans.js'), roles: [...administrators, 'member', 'finance', 'assets'] },
  ] },
  { label: '任务管理', pages: [
    { name: 'task-assign', path: 'tasks/assign', label: '任务分配', load: work },
    { name: 'tasks', path: 'tasks', label: '任务完成情况', load: work },
  ] },
  { label: '文档管理', pages: [
    { name: 'documents', path: 'documents', label: '文档库预览', load: documents },
    { name: 'document-upload', path: 'documents/upload', label: '文件上传', load: documents },
    { name: 'document-uploads', path: 'documents/uploads', label: '上传记录', load: documents },
    { name: 'document-approvals', path: 'documents/approvals', label: '文件审批', load: documents },
    { name: 'document-delete', path: 'documents/delete', label: '文件删除', load: documents },
  ] },
  { label: '报销管理', pages: [
    { name: 'reimbursement-request', path: 'reimbursements/request', label: '报销申请', load: reimbursements, roles: [...administrators, 'finance', 'assets'] },
    { name: 'reimbursement-review', path: 'reimbursements/review', label: '报销审核', load: reimbursements, roles: [...administrators, 'finance', 'assets'] },
    { name: 'reimbursement-payment', path: 'reimbursements/payment', label: '付款登记', load: reimbursements, roles: [...administrators, 'finance', 'assets'] },
    { name: 'reimbursement-history', path: 'reimbursements/history', label: '历史报销单', load: reimbursements, roles: [...administrators, 'finance', 'assets'] },
  ] },  { label: '招新管理', pages: [
    { name: 'recruitment', path: 'recruitment', label: '简历收集与导出', load: membership, roles: president },
    { name: 'recruitment-review', path: 'recruitment/review', label: '简历审阅', load:()=>import('../views/resume-review.js'), roles: president },
    { name: 'recruitment-interviews', path: 'recruitment/interviews', label: '人员录用', load: membership, roles: president },
    { name: 'recruitment-todos', path: 'recruitment/todos', label: '入册待办', load: membership, roles: president },
    { name: 'recruitment-settings', path: 'recruitment/settings', label: '招新页面设置', load: () => import('../views/recruitment-settings.js'), roles: president },
  ] },
  { label: 'AI 社团助手', pages: [
    { name: 'knowledge-assistant', secondary:false,path: 'documents/assistant', label: 'AI 社团助手', load: () => import('../views/knowledge.js') },
  ] },
  { label: '权限分配', pages: [
    {name:'permissions',secondary:false,path:'permissions',label:'功能与部门权限',load:()=>import('../views/permissions.js'),roles:president},
  ] },
  { label: '设置', primary: false, pages: [
    {name:'account-settings',path:'workbench/account',label:'账号设置',load:()=>import('../views/account-settings.js'),roles:['president','department_admin','member','finance','assets']},
    { name: 'model-settings', path: 'workbench/models', label: '模型 API 配置', load: () => import('../views/knowledge.js'), roles: president },
    {name:'map-settings',path:'maps/settings',label:'地图配置',load:()=>import('../views/map-settings.js'),roles:president},
    { name: 'wechat-settings', path: 'notifications/wechat', label: '微信提醒配置', load: () => import('../views/wechat-settings.js'), roles: president },
  ] },
]

export const pages = sections.flatMap(section => section.pages.map(page => ({
  ...page, secondary:section.label==='设置'?false:page.secondary, group: section.label, roles: page.roles ?? administrators,
})))

export function canOpen(page, account) {
  if(page?.clubOnly&&!account?.clubCode)return false
  // 预览只提供文件容器，原件/预览内容仍由各业务后端按当前账号二次鉴权。
  if(page?.preview)return Boolean(account)
  if(page?.name==='account-settings')return Boolean(account)
  if (account?.planningOnly) return ['activity-plan-review','activity-plan-upload',...(account.basicMember?['member-home']:[])].includes(page?.name)
  if(account?.role!=='president'&&account?.permissions!=null) {
    if(page?.name==='my-todos')return true
    if(page?.name==='overview')return ['members.read','tasks.read','activities.read'].every(code=>account.permissions[code])
    if(page?.name==='inventory-approvals')return ['loans.review','returns.review','disposals.review'].some(code=>account.permissions[code])
    return Boolean(pageCapabilities[page?.name]&&account.permissions[pageCapabilities[page.name]])
  }
  return Boolean(account && page?.roles.includes(account.specialty || account.role))
}
