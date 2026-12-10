import assert from 'node:assert/strict'
import { test, afterEach } from 'node:test'
import { createSSRApp, createRenderer, h, nextTick, provide } from 'vue'
import { renderToString } from '@vue/server-renderer'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import Notifications, { notificationTarget } from '../src/components/notifications.js'
import Knowledge from '../src/views/knowledge.js'
import Membership from '../src/views/membership.js'
import RecruitmentSettings from '../src/views/recruitment-settings.js'
import MemberProgress, { memberProgress } from '../src/components/member-progress.js'
import DepartmentGroups from '../src/components/department-groups.js'
import Plans from '../src/views/activity-plans.js'
import CheckIns from '../src/views/check-in-management.js'
import AmapPicker from '../src/components/amap-picker.js'
import Work, { activityPhase, prioritizedActivities } from '../src/views/work.js'
import Reimbursements from '../src/views/reimbursements.js'
import { pages, canOpen } from '../src/router/pages.js'
import { pageRefreshKey } from '../src/components/page-refresh.js'
const originalFetch=globalThis.fetch, originalWindow=globalThis.window, originalFormData=globalThis.FormData
const reply=data=>new Response(JSON.stringify({code:0,data}))
afterEach(()=>{globalThis.fetch=originalFetch;globalThis.window=originalWindow;globalThis.FormData=originalFormData})
const nodes=(node,predicate)=>[...(predicate(node)?[node]:[]),...(Array.isArray(node)?node:Array.isArray(node?.children)?node.children:[]).flatMap(child=>nodes(child,predicate))]
const text=node=>typeof node==='string'?node:Array.isArray(node)?node.map(text).join(''):text(node?.children||[])
async function view(component, mode='test', live=false, account={id:1,role:'president'}) {
  let render, refresh
  const wrapper={...component,setup(props,context){render=component.setup(props,context);return render}}
  const router=createRouter({history:createMemoryHistory(),routes:[{path:'/test',name:mode,component:wrapper,props:{mode,account}}]})
  await router.push('/test')
  const root={setup(){provide(pageRefreshKey,callback=>{refresh=callback});return()=>h(RouterView)}}
  let app
  if(live){
    const node=type=>({type,children:[],parent:null,props:{}})
    const renderer=createRenderer({createElement:node,createText:()=>node('text'),createComment:()=>node('comment'),
      setText(){},setElementText(){},patchProp(element,key,_,value){element.props[key]=value},
      insert(element,parent){parent.children.push(element);element.parent=parent},remove(element){if(element.parent)element.parent.children=element.parent.children.filter(child=>child!==element)},
      parentNode:element=>element.parent,nextSibling:()=>null})
    app=renderer.createApp(root).use(router);app.mount(node('root'))
    await new Promise(resolve=>setImmediate(resolve));await nextTick()
  }else await renderToString(createSSRApp(root).use(router))
  return {render:()=>render(),refresh:()=>refresh?.(),router,dispose:()=>app?.unmount()}
}
const findButton=(render,label)=>nodes(render(),n=>n?.type==='button'&&text(n)===label)[0]

test('活动详情显示安排与原地任务进度，不提供其他功能页快捷跳转',async()=>{
  const now=Date.now()/1000
  globalThis.fetch=async path=>reply(path==='/api/activities'?[{id:1,title:'已结束',status:'approved',start_at:now-3600,end_at:now-1800,location:'教室',expected_attendees:20,budget_cents:0},{id:2,title:'即将举办',status:'approved',start_at:now+3600,end_at:now+7200,location:'教室',expected_attendees:20,budget_cents:0}]:[])
  const page=await view(Work,'activity-details',true)
  try{
    await page.refresh();await page.router.replace('/test?id=1')
    assert.doesNotMatch(text(page.render()),/上传策划案|策划案批注与审核|查看策划案|前往签到管理/)
    await page.router.replace('/test?id=2')
    assert.match(text(page.render()),/活动分工与进度/)
    assert.doesNotMatch(text(page.render()),/前往分配|前往签到|上传策划案/)
    assert.equal(nodes(page.render(),node=>node?.type==='a'&&String(node.props?.href).startsWith('#/')).length,0)
  }finally{page.dispose()}
})

