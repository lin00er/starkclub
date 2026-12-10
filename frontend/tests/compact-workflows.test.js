import {createPinia,setActivePinia} from 'pinia'
import assert from 'node:assert/strict'
import {test,afterEach}from'node:test'
import {createSSRApp,h,provide,createRenderer,nextTick,reactive}from'vue'
import {renderToString}from'@vue/server-renderer'
import {createRouter,createMemoryHistory,RouterView}from'vue-router'
import {pageRefreshKey}from'../src/components/page-refresh.js'
import Plans from'../src/views/activity-plans.js'
import Permissions from'../src/views/permissions.js'
import Returns from'../src/views/loan-returns.js'
import ReturnHistory from'../src/views/loan-return-history.js'
import Documents from'../src/views/documents.js'
import Chart from'../src/components/data-bars.js'
import ResumeReview from'../src/views/resume-review.js'
import ResumeScreening from'../src/components/resume-screening.js'
import AmapPicker from'../src/components/amap-picker.js'
import {canOpen,pages}from'../src/router/pages.js'
import Work,{localTime}from'../src/views/work.js'
import Organization from'../src/views/organization.js'

const originalFetch=globalThis.fetch,originalWindow=globalThis.window
afterEach(()=>{globalThis.fetch=originalFetch;globalThis.window=originalWindow})
const reply=data=>new Response(JSON.stringify({code:0,data}))
function find(node,predicate){if(predicate(node))return node;for(const child of Array.isArray(node)?node:Array.isArray(node?.children)?node.children:[]){const value=find(child,predicate);if(value)return value}}
async function renderPage(component,mode){
  let render,refresh
  const wrapper={...component,setup(props,context){render=component.setup(props,context);return render}}
  const router=createRouter({history:createMemoryHistory(),routes:[{path:'/:path(.*)*',name:mode,component:wrapper,props:{mode,account:{id:1,role:'president'}}}]})
  await router.push('/test')
  await renderToString(createSSRApp({setup(){provide(pageRefreshKey,callback=>{refresh=callback});return()=>h(RouterView)}}).use(router))
  const result=()=>render();result.refresh=()=>refresh();result.router=router;return result
}

test('策划案上传无跨页按钮，批注先选版本再进入原格式和AI审阅页面',async()=>{
  const activity={id:1,title:'测试活动',department_name:'宣传部'}
  const version={id:3,version_number:1,author_name:'甲',name:'计划.txt',approval_status:'pending',open_comments:1,can_delete:true,can_review:true}
  globalThis.fetch=async path=>reply(path==='/api/activity-plans'?[activity]:path.endsWith('/plan-versions')?[version]:{...version,comments:[],text_content:'策划正文'})
  const upload=await renderPage(Plans,'activity-plan-upload');await upload.refresh()
  assert.ok(find(upload(),node=>node?.props?.name==='file'));assert.equal(find(upload(),node=>node?.type==='a'),undefined)
  const render=await renderPage(Plans,'activity-plan-review');await render.refresh()
  assert.equal(find(render(),node=>node?.type==='iframe'),undefined)
  assert.equal(find(render(),node=>node?.type==='a'),undefined)
  await find(render(),node=>node?.type==='button'&&node.children==='V1 · 最新').props.onClick()
  assert.equal(render.router.currentRoute.value.query.versionId,'3')
  assert.ok(find(render(),node=>node?.type==='iframe'));assert.ok(find(render(),node=>node?.props?.class==='plan-review-sidebar'))
  assert.ok(find(render(),node=>node?.type==='details'&&node.props?.class==='version-delete'))
  assert.equal(find(render(),node=>node?.props?.class==='plan-document'),undefined)
  assert.equal(find(render(),node=>node?.children==='策划案文字预览'),undefined)
  await find(render(),node=>node?.type==='button'&&node.children==='返回版本选择').props.onClick()
  assert.equal(find(render(),node=>node?.type==='iframe'),undefined)
})