test('历史报销单按行显示且详情按需打开，申请页无历史按钮，审核不含付款',async()=>{
  const items=[{id:1,purpose:'待审材料',amount_cents:12550,status:'pending',can_review:true,can_pay:false,display_name:'测试申请人',files:[]},{id:2,purpose:'通过的材料',amount_cents:20500,status:'approved',can_review:false,can_pay:true,display_name:'测试申请人',files:[]}]
  globalThis.fetch=async path=>reply(path==='/api/reimbursements'?items:path==='/api/reimbursement-permissions/current'?{canReview:true}:[])
  const history=await view(Reimbursements,'reimbursement-history');await history.refresh()
  assert.equal(nodes(history.render(),n=>n?.props?.class==='metrics'||n?.type==='article').length,0)
  assert.equal(nodes(history.render(),n=>n?.type==='tbody')[0].children.length,2)
  findButton(history.render,'待审材料').props.onClick()
  const dialog=nodes(history.render(),n=>n?.type?.name==='ElDialog')[0]
  assert.match(text(dialog.children.default()),/125.50/);assert.match(text(dialog.children.default()),/测试申请人/)
  const request=await view(Reimbursements,'reimbursement-request');await request.refresh();assert.doesNotMatch(text(request.render()),/查看历史报销单/)
  const review=await view(Reimbursements,'reimbursement-review');await review.refresh();assert.match(text(review.render()),/查看 \/ 审核/);findButton(review.render,'查看 / 审核').props.onClick();assert.match(text(nodes(review.render(),n=>n?.type?.name==='ElDialog')[0].children.default()),/提交审核结果/);assert.doesNotMatch(text(review.render()),/登记已付款|通过的材料/)
})

test('付款登记为独立授权页面且只向独立接口提交已确认付款',async()=>{
  const item={id:2,purpose:'设备报销',amount_cents:20500,status:'approved',can_review:false,can_pay:true,display_name:'测试申请人',files:[]};let sent
  globalThis.fetch=async(path,options)=>{if(options?.method==='POST'){sent=[path,JSON.parse(options.body)];item.status='paid';return reply(null)}return reply(path==='/api/reimbursements'?[item]:path==='/api/reimbursement-permissions/current'?{canReview:true}:[])}
  globalThis.window={confirm:()=>true}
  const page=await view(Reimbursements,'reimbursement-payment');await page.refresh();await findButton(page.render,'登记已付款').props.onClick()
  assert.deepEqual(sent,['/api/reimbursements/2/payment',{confirmed:true}]);assert.match(text(page.render()),/已登记付款/)
  assert.equal(findButton(page.render,'登记已付款'),undefined)
  const route=pages.find(page=>page.name==='reimbursement-payment');assert.equal(route.group,'报销管理')
  assert.equal(canOpen(route,{id:1,role:'member',permissions:{'expenses.read':'all'}}),false)
  assert.equal(canOpen(route,{id:1,role:'member',permissions:{'expenses.review':'department'}}),true)
})

test('审核和付款列表保留可见但不可操作的单据，按部门和活动组合筛选',async()=>{
  const items=[
    {id:1,member_id:1,purpose:'社长本人待审',status:'pending',can_review:false,department_id:1,department_name:'宣传部',activity_id:null,amount_cents:10000,display_name:'社长'},
    {id:2,member_id:2,purpose:'已通过待付款',status:'approved',can_pay:true,department_id:1,department_name:'宣传部',activity_id:10,activity_title:'迎新活动',amount_cents:20000,display_name:'成员'},
    {id:3,member_id:3,purpose:'技术部待审',status:'pending',can_review:true,department_id:2,department_name:'技术部',activity_id:11,activity_title:'技术交流',amount_cents:30000,display_name:'成员'},
    {id:4,member_id:1,purpose:'本人已通过',status:'approved',can_pay:false,department_id:2,department_name:'技术部',activity_id:11,activity_title:'技术交流',amount_cents:40000,display_name:'社长'},
  ]
  globalThis.fetch=async path=>reply(path==='/api/reimbursements'?items:path==='/api/reimbursement-permissions/current'?{canReview:true}:[])
  const select=(page,label,value)=>nodes(page.render(),n=>n?.type==='label'&&n.children?.[0]===label)[0].children[1].props.onChange({target:{value}})
  const review=await view(Reimbursements,'reimbursement-review');await review.refresh()
  assert.match(text(review.render()),/社长本人待审/);assert.match(text(review.render()),/本人申请不能自审/)
  assert.equal(nodes(review.render(),n=>n?.type==='button'&&text(n)==='查看 / 审核').length,1)
  assert.doesNotMatch(text(review.render()),/审核状态/)
  select(review,'部门','1');assert.doesNotMatch(text(review.render()),/技术部待审/)
  select(review,'活动','none');assert.match(text(review.render()),/社长本人待审/)
  select(review,'活动','11');assert.match(text(review.render()),/暂无符合条件的报销单/)
  const payment=await view(Reimbursements,'reimbursement-payment');await payment.refresh()
  assert.match(text(payment.render()),/已通过待付款/);assert.match(text(payment.render()),/本人已通过/)
  assert.equal(nodes(payment.render(),n=>n?.type==='button'&&text(n)==='登记已付款').length,1)
  assert.doesNotMatch(text(payment.render()),/审核状态/)
  select(payment,'部门','1');select(payment,'活动','10');assert.match(text(payment.render()),/已通过待付款/);assert.doesNotMatch(text(payment.render()),/本人已通过/)
})