test('策划案审阅页签保留人工草稿和原件，AI建议填入后展开批注', async () => {
  const activity = { id: 1, title: '合成活动', department_name: '宣传部' }
  const version = { id: 3, version_number: 1, author_name: '甲', name: '计划.txt', approval_status: 'pending', can_review: true, comments: [], text_content: '策划正文',
    ai_review: { report: '## 总体建议\n建议补充预算。\n### 1. 预算缺失\n**原文依据**\n> 策划正文\n**修改建议**\n列出费用明细。', model_name: '演示模型', create_time: '2026-12-09' } }
  globalThis.fetch = async path => reply(path === '/api/activity-plans' ? [activity] : path.endsWith('/plan-versions') ? [version] : version)
  globalThis.window = { confirm: () => true }
  const render = await renderPage(Plans, 'activity-plan-review'); await render.refresh()
  await find(render(), node => node?.type === 'button' && node.children === 'V1 · 最新').props.onClick()
  const original = find(render(), node => node?.type === 'iframe').props.src
  const tab = text => find(render(), node => node?.type === 'button' && node.children === text)
  assert.equal(tab('AI建议').props['aria-pressed'], true)
  await find(render(), node => node?.children === '将建议填入意见草稿').props.onClick()
  assert.equal(tab('批注（0）').props['aria-pressed'], true)
  const commentForm = find(render(), node => node?.props?.class === 'plan-new-comment')
  find(commentForm, node => node?.props?.name === 'content').props.onInput({ target: { value: '人工核对后的意见草稿' } })
  tab('人工审核').props.onClick()
  assert.ok(find(render(), node => node?.props?.class === 'plan-decision-form'))
  tab('AI建议').props.onClick()
  tab('批注（0）').props.onClick()
  assert.equal(find(find(render(), node => node?.props?.class === 'plan-new-comment'), node => node?.props?.name === 'content').props.value, '人工核对后的意见草稿')
  assert.equal(find(render(), node => node?.type === 'iframe').props.src, original)
  assert.ok(find(render(), node => node?.props?.class === 'plan-ai-report'))
})

test('权限默认部门卡片，分类可展开并将同一权限一次授予多位同学',async()=>{
  const data={members:[{id:2,display_name:'甲',role:'member',department_id:1,department_name:'宣传部',grants:[],revision:0},{id:3,display_name:'乙',role:'member',department_id:1,department_name:'宣传部',grants:[],revision:0}],catalog:[{code:'members.read',label:'成员查看',group:'成员',dependencies:[],globalOnly:false}],locked:[]}
  let payload
  globalThis.window={confirm:()=>true}
  globalThis.fetch=async(path,options)=>{if(options?.method==='POST'){assert.equal(path,'/api/permission-batches');payload=JSON.parse(options.body);return reply({count:2,message:'保存成功'})}return reply(data)}
  const render=await renderPage(Permissions,'permissions');await render.refresh()
  assert.equal(find(render(),node=>node?.props?.class==='permission-options-scroll'),undefined)
  find(render(),node=>node?.type==='button'&&String(node.props?.class).includes('permission-department-card')).props.onClick()
  const selector=find(render(),node=>node?.type==='input'&&node.props?.type==='checkbox')
  selector.props.onChange({target:{checked:true}})
  find(render(),node=>node?.props?.name==='batchCode').props.onChange()
  find(render(),node=>node?.type==='input'&&node.props?.maxlength===1000).props.onInput({target:{value:'安排成员查看'}})
  await find(render(),node=>node?.type==='button'&&node.children==='确认授予 2 位同学').props.onClick()
  assert.deepEqual(payload.targets,[{memberId:2,revision:0},{memberId:3,revision:0}])
  assert.deepEqual(payload.grant,{code:'members.read',scope:'department'})
  assert.equal(payload.confirmed,true)
})