test('成员动态按本人记录关联活动，已完成任务和签到按最近时间排序',()=>{
  const activities=[{id:1,title:'本人组织',organizer_id:2,start_at:300},{id:2,title:'任务关联',organizer_id:9,start_at:200},{id:3,title:'签到关联',organizer_id:9,start_at:100},{id:4,title:'仅同部门',department_id:1,organizer_id:9,start_at:400}]
  const tasks=[{id:1,assignee_id:2,activity_id:2,status:'done',update_time:'2026-12-01 10:00:00'},{id:2,assignee_id:2,status:'doing',update_time:'2026-11-30 10:00:00'},{id:3,assignee_id:3,activity_id:4,status:'doing'}]
  const records=[{id:1,member_id:2,activity_id:3,create_time:'2026-12-01 09:00:00'},{id:2,member_id:2,activity_id:3,create_time:'2026-12-01 10:00:00'},{id:3,member_id:3,activity_id:4,create_time:'2026-12-02 10:00:00'}]
  const result=memberProgress(2,activities,tasks,records)
  assert.deepEqual(result.activities.map(item=>item.id),[1,2,3]);assert.deepEqual(result.activities[1].relations,['有分工任务'])
  assert.deepEqual(result.tasks.map(item=>item.id),[1,2]);assert.deepEqual(result.attendance.map(item=>item.id),[2,1])
})

test('成员大屏点开详情显示活动任务考勤，单模块失败不阻断档案',async()=>{
  const member={id:2,display_name:'测试同学',role:'member',department_id:1,active:true}, calls=[]
  globalThis.fetch=async path=>{calls.push(path);if(path==='/api/attendance-records')return new Response(JSON.stringify({code:503,msg:'考勤加载失败'}),{status:503});return reply({'/api/members':[member],'/api/departments':[{id:1,name:'技术部'}],'/api/tasks':[{id:1,title:'已完成的任务',assignee_id:2,activity_id:1,status:'done',deadline:2000000000}],'/api/activities':[{id:1,title:'本人关联活动',organizer_id:1,start_at:2000000000,end_at:2000003600,location:'活动室',status:'approved'}]}[path]||[])}
  const page=await view(Membership,'members');await page.refresh()
  assert.equal(nodes(page.render(),n=>String(n?.props?.class).includes('attendance-summary')).length,0)
  const group=nodes(page.render(),n=>n?.type===DepartmentGroups)[0]
  findButton(()=>group.children.default({rows:group.props.rows}),'测试同学').props.onClick()
  const props=nodes(page.render(),n=>n?.type===MemberProgress)[0].props
  assert.equal(props.member.id,2);assert.match(props.errors.attendance,/考勤加载失败/);assert.ok(calls.includes('/api/activities'))
  const progress=await view({...MemberProgress,setup:()=>MemberProgress.setup(props)})
  assert.match(text(progress.render()),/本人关联活动/);assert.match(text(progress.render()),/有分工任务/)
  findButton(progress.render,'任务情况').props.onClick();assert.match(text(progress.render()),/已完成的任务/);assert.match(text(progress.render()),/已完成 1 项/)
  findButton(progress.render,'考勤情况').props.onClick();assert.match(text(progress.render()),/考勤加载失败/);assert.doesNotMatch(text(progress.render()),/暂无可见的考勤/)
})

test('成员只读授权不请求其他业务，无考勤权限不展示零次签到',async()=>{
  const calls=[],account={id:7,role:'member',department_id:1,permissions:{'members.read':'department'}}
  globalThis.fetch=async path=>{calls.push(path);return reply(path==='/api/members'?[{id:2,display_name:'本部门成员',role:'member',active:true}]:[])}
  const page=await view(Membership,'members',false,account);await page.refresh()
  assert.deepEqual(calls.sort(),['/api/departments','/api/members'])
  const group=nodes(page.render(),n=>n?.type===DepartmentGroups)[0]
  findButton(()=>group.children.default({rows:group.props.rows}),'本部门成员').props.onClick()
  const props=nodes(page.render(),n=>n?.type===MemberProgress)[0].props
  const progress=await view({...MemberProgress,setup:()=>MemberProgress.setup(props)})
  assert.match(text(progress.render()),/暂无查看近期活动的权限/)
  findButton(progress.render,'考勤情况').props.onClick();assert.match(text(progress.render()),/暂无查看考勤情况的权限/)
})

test('任务表格按需打开详情，保留交付与验收流程及失败草稿',async()=>{
  let task={id:1,title:'现场布置',assignee_id:1,assignee_name:'测试成员',creator_id:1,status:'doing',deadline:2000000000,requirements:'准备场地'}, fail=true, sent
  globalThis.fetch=async(path,options)=>{
    if(options?.method==='PUT'){
      sent=JSON.parse(options.body)
      if(fail)return new Response(JSON.stringify({code:409,msg:'状态已变化，请刷新'}),{status:409})
      task={...task,status:sent.status,submission:sent.text};return reply(task)
    }
    return reply(path==='/api/tasks'?[task]:[])
  }
  const page=await view(Work,'tasks');await page.refresh()
  const detail=()=>nodes(page.render(),n=>n?.type?.name==='ElDialog')[0].children.default()
  const open=()=>findButton(page.render,'详情 / 处理').props.onClick()
  assert.equal(nodes(page.render(),n=>n?.type==='table').length,1)
  assert.equal(nodes(page.render(),n=>n?.type==='form'&&text(n).includes('提交验收')).length,0)
  open();assert.match(text(detail()),/准备场地/)
  globalThis.FormData=class{get(key){return {text:'现场照片已核对',attachment:null,status:'done'}[key]}}
  let resets=0
  const submit=async()=>{nodes(detail(),n=>n?.type==='form')[0].props.onSubmit({preventDefault(){},currentTarget:{reset(){resets++}}});await new Promise(resolve=>setImmediate(resolve))}
  await submit();assert.equal(resets,0);assert.match(text(detail()),/状态已变化/)
  assert.equal(sent.status,'review');assert.equal(sent.text,'现场照片已核对')
  fail=false;await submit();assert.equal(resets,1);assert.match(text(detail()),/保存验收结果/)
  await submit();assert.equal(sent.status,'done');assert.match(text(detail()),/已完成/)
  assert.equal(nodes(detail(),n=>n?.type==='form').length,0)
  nodes(page.render(),n=>n?.type?.name==='ElDialog')[0].props['onUpdate:modelValue'](false)
  assert.equal(detail(),null)
})

test('通知只显示未读，全部已读使用当前消息边界且失败保留红点',async()=>{
  let unread=[{id:1,message:'未读一'},{id:2,message:'未读二'},{id:3,message:'旧消息',read_at:'yesterday'}], fail=true, posted
  globalThis.fetch=async(path,options)=>{
    if(options?.method==='POST'){
      posted=JSON.parse(options.body)
      if(fail)return new Response(JSON.stringify({code:502,msg:'稍后重试'}),{status:502})
      unread=posted.throughId===2?[{id:4,message:'新到消息'}]:[];return reply({count:2})
    }
    assert.equal(path,'/api/notifications?unreadOnly=true');return reply(unread)
  }
  const page=await view(Notifications)
  await findButton(page.render,'通知').props.onClick();await new Promise(resolve=>setImmediate(resolve))
  assert.match(text(page.render()),/未读一/);assert.doesNotMatch(text(page.render()),/旧消息/)
  assert.equal(nodes(page.render(),n=>n?.props?.class==='notification-dot').length,1)
  await findButton(page.render,'全部已读').props.onClick();assert.equal(posted.throughId,2);assert.match(text(page.render()),/稍后重试/);assert.match(text(page.render()),/未读一/)
  fail=false;await findButton(page.render,'全部已读').props.onClick();assert.doesNotMatch(text(page.render()),/未读一/);assert.match(text(page.render()),/新到消息/)
  unread=[];await findButton(page.render,'全部已读').props.onClick();assert.match(text(page.render()),/暂无未读通知/);assert.equal(nodes(page.render(),n=>n?.props?.class==='notification-dot').length,0)
})

test('模型分类切换保留两组表单，保存聊天不调用检索或测试接口',async()=>{
  const calls=[]
  globalThis.fetch=async(path,options)=>{calls.push([path,options?.method]);return reply(path==='/api/model-settings'?{baseUrl:'https://example.com/v1',modelName:'demo',hasApiKey:true}:{enabled:false,candidateCount:20,finalCount:5,minRerankScore:0})}
  const page=await view(Knowledge,'model-settings');await page.refresh()
  const cards=()=>nodes(page.render(),n=>n?.props?.class==='model-config-card')
  assert.equal(cards()[0].props.style,undefined);assert.equal(cards()[1].props.style.display,'none')
  nodes(page.render(),n=>n?.type==='button'&&text(n).startsWith('知识检索'))[0].props.onClick()
  assert.equal(cards()[0].props.style.display,'none');assert.equal(cards()[1].props.style,undefined)
  assert.equal(nodes(page.render(),n=>n?.type==='input'&&n.props.name==='apiKey')[0].props.type,'password')
  globalThis.FormData=class{get(key){return {baseUrl:'https://example.com/v1',modelName:'demo',apiKey:''}[key]}has(){return false}}
  await nodes(page.render(),n=>n?.type==='form')[0].props.onSubmit({preventDefault(){},currentTarget:{reset(){}}})
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(calls.filter(([,method])=>method&&method!=='GET'),[['/api/model-settings','PUT']])
})

test('活动按即将举办日期排序，待审不标记即将举办，已结束放末尾',()=>{
  const now=1000, items=[{id:1,status:'approved',start_at:100,end_at:900},{id:2,status:'pending',start_at:1100,end_at:1200},{id:3,status:'approved',start_at:1400,end_at:1600},{id:4,status:'approved',start_at:1200,end_at:1500},{id:5,status:'approved',start_at:900,end_at:1100}]
  assert.deepEqual(prioritizedActivities(items,now).map(i=>i.id),[4,3,5,2,1]);assert.equal(activityPhase(items[1],now),'unconfirmed');assert.equal(activityPhase(items[0],now),'past')
})