test('归还审批保留紧凑统计与数量图及批量审批',async()=>{
  const render=await renderPage(Returns,'loan-return-approvals')
  assert.ok(find(render(),node=>node?.props?.['aria-label']==='归还审批统计'))
  assert.ok(find(render(),node=>node?.props?.title==='部门待审归还数量'))
  assert.ok(find(render(),node=>node?.type==='button'&&node.children==='批量通过归还'))
  assert.equal(find(render(),node=>node?.props?.href==='#/inventory/return-history'),undefined)
})

test('归还申请仅列出本人借用记录，即使他人记录错误标记可归还也不可勾选',async()=>{
  const loans=[{id:1,member_id:1,status:'approved',can_return:true,resource_name:'本人相机',quantity:1,department_id:1},{id:2,member_id:2,status:'approved',can_return:true,resource_name:'他人音箱',quantity:1,department_id:1}]
  globalThis.fetch=async path=>reply(path==='/api/loans'?loans:[])
  const render=await renderPage(Returns,'loan-return-request');await render.refresh()
  assert.equal(find(render(),node=>node?.type==='tbody').children.length,1)
  const row=find(render(),node=>node?.type==='tbody').children[0]
  assert.ok(find(row,node=>node?.children==='本人相机 × 1'))
  assert.equal(find(render(),node=>node?.children==='他人音箱 × 1'),undefined)
})

test('简历审阅只有要求、分组和人工审阅，不再请求历史对话',async()=>{
  const paths=[]
  globalThis.fetch=async path=>{paths.push(path);return reply(path==='/api/recruitment-reviews/current'?{configured:true}:[])}
  const render=await renderPage(ResumeReview,'recruitment-review');await render.refresh()
  const tabs=find(render(),node=>node?.props?.['aria-label']==='简历审阅流程')
  assert.deepEqual(tabs.children.map(node=>node.children),['审阅要求','AI审阅','人工审阅'])
  assert.equal(find(render(),node=>node?.props?.class==='resume-chat-composer'),undefined)
  assert.ok(!paths.some(path=>path.includes('review-sessions')))
})

test('没有模型仍可人工核对原文与要求，人工区没有历史补部门入口',async()=>{
  const candidates=[{id:4,display_name:'甲',department_ids:[1],department_names:['宣传部'],status:'applied'},{id:5,display_name:'旧报名',department_ids:[],status:'applied'}]
  globalThis.fetch=async path=>reply(path==='/api/recruitment-screenings'?[{applicationId:4,name:'甲',departmentId:1,departmentName:'宣传部',status:'applied',evidence:[]}]:path.endsWith('/resume-extraction')?{warning:'OCR请核对原件',segments:[{source:'第1页',method:'ocr',text:'摄影作品'}],requirements:[{id:1,requirements:'提供摄影作品'}]}:[])
  const component={setup:()=>ResumeScreening.setup({applications:candidates,configured:false,mode:'human'},{emit:()=>{}})}
  const render=await renderPage(component,'recruitment-review');await new Promise(resolve=>setImmediate(resolve))
  assert.equal(find(render(),node=>node?.props?.class==='screening-legacy'),undefined)
  await find(render(),node=>node?.type==='button'&&node.children==='人工审阅').props.onClick()
  const contents=find(render(),node=>node?.props?.class==='screening-detail-dialog').children.default()
  assert.ok(find(contents,node=>node?.children==='摄影作品'))
  assert.ok(find(contents,node=>node?.children==='提供摄影作品'))
})

test('所选简历直接交给部门要求分析，失败保留勾选供重试',async()=>{
  const sent=[],candidate={id:4,display_name:'甲',department_ids:[1],department_names:['宣传部'],status:'applied'}
  globalThis.fetch=async(path,options={})=>{
    if(path==='/api/recruitment-screening-batches'){sent.push(JSON.parse(options.body));return new Response(JSON.stringify({code:502,msg:'请重试'}),{status:502})}
    return reply(path==='/api/recruitment-screenings'?[{applicationId:4,name:'甲',departmentId:1,departmentName:'宣传部',status:'applied',evidence:[]}]:[])
  }
  const component={setup:()=>ResumeScreening.setup({applications:[candidate],configured:true,mode:'grouping'},{emit:()=>{}})}
  const render=await renderPage(component,'recruitment-review');await new Promise(resolve=>setImmediate(resolve))
  find(render(),node=>node?.props?.['aria-label']==='选择 甲').props.onChange({target:{checked:true}})
  const button=()=>find(render(),node=>node?.type==='button'&&node.children==='按部门要求分析所选简历')
  await button().props.onClick();assert.deepEqual(sent,[{departmentId:1,applicationIds:[4]}])
  assert.equal(find(render(),node=>node?.props?.['aria-label']==='选择 甲').props.checked,true)
  assert.equal(button().props.disabled,false)
  assert.ok(find(render(),node=>node?.props?.role==='alert'&&node.children==='请重试'))
})

test('简历按部门三类展示，AI建议不放行，人工确认带证据依据和版本',async()=>{
  const candidates=[1,2,3].map(id=>({id,display_name:'候选'+id,department_ids:[1],department_names:['宣传部']}))
  const records=candidates.map((item,index)=>({applicationId:item.id,name:item.display_name,departmentId:1,departmentName:'宣传部',status:'applied',aiStatus:['qualified','pending','unqualified'][index],humanStatus:null,evidence:[{requirement:'摄影作品',quote:'参与摄影',source:'正文',outcome:'supported',reason:'有作品经历'}],revision:2,materialHash:'a'.repeat(64)}))
  records[0].evidence[0].traceStatus='verified';records[0].evidence[0].kind='required'
  records[0].assessment={required:{total:1,matched:1,traceable:1},preferred:{total:1,matched:0,traceable:0}}
  const writes=[];let confirmed=false,updated=0
  globalThis.window={confirm:()=>confirmed}
  globalThis.fetch=async(path,options={})=>{
    if(options.method==='PUT'){writes.push([path,JSON.parse(options.body)]);return reply(records)}
    if(path==='/api/recruitment-screenings')return reply(records)
    if(path==='/api/departments')return reply([{id:1,name:'宣传部'}])
    if(path.endsWith('/resume-extraction'))return reply({segments:[{source:'正文',text:'参与摄影'}],requirements:[{id:1,requirements:'摄影作品'}]})
    return reply([])
  }
  const component={setup:()=>ResumeScreening.setup({applications:candidates,configured:true,mode:'human'},{emit:()=>{updated++}})}
  const render=await renderPage(component,'recruitment-review');await new Promise(resolve=>setImmediate(resolve))
  const buttons=find(render(),node=>node?.props?.['aria-label']==='人工审阅分组').children
  assert.deepEqual(buttons.map(button=>button.children),['合格 · 0','待审 / 待判 · 3','不合格 · 0'])
  buttons[1].props.onClick()
  assert.equal(find(render(),node=>node?.type==='tbody').children.length,3)
  assert.equal(find(render(),node=>node?.children==='按部门要求分析所选简历'),undefined)
  await find(render(),node=>node?.type==='button'&&node.children==='人工审阅').props.onClick()
  const dialog=()=>find(render(),node=>node?.props?.class==='screening-detail-dialog')
  assert.ok(find(dialog().children.default(),node=>node?.children==='参与摄影'))
  assert.ok(find(dialog().children.default(),node=>node?.children==='必备匹配 1 / 1'))
  await find(dialog().children.default(),node=>node?.children==='回溯原文').props.onClick()
  assert.ok(find(dialog().children.default(),node=>node?.type==='mark'&&node.children==='参与摄影'))
  const footer=()=>dialog().children.footer()
  find(footer(),node=>node?.type==='select').props.onChange({target:{value:'qualified'}})
  find(footer(),node=>node?.props?.['aria-label']==='复核原因').props.onChange({target:{value:'supplement'}})
  find(footer(),node=>node?.type==='textarea').props.onInput({target:{value:'人工看过摄影作品并核实经历'}})
  dialog().props['onUpdate:modelValue'](false)
  await find(render(),node=>node?.type==='button'&&node.children==='人工审阅').props.onClick()
  assert.equal(find(footer(),node=>node?.type==='textarea').props.value,'人工看过摄影作品并核实经历')
  assert.equal(find(footer(),node=>node?.type==='select').props.value,'qualified')
  assert.equal(find(footer(),node=>node?.props?.['aria-label']==='复核原因').props.value,'supplement')
  footer().props.onSubmit({preventDefault(){}});await new Promise(resolve=>setImmediate(resolve));assert.equal(writes.length,0)
  confirmed=true;footer().props.onSubmit({preventDefault(){}});await new Promise(resolve=>setImmediate(resolve))
  assert.equal(writes[0][0],'/api/recruitment-screenings/1/departments/1')
  assert.deepEqual(writes[0][1],{status:'qualified',note:'人工看过摄影作品并核实经历',reason:'supplement',revision:2,materialHash:'a'.repeat(64),confirmed:true})
  assert.equal(updated,1);assert.equal(dialog().props.modelValue,false)
})