test('签到表只用高德选点并以GCJ02提交，空地点阻止请求',async()=>{
  let sent
  globalThis.fetch=async(path,options)=>{if(options?.method==='PUT'){sent=JSON.parse(options.body);return reply({})}return reply([{id:1,title:'测试活动',status:'approved',check_in_start:1000,check_in_end:2000,latitude:null,longitude:null}])}
  const page=await view(CheckIns);await page.refresh()
  assert.equal(nodes(page.render(),n=>n?.props?.type==='number').length,1)
  const submit=()=>nodes(page.render(),n=>n?.type==='form')[0].props.onSubmit({preventDefault(){}})
  await submit();await new Promise(resolve=>setImmediate(resolve));assert.equal(sent,undefined);assert.match(text(page.render()),/请选择|请先在高德地图/)
  nodes(page.render(),n=>n?.type===AmapPicker)[0].props.onSelect({latitude:31.2,longitude:121.5,coordinateSystem:'gcj02',placeName:'地图选择地点'})
  assert.equal(findButton(page.render,'生成 / 更新签到码').props.disabled,true)
  await submit();await new Promise(resolve=>setImmediate(resolve));assert.equal(sent.coordinateSystem,'gcj02');assert.equal(sent.longitude,121.5)
})

test('版本审阅页删除核对版本并二次确认，取消不提交',async()=>{
  let sent, allowed=false
  const version={id:8,version_number:2,can_delete:true,name:'计划.txt',approval_status:'pending',comments:[],text_content:'演示'}
  globalThis.fetch=async(path,options)=>{
    if(options?.method==='POST'){sent=JSON.parse(options.body);return reply({})}
    return reply(path==='/api/activity-plans'?[{id:1,title:'活动'}]:path.includes('/activities/')?[version]:version)
  }
  globalThis.window={confirm:()=>allowed}
  globalThis.FormData=class{get(key){return key==='confirmation'?'V2':'清理演示'}}
  const page=await view(Plans,'activity-plan-review');await page.refresh();await findButton(page.render,'V2 · 最新').props.onClick()
  const submit=()=>nodes(page.render(),n=>n?.props?.class==='version-delete')[0].children.find(n=>n?.type==='form').props.onSubmit({preventDefault(){},currentTarget:{}})
  submit();await new Promise(resolve=>setImmediate(resolve));assert.equal(sent,undefined)
  allowed=true;submit();await new Promise(resolve=>setImmediate(resolve));assert.equal(sent.confirmed,true);assert.equal(sent.confirmation,'V2');assert.equal(sent.expectedStatus,'pending')
})


test('通知跳转只接受已知业务类型，保留策划案及物资查询参数',()=>{
  assert.deepEqual(notificationTarget({target_type:'plans',target_id:9}),{name:'activity-plan-review',query:{id:'9',activityId:'9'}})
  assert.equal(notificationTarget({target_type:'loans',target_id:3}).query.tab,'inventory')
  for(const item of [{target_type:'unknown',target_id:1},{target_type:'__proto__',target_id:1},{target_type:'tasks'}])assert.equal(notificationTarget(item),null)
})

test('签到干净草稿随刷新同步，未提交地图选择保留，保存后采用服务端坐标',async()=>{
  let row={id:1,title:'活动',status:'approved',check_in_start:1000,check_in_end:2000,latitude:31,longitude:121,radius_meters:500,location:'旧地点'}, sent
  globalThis.fetch=async(path,options)=>{
    if(options?.method==='PUT'){sent=JSON.parse(options.body);row={...row,latitude:31.1,longitude:121.1,place_name:sent.placeName};return reply({})}
    if(options?.method==='POST')return reply({checkInCode:'demo-check-in-code'})
    return reply([{...row}])
  }
  const page=await view(CheckIns);await page.refresh()
  row={...row,place_name:'后台更新的地点'};await page.refresh()
  assert.equal(nodes(page.render(),n=>n?.type==='input'&&n.props.value==='后台更新的地点').length,1)
  let picker=()=>nodes(page.render(),n=>n?.type===AmapPicker)[0]
  picker().props.onSelect({latitude:31.2,longitude:121.2,coordinateSystem:'gcj02',placeName:'未提交地点'})
  await page.refresh();assert.equal(picker().props.coordinateSystem,'gcj02');assert.equal(picker().props.longitude,121.2)
  await nodes(page.render(),n=>n?.type==='form')[0].props.onSubmit({preventDefault(){}})
  assert.equal(sent.coordinateSystem,'gcj02');assert.equal(picker().props.coordinateSystem,'wgs84');assert.equal(picker().props.longitude,121.1)
  assert.equal(findButton(page.render,'生成 / 更新签到码').props.disabled,false)
  await findButton(page.render,'生成 / 更新签到码').props.onClick()
  assert.equal(nodes(page.render(),n=>n?.type==='img').length,1)
  await page.refresh();assert.equal(nodes(page.render(),n=>n?.type==='img').length,1)
  row={...row,place_name:'后台再次改地点'};await page.refresh()
  assert.equal(nodes(page.render(),n=>n?.type==='img').length,0)
})