test('简历分组仅按AI建议归类，查看依据不能提交人工结论',async()=>{
  const candidates=[{id:1,display_name:'候选甲',department_ids:[1],department_names:['宣传部']}]
  globalThis.fetch=async path=>reply(path==='/api/recruitment-screenings'?[{applicationId:1,name:'候选甲',departmentId:1,departmentName:'宣传部',status:'applied',aiStatus:'qualified',humanStatus:'unqualified',humanNote:'作品归属无法确认',reviewerName:'复核员',reviewedAt:'2026-12-08 13:00:00',evidence:[]}]:path==='/api/departments'?[{id:1,name:'宣传部'}]:{segments:[],requirements:[]})
  const component={setup:()=>ResumeScreening.setup({applications:candidates,configured:true,mode:'grouping'},{emit:()=>{}})}
  const render=await renderPage(component,'recruitment-review');await new Promise(resolve=>setImmediate(resolve))
  const groups=find(render(),node=>node?.props?.['aria-label']==='AI审阅分组').children
  assert.deepEqual(groups.map(button=>button.children),['合格 · 1','待判 · 0','不合格 · 0'])
  groups[0].props.onClick();await find(render(),node=>node?.children==='查看分组依据').props.onClick()
  assert.ok(find(render(),node=>node?.children==='最终结论：不合格'))
  assert.ok(find(render(),node=>node?.children==='人工已调整AI建议，以人工复核结果为准'))
  assert.ok(find(render(),node=>node?.children==='人工依据：作品归属无法确认'))
  const dialog=find(render(),node=>node?.props?.class==='screening-detail-dialog')
  assert.equal(dialog.children.footer(),null)
  assert.ok(find(render(),node=>node?.children==='按部门要求分析所选简历'))
})

test('活动起止时间只显示到分钟，日期时间输入也按分钟选择',async()=>{
  assert.match(localTime(Date.UTC(2026,10,30,3,4,59)/1000),/2026\/11\/30 11:04/)
  assert.doesNotMatch(localTime(Date.UTC(2026,10,30,3,4,59)/1000),/:59/)
  const render=await renderPage(Work,'activity-create')
  for(const name of ['startAt','endAt'])assert.equal(find(render(),node=>node?.props?.name===name).props.step,60)
})

// 真实组件在内存宿主挂载，以替身地图验证点击、定位与坐标系，不访问供应商或真实位置。
function memoryRenderer(){
  const node=(type,text='')=>({type,text,children:[],props:{},parent:null})
  return createRenderer({createElement:type=>node(type),createText:text=>node('text',text),createComment:text=>node('comment',text),setText:(n,text)=>{n.text=text},setElementText:(n,text)=>{n.text=text;n.children=[]},patchProp:(n,key,_,value)=>{n.props[key]=value},insert(n,parent){parent.children.push(n);n.parent=parent},remove(n){if(n.parent)n.parent.children.splice(n.parent.children.indexOf(n),1)},parentNode:n=>n.parent,nextSibling:()=>null})
}

test('地图显示已存地点，点击或定位时更新标记围栏并输出GCJ02',async()=>{
  let render,events={},points=[],radius
  const position=(lng,lat)=>({getLng:()=>lng,getLat:()=>lat})
  globalThis.window={AMap:{
    Map:class{on(event,fn){events[event]=fn}add(){}remove(){}setCenter(point){points.push(point)}destroy(){}},
    Marker:class{},Circle:class{constructor(options){radius=options.radius}},plugin(_,callback){callback()},
    convertFrom([lng,lat],_,callback){callback('complete',{locations:[position(lng+.006,lat+.001)]})},
    Geolocation:class{getCurrentPosition(callback){callback('complete',{position:position(121.5,31.2),formattedAddress:'模拟定位点'})}},
  }}
  globalThis.fetch=async()=>reply({configured:true,webKey:'test-key'})
  const wrapper={...AmapPicker,setup(props,context){render=AmapPicker.setup(props,context);return render}}
  const selections=[],app=memoryRenderer().createApp({render:()=>h(wrapper,{latitude:31,longitude:121,coordinateSystem:'wgs84',radiusMeters:500,onSelect:value=>selections.push(value)})})
  app.mount({children:[]});await new Promise(resolve=>setImmediate(resolve));await nextTick()
  try{
    assert.deepEqual(points[0],[121.006,31.001])
    events.click({lnglat:position(120,30)})
    assert.equal(selections[0].coordinateSystem,'gcj02');assert.equal(radius,500)
    await find(render(),node=>node?.type==='button'&&node.children==='定位到我的位置').props.onClick()
    assert.deepEqual(points.at(-1),[121.5,31.2]);assert.equal(selections.at(-1).placeName,'模拟定位点')
  }finally{app.unmount()}
})

test('地图旧坐标转换和定位响应不会覆盖后来点击，保存中禁止选点',async()=>{
  let render,events={},conversions=[],locationCallback,points=[]
  const position=(lng,lat)=>({getLng:()=>lng,getLat:()=>lat})
  globalThis.window={AMap:{
    Map:class{on(event,fn){events[event]=fn}add(){}remove(){}setCenter(point){points.push(point)}destroy(){}},
    Marker:class{},Circle:class{},plugin(_,callback){callback()},
    convertFrom(_,__,callback){conversions.push(callback)},
    Geolocation:class{getCurrentPosition(callback){locationCallback=callback}},
  }}
  globalThis.fetch=async()=>reply({configured:true,webKey:'test-key'})
  const props=reactive({latitude:31,longitude:121,coordinateSystem:'wgs84',radiusMeters:500,disabled:false})
  const wrapper={...AmapPicker,setup(value,context){render=AmapPicker.setup(value,context);return render}}
  const selections=[],app=memoryRenderer().createApp({render:()=>h(wrapper,{...props,onSelect:value=>selections.push(value)})})
  app.mount({children:[]});await new Promise(resolve=>setImmediate(resolve));await nextTick()
  try{
    const locating=find(render(),node=>node?.type==='button'&&node.children==='定位到我的位置').props.onClick()
    events.click({lnglat:position(120,30)})
    conversions[0]('complete',{locations:[position(119,29)]})
    locationCallback('complete',{position:position(118,28)})
    await locating
    assert.deepEqual(points.at(-1),[120,30]);assert.equal(selections.length,1)
    props.disabled=true;await nextTick();events.click({lnglat:position(117,27)})
    assert.deepEqual(points.at(-1),[120,30]);assert.equal(selections.length,1)
  }finally{app.unmount()}
})