test('签到保存期间切换活动不会用旧响应清除新草稿，权限消失后移除旧表单',async()=>{
  let finish,rows=[{id:1,title:'甲',status:'approved',check_in_start:1000,check_in_end:2000,latitude:31,longitude:121},{id:2,title:'乙',status:'approved',check_in_start:3000,check_in_end:4000,latitude:32,longitude:122}]
  globalThis.fetch=async(path,options)=>{
    if(options?.method==='PUT'){await new Promise(resolve=>{finish=resolve});return reply({})}
    return reply(rows)
  }
  const page=await view(CheckIns,'test',true)
  try{
    const saving=nodes(page.render(),n=>n?.type==='form')[0].props.onSubmit({preventDefault(){}})
    assert.equal(nodes(page.render(),n=>n?.type===AmapPicker)[0].props.disabled,true)
    await page.router.replace('/test?activityId=2');await nextTick()
    finish();await saving
    assert.equal(nodes(page.render(),n=>n?.type===AmapPicker)[0].props.longitude,122)
    assert.doesNotMatch(text(page.render()),/签到时间与地点已保存/)
    rows=[];await page.refresh()
    assert.equal(nodes(page.render(),n=>n?.type==='form').length,0)
  }finally{page.dispose()}
})


test('检索配置共用保存流程仍保持数值、开关和独立密钥，失败不重置表单',async()=>{
  const values={embeddingBaseUrl:'https://example.com/v1',embeddingModel:'embedding',embeddingKey:'',rerankUrl:'https://example.com/rerank',rerankModel:'rerank',rerankKey:'',candidateCount:'24',finalCount:'6',minRerankScore:'0.3'}
  let fail=true, resets=0, sent, writes=[]
  globalThis.FormData=class{get(key){return values[key]}has(key){return ['enabled','clearRerankKey'].includes(key)}}
  globalThis.fetch=async(path,options)=>{
    if(options?.method==='PUT'){
      writes.push(path);sent=JSON.parse(options.body)
      if(fail)return new Response(JSON.stringify({code:422,msg:'请检查配置'}),{status:422})
    }
    return reply(path==='/api/model-settings'?{baseUrl:'https://example.com/v1',modelName:'chat'}:{enabled:true,...values})
  }
  const page=await view(Knowledge,'model-settings');await page.refresh()
  nodes(page.render(),n=>n?.type==='button'&&text(n).startsWith('知识检索'))[0].props.onClick()
  const submit=()=>nodes(page.render(),n=>n?.type==='form')[1].props.onSubmit({preventDefault(){},currentTarget:{reset(){resets++}}})
  await submit();assert.equal(resets,0);assert.match(text(page.render()),/请检查配置/)
  assert.deepEqual(sent,{...values,candidateCount:24,finalCount:6,minRerankScore:0.3,enabled:true,clearEmbeddingKey:false,clearRerankKey:true})
  fail=false;await submit();assert.equal(resets,1);assert.deepEqual(writes,['/api/retrieval-settings','/api/retrieval-settings'])
  assert.match(text(page.render()),/知识检索配置已保存/)
})

test('收集、面试及入册页面各自保留现役流程，独立审阅路由不再混入旧表单',async()=>{
  const applications=[{id:1,display_name:'待面试甲',contact:'demo',status:'applied',answers_json:'{}',department_id:1,department_name:'技术',department_names:['技术','运营'],department_ids:[1,2],qualified_department_ids:[1]},
    {id:2,display_name:'已面试乙',contact:'demo',status:'interviewed',answers_json:'{}',department_id:1},
    {id:3,display_name:'已录取丙',contact:'demo',status:'accepted',answers_json:'{}',department_id:1}]
  const reads=[]
  globalThis.fetch=async(path)=>{reads.push(path);return reply(path==='/api/applications'?applications:path==='/api/departments'?[{id:1,name:'技术'}]:[])}
  const collection=await view(Membership,'recruitment');await collection.refresh()
  assert.equal(nodes(collection.render(),n=>n?.props?.name==='fields').length,1)
  assert.match(text(collection.render()),/技术、运营/);assert.match(text(collection.render()),/批量下载简历 ZIP/)
  const interview=await view(Membership,'recruitment-interviews');await interview.refresh()
  assert.doesNotMatch(text(interview.render()),/标记已面试|批量录取/);assert.match(text(interview.render()),/处理录用/)
  assert.doesNotMatch(text(interview.render()),/已面试乙/)
  assert.equal(nodes(interview.render(),n=>n?.props?.name==='fields').length,0)
  const todo=await view(Membership,'recruitment-todos');await todo.refresh()
  assert.match(text(todo.render()),/已录取丙/);assert.doesNotMatch(text(todo.render()),/待面试甲|已面试乙/)
  assert.match(text(todo.render()),/办理入册/)
  findButton(todo.render,'办理入册').props.onClick()
  assert.match(text(nodes(todo.render(),n=>n?.type?.name==='ElDialog')[0].children.default()),/确认入册/)
  assert.ok(!reads.some(path=>path.includes('recruitment-reviews')))
})