test('归还申请移除大屏但保留勾选与提交，归还情况只有数字和明细',async()=>{
  const loan={id:1,member_id:1,status:'approved',can_return:true,resource_name:'相机',quantity:2,department_id:1,department_name:'技术部',display_name:'甲'}
  const record={...loan,id:8,loan_id:1,status:'pending',note:'已核对',files:[]}
  globalThis.fetch=async path=>reply(path==='/api/loans'?[loan]:[record])
  const apply=await renderPage(Returns,'loan-returns');await apply.refresh()
  assert.equal(find(apply(),node=>node?.type===Chart),undefined)
  assert.equal(find(apply(),node=>node?.props?.class==='metrics'),undefined)
  const checkbox=find(apply(),node=>node?.type==='input'&&node.props?.['aria-label']==='选择相机')
  checkbox.props.onChange({target:{checked:true}});assert.equal(checkbox.props.disabled,false)
  assert.ok(find(apply(),node=>node?.type==='button'&&node.children==='提交批量归还申请'))
  const history=await renderPage(ReturnHistory,'loan-return-history');await history.refresh()
  assert.equal(find(history(),node=>node?.type===Chart),undefined)
  assert.ok(find(history(),node=>node?.props?.class==='metrics'))
  assert.ok(find(history(),node=>node?.type==='tbody'))
})

test('文件审批删除目录说明标题但保留类别目录及文件审批',async()=>{
  const item={id:1,name:'文件.txt',category:'会议记录',folder_id:null,can_review:true,approval_status:'pending'}
  globalThis.fetch=async path=>reply(path==='/api/document-submissions'?[item,{...item,id:2,name:'策划案版本.pdf',is_plan_version:true}]:[])
  const render=await renderPage(Documents,'document-approvals');await render.refresh()
  assert.equal(find(render(),node=>node?.children==='按目录查找'),undefined)
  assert.ok(find(render(),node=>node?.type==='label'&&node.children[0]==='目录'))
  assert.equal(find(render(),node=>node?.type==='tbody').children.length,1)
  assert.equal(find(render(),node=>node?.type==='button'&&node.children==='提交文档审批'),undefined)
  find(render(),node=>node?.type==='button'&&node.children==='审核').props.onClick()
  const dialog=find(render(),node=>node?.props?.class==='document-approval-dialog')
  assert.ok(find(dialog.children.default(),node=>node?.type==='button'&&node.children==='提交文档审批'))
})

test('紧凑统计合并其他分类保留合计，完整详情使用全部分类',async()=>{
  let render
  const entries=Array.from({length:9},(_,i)=>({label:'部门'+i,value:i+1}))
  await renderToString(createSSRApp({setup(){render=Chart.setup({title:'部门统计',entries,type:'donut',compact:true});return render}}))
  const markup=await renderToString(createSSRApp({render}))
  assert.match(markup,/其余 6 项/);assert.match(markup,/>45<\/strong>/)
  find(render(),node=>node?.type==='button'&&node.children==='查看完整统计').props.onClick()
  const dialog=find(render(),node=>node?.type?.name==='ElDialog')
  assert.equal(dialog.children.default().props.entries.length,9)
  assert.equal(dialog.children.default().props.compact,undefined)
})


test('文件上传与本人上传记录分开，删除按行核对并保留确认和原接口',async()=>{
  const rows=[{id:1,name:'本人.txt',owner_id:1,category:'会议记录',can_delete:true,approval_status:'approved'}, {id:2,name:'他人.txt',owner_id:2,category:'会议记录',can_delete:true,approval_status:'pending'}]
  let writes=[],confirmed=false
  globalThis.window={confirm:()=>confirmed}
  globalThis.fetch=async(path,options)=>{if(options?.method==='DELETE'){writes.push(path);return reply(null)}return reply(path==='/api/document-submissions'?rows:[])}
  const upload=await renderPage(Documents,'document-upload');await upload.refresh()
  assert.equal(find(upload(),node=>node?.props?.class==='submission-panel compact-dashboard'),undefined)
  const history=await renderPage(Documents,'document-uploads');await history.refresh()
  const historyRows=find(history(),node=>node?.type==='tbody').children
  assert.equal(historyRows.length,1);assert.equal(find(history(),node=>node?.props?.name==='file'),undefined)
  const deleting=await renderPage(Documents,'document-delete');await deleting.refresh()
  assert.equal(find(deleting(),node=>node?.type==='tbody').children.length,2)
  const button=()=>find(deleting(),node=>node?.type==='button'&&node.children==='删除文件')
  button().props.onClick();await new Promise(resolve=>setImmediate(resolve));assert.equal(writes.length,0)
  confirmed=true;button().props.onClick();await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(writes,['/api/documents/1'])
  assert.equal(canOpen(pages.find(page=>page.name==='document-uploads'),{role:'member',permissions:{'documents.read':'department'}}),false)
  assert.equal(canOpen(pages.find(page=>page.name==='document-uploads'),{role:'member',permissions:{'documents.upload':'department'}}),true)
})


test('账号开通按部门筛选待开通成员，已开通和离职人员不进入结果',async()=>{
  setActivePinia(createPinia())
  const members=[{id:1,display_name:'宣传甲',department_id:1,department:'宣传部',role:'member',active:true,has_password_account:false},
    {id:2,display_name:'技术乙',department_id:2,department:'技术部',role:'member',active:true,has_password_account:false},
    {id:3,display_name:'技术已开通',department_id:2,department:'技术部',role:'member',active:true,has_password_account:true}]
  globalThis.fetch=async path=>reply(path==='/api/members'?members:[])
  const render=await renderPage(Organization,'member-accounts');await render.refresh()
  const select=find(render(),node=>node?.type==='label'&&node.children[0]==='先选择部门').children[1]
  select.props.onChange({target:{value:'2'}})
  const rows=find(render(),node=>node?.props?.['aria-label']==='待开通账号成员')
  const markup=await renderToString(createSSRApp({render:()=>rows}))
  assert.match(markup,/技术乙/);assert.doesNotMatch(markup,/宣传甲|技术已开通/)
})

test('文件审核驳回必填，失败保留意见，成功后关闭详情并刷新列表',async()=>{
  const records=[{id:9,name:'活动记录.pdf',category:'会议记录',owner_id:2,owner_name:'测试提交人',department_name:'技术部',can_review:true,approval_status:'pending'}]
  const writes=[];let fail=true
  globalThis.fetch=async(path,options={})=>{
    if(options.method==='PUT'){writes.push(JSON.parse(options.body));if(fail)return new Response(JSON.stringify({code:409,msg:'状态冲突'}),{status:409});records[0].approval_status='rejected';return reply(null)}
    return reply(path==='/api/document-submissions'?records:[])
  }
  const render=await renderPage(Documents,'document-approvals');await render.refresh()
  find(render(),node=>node?.children==='审核').props.onClick()
  const dialog=()=>find(render(),node=>node?.props?.class==='document-approval-dialog')
  const body=()=>dialog().children.default()
  find(body(),node=>node?.type==='select').props.onChange({target:{value:'rejected'}})
  const submit=()=>find(body(),node=>node?.type==='form').props.onSubmit({preventDefault(){}})
  submit();await nextTick();assert.equal(writes.length,0)
  find(body(),node=>node?.type==='textarea').props.onInput({target:{value:'请补充活动日期'}})
  submit();await new Promise(resolve=>setImmediate(resolve))
  assert.equal(find(body(),node=>node?.type==='textarea').props.value,'请补充活动日期')
  assert.ok(find(body(),node=>node?.props?.role==='alert'&&node.children==='状态冲突'))
  fail=false;submit();await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(writes.at(-1),{approved:false,reason:'请补充活动日期'})
  assert.equal(dialog().props.modelValue,false);assert.equal(find(render(),node=>node?.type==='tbody').children.length,0)
})