test('人员录用针对个人选择录取或未录取，失败保留选择且终态仅查看',async()=>{
  const applications=[{id:11,display_name:'候选甲',status:'applied',answers_json:'{}',department_id:1,qualified_department_ids:[1]},{id:12,display_name:'候选乙',status:'interviewed',answers_json:'{}',department_id:1,qualified_department_ids:[1]}]
  let fail=true
  const writes=[]
  globalThis.fetch=async(path,options={})=>{
    if(options.method==='PUT'){const body=JSON.parse(options.body);writes.push({path,body});if(fail)return new Response(JSON.stringify({code:409,msg:'报名状态已变化'}),{status:409});Object.assign(applications.find(item=>path.endsWith('/'+item.id)),{status:body.status,interview_note:body.interviewNote});return reply(null)}
    return reply(path==='/api/applications'?applications:path==='/api/departments'?[{id:1,name:'技术'}]:[])
  }
  const page=await view(Membership,'recruitment-interviews');await page.refresh()
  assert.equal(nodes(page.render(),n=>n?.type==='tbody')[0].children.length,2)
  findButton(page.render,'处理录用').props.onClick()
  const content=()=>nodes(page.render(),n=>n?.type?.name==='ElDialog')[0].children.default()
  const select=()=>nodes(content(),n=>n?.type==='select')[0]
  assert.deepEqual(select().children.map(n=>n.props.value),['','accepted','rejected'])
  select().props.onChange({target:{value:'accepted'}})
  nodes(content(),n=>n?.type==='textarea')[0].props.onInput({target:{value:'核实经历后录取'}})
  const submit=()=>nodes(content(),n=>n?.type==='form')[0].props.onSubmit({preventDefault(){}})
  await submit();await new Promise(resolve=>setImmediate(resolve))
  assert.match(text(content()),/报名状态已变化/);assert.equal(select().props.value,'accepted')
  fail=false;await submit();await new Promise(resolve=>setImmediate(resolve))
  assert.equal(nodes(page.render(),n=>n?.type?.name==='ElDialog')[0].props.modelValue,false)
  assert.deepEqual(writes[1],{path:'/api/applications/11',body:{status:'accepted',interviewNote:'核实经历后录取'}})
  findButton(page.render,'查看详情').props.onClick()
  assert.equal(nodes(content(),n=>n?.type==='form').length,0);assert.match(text(content()),/已进入入册待办/)
  nodes(page.render(),n=>n?.type?.name==='ElDialog')[0].props['onUpdate:modelValue'](false)
  findButton(page.render,'处理录用').props.onClick();select().props.onChange({target:{value:'rejected'}})
  await submit();await new Promise(resolve=>setImmediate(resolve))
  assert.equal(writes.at(-1).path,'/api/applications/12');assert.equal(writes.at(-1).body.status,'rejected')
})


test('报销审核按行进入详情，失败保留表单、驳回必填且成功关闭并刷新',async()=>{
  const item={id:8,member_id:2,purpose:'测试报销',amount_cents:10000,status:'pending',can_review:true,display_name:'申请人',files:[]}
  let fail=true,writes=0,values={status:'rejected',reason:''}
  globalThis.FormData=class{get(key){return values[key]}*[Symbol.iterator](){yield*Object.entries(values)}}
  globalThis.fetch=async(path,options)=>{
    if(options?.method==='PUT'){writes++;if(fail)return new Response(JSON.stringify({code:409,msg:'单据已变化'}),{status:409});item.status='approved';item.can_review=false;return reply(null)}
    return reply(path==='/api/reimbursements'?[item]:{canReview:true})
  }
  const page=await view(Reimbursements,'reimbursement-review');await page.refresh()
  assert.equal(nodes(page.render(),n=>n?.type==='article').length,0)
  findButton(page.render,'查看 / 审核').props.onClick()
  const body=()=>nodes(page.render(),n=>n?.type?.name==='ElDialog')[0]?.children.default()
  const submit=async()=>{nodes(body(),n=>n?.type==='form')[0].props.onSubmit({preventDefault(){},currentTarget:{reset(){}}});await new Promise(resolve=>setImmediate(resolve))}
  await submit();assert.equal(writes,0);assert.match(text(page.render()),/驳回必须填写/)
  values={status:'approved',reason:'凭证已核实'};await submit();assert.equal(writes,1);assert.ok(body());assert.match(text(page.render()),/单据已变化/)
  fail=false;await submit();assert.equal(writes,2);assert.equal(body(),undefined);assert.match(text(page.render()),/审核结果已保存/)
})


test('入册详情按人保留草稿、失败不关闭且只提交所选人的合格部门',async()=>{
  const applications=[{id:31,display_name:'候选甲',status:'accepted',answers_json:'{}',department_id:1,screened_department_ids:'[2]',college:'信息学院',major:'软件工程'},
    {id:32,display_name:'候选乙',status:'accepted',answers_json:'{}',department_id:1,screened_department_ids:'[1]'}]
  const writes=[];let fail=true
  globalThis.fetch=async(path,options={})=>{
    if(options.method==='POST'){
      writes.push({path,body:JSON.parse(options.body)})
      if(fail)return new Response(JSON.stringify({code:409,msg:'请核对部门'}),{status:409})
      applications[0].member_id=99;return reply(null)
    }
    return reply(path==='/api/applications'?applications:path==='/api/departments'?[{id:1,name:'宣传部'},{id:2,name:'技术部'}]:[])
  }
  const page=await view(Membership,'recruitment-todos');await page.refresh()
  const dialog=()=>nodes(page.render(),n=>n?.type?.name==='ElDialog')[0]
  const content=()=>dialog().children.default()
  const input=name=>nodes(content(),n=>n?.props?.name===name)[0]
  findButton(page.render,'办理入册').props.onClick()
  assert.deepEqual(input('departmentId').children.map(n=>n.props.value),['','2'])
  assert.equal(input('college').props.value,'信息学院')
  input('rosterId').props.onInput({target:{value:'00031'}})
  input('duty').props.onInput({target:{value:'开发'}})
  dialog().props['onUpdate:modelValue'](false)
  nodes(page.render(),n=>n?.type==='button'&&text(n)==='办理入册')[1].props.onClick()
  assert.equal(input('rosterId').props.value,'')
  dialog().props['onUpdate:modelValue'](false)
  findButton(page.render,'办理入册').props.onClick()
  assert.equal(input('rosterId').props.value,'00031')
  const submit=()=>nodes(content(),n=>n?.type==='form')[0].props.onSubmit({preventDefault(){}})
  submit();await new Promise(resolve=>setImmediate(resolve))
  assert.equal(dialog().props.modelValue,true);assert.match(text(content()),/请核对部门/)
  assert.equal(input('rosterId').props.value,'00031')
  fail=false;submit();await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(writes.at(-1),{path:'/api/applications/31/members',body:{rosterId:'00031',college:'信息学院',major:'软件工程',duty:'开发',departmentId:2,displayName:'候选甲'}})
  assert.equal(dialog().props.modelValue,false)
  assert.equal(nodes(page.render(),n=>n?.type==='tbody')[0].children.length,1)
})

test('招新设置分类和预览切换保留独立草稿，其他配置保存不覆盖草稿',async()=>{
  const source={settings:{headline:'原始标题',subtitle:'介绍',theme:'violet',departmentStyle:'cards',teamStyle:'carousel',activityStyle:'cards'},departments:[{id:1,name:'技术部',introduction:'技术介绍',highlights:'作品',style:'inherit',published:true},{id:2,name:'宣传部',introduction:'宣传介绍',highlights:'摄影',style:'inherit',published:true}],albums:[],activities:[]}
  const writes=[];let fail=true
  globalThis.fetch=async(path,options={})=>{
    if(options.method==='PUT'){
      writes.push({path,body:JSON.parse(options.body)})
      if(fail)return new Response(JSON.stringify({code:409,msg:'保存冲突'}),{status:409})
      if(path.endsWith('/1'))Object.assign(source.departments[0],JSON.parse(options.body))
      return reply(null)
    }
    return reply(source)
  }
  const page=await view(RecruitmentSettings,'recruitment-settings');await page.refresh()
  const fields=()=>nodes(page.render(),n=>n?.props?.name==='headline')[0]
  fields().props.onInput({target:{value:'未保存标题'}})
  findButton(page.render,'部门介绍').props.onClick();findButton(page.render,'整体样式').props.onClick()
  assert.equal(fields().props.value,'未保存标题')
  findButton(page.render,'展开样式预览').props.onClick();assert.equal(fields().props.value,'未保存标题')
  const departmentForms=()=>nodes(page.render(),n=>n?.type==='form'&&nodes(n,v=>v?.props?.name==='introduction').length)
  nodes(departmentForms()[0],n=>n?.props?.name==='introduction')[0].props.onInput({target:{value:'部门草稿'}})
  nodes(departmentForms()[1],n=>n?.props?.name==='introduction')[0].props.onInput({target:{value:'另一个部门草稿'}})
  const values=new Map([['introduction','部门草稿'],['highlights','作品'],['style','inherit'],['published','on']])
  globalThis.FormData=class{constructor(){return values}}
  const submit=()=>departmentForms()[0].props.onSubmit({preventDefault(){},currentTarget:{reset(){}}})
  submit();await new Promise(resolve=>setImmediate(resolve))
  assert.match(text(page.render()),/保存冲突/)
  assert.equal(nodes(departmentForms()[0],n=>n?.props?.name==='introduction')[0].props.value,'部门草稿')
  fail=false;submit();await new Promise(resolve=>setImmediate(resolve))
  assert.equal(fields().props.value,'未保存标题')
  assert.equal(nodes(departmentForms()[1],n=>n?.props?.name==='introduction')[0].props.value,'另一个部门草稿')
  assert.equal(writes.at(-1).path,'/api/recruitment-departments/1')
})
