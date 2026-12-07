import assert from 'node:assert/strict'
import {test,afterEach} from 'node:test'
import {createSSRApp,h,provide} from 'vue'
import {renderToString} from '@vue/server-renderer'
import {createRouter,createMemoryHistory,RouterView} from 'vue-router'
import {createPinia,setActivePinia} from 'pinia'
import {pageRefreshKey} from '../src/components/page-refresh.js'
import {assistantGreeting,suggestedQuestions} from '../src/components/assistant-prompts.js'
import Assistant from '../src/components/assistant-chat.js'
import {useAssistantChat} from '../src/store/assistant-chat.js'
import Permissions from '../src/views/permissions.js'
import Inventory from '../src/views/inventory.js'
import Resume from '../src/views/resume-review.js'
import Accounts from '../src/views/account-settings.js'
import Login from '../src/views/login.js'
import Organization from '../src/views/organization.js'
import {canOpen,pages} from '../src/router/pages.js'

const originalFetch=globalThis.fetch,originalWindow=globalThis.window,originalFormData=globalThis.FormData
const reply=data=>new Response(JSON.stringify({code:0,data}))
afterEach(()=>{globalThis.fetch=originalFetch;globalThis.window=originalWindow;globalThis.FormData=originalFormData})
function nodes(node,predicate,result=[]){if(predicate(node))result.push(node);for(const child of Array.isArray(node)?node:Array.isArray(node?.children)?node.children:[])nodes(child,predicate,result);return result}
function text(node){return typeof node==='string'?node:Array.isArray(node)?node.map(text).join(''):text(node?.children||[])}
async function mounted(component,mode='test'){
  const pinia=createPinia();setActivePinia(pinia)
  let render,refresh
  const wrapper={...component,setup(props,context){render=component.setup(props,context);return render}}
  const router=createRouter({history:createMemoryHistory(),routes:[{path:'/test',name:mode,component:wrapper,props:{mode,account:{id:1,role:'president'}}}]})
  await router.push('/test')
  await renderToString(createSSRApp({setup(){provide(pageRefreshKey,callback=>{refresh=callback});return()=>h(RouterView)}}).use(pinia).use(router))
  return {render:()=>render(),refresh:()=>refresh?.(),pinia}
}

test('两处助手共享开场白，追问按最近问题和轮次变化并过滤问过的问题',()=>{
  assert.match(assistantGreeting,/我是社栈AI助手/)
  const first=suggestedQuestions([]),second=suggestedQuestions([{role:'user',text:'如何批量借用物资'}]),third=suggestedQuestions([{role:'user',text:'如何批量借用物资'},{role:'user',text:second[0]}])
  assert.notDeepEqual(first,second);assert.notDeepEqual(second,third);assert.ok(!third.includes(second[0]))
  const resume=suggestedQuestions([{role:'user',content:'帮我看一下经历'}],{kind:'resume',candidates:[{display_name:'测试同学'}]})
  assert.match(resume[0],/测试同学/);assert.equal(resume.length,3)
  assert.equal(suggestedQuestions(Array.from({length:30},(_,i)=>({role:'user',text:second[i%3]}))).length,3)
})

test('完整助手轮次侧栏列出所有问题并点击定位指定消息',async()=>{
  const view=await mounted(Assistant)
  const store=useAssistantChat(view.pinia);store.current={id:9,messages:[{id:10,role:'user',text:'第一个问题'},{id:11,role:'assistant',text:'回答一'},{id:12,role:'user',text:'第二个问题'},{id:13,role:'assistant',text:'回答二'}]}
  const tree=view.render();let scrolled
  nodes(tree,node=>node?.type==='article'&&typeof node.props?.ref==='function').forEach((node,index)=>node.props.ref({getBoundingClientRect:()=>({top:200+index*50})}))
  nodes(tree,node=>node?.props?.class==='chat-messages')[0].props.ref.value={scrollTop:100,getBoundingClientRect:()=>({top:120}),scrollTo:options=>{scrolled=options}}
  const round=nodes(tree,node=>node?.type==='aside'&&node.props?.class==='assistant-rounds')[0]
  assert.match(text(round),/第 1 轮.*第 2 轮/)
  nodes(round,node=>node?.type==='button')[0].props.onClick()
  assert.equal(scrolled.top,220);assert.equal(scrolled.behavior,'smooth')
  assert.ok(nodes(view.render(),node=>node?.type==='article'&&String(node.props?.class).includes('round-highlight')).length)
})

test('默认权限编辑按类别设置范围并带版本、原因及二次确认提交',async()=>{
  let saved
  globalThis.window={confirm:()=>true}
  globalThis.fetch=async(path,options)=>{
    if(path==='/api/permissions')return reply({members:[],locked:[],catalog:[{code:'members.read',label:'成员查看',group:'成员',globalOnly:false,dependencies:[]}]})
    if(path==='/api/permission-defaults')return reply({policies:[{department_id:null,revision:3,enabled:1,grants:[{code:'members.read',scope:'department'}]}],departments:[{id:1,name:'宣传部'}]})
    if(options.method==='PUT'){saved=JSON.parse(options.body);return reply({message:'已保存'})}
  }
  const view=await mounted(Permissions);await view.refresh()
  nodes(view.render(),node=>node?.type==='button'&&text(node)==='全员默认')[0].props.onClick()
  let tree=view.render();assert.doesNotMatch(text(tree),/个人自定义 → 部门默认 → 全员默认 → 原角色默认/)
  nodes(tree,node=>node?.type==='select')[0].props.onChange({target:{value:'all'}})
  nodes(tree,node=>node?.type==='input'&&node.props.maxlength===1000)[0].props.onInput({target:{value:'社团统一查看'}})
  await nodes(view.render(),node=>node?.type==='button'&&text(node)==='保存默认权限')[0].props.onClick()
  assert.equal(saved.revision,3);assert.equal(saved.confirmed,true);assert.equal(saved.enabled,true);assert.deepEqual(saved.grants,[{code:'members.read',scope:'all'}])
})

test('批量借用支持添加移除行，地点图不同地点颜色不同且只保留一组筛选',async()=>{
  globalThis.fetch=async path=>reply(path==='/api/inventory'?[{id:1,name:'相机',quantity:5,available:5,location:'活动室'},{id:2,name:'音箱',quantity:3,available:3,location:'仓库'}]:[])
  const request=await mounted(Inventory,'loan-request');await request.refresh()
  assert.ok(nodes(request.render(),node=>node?.type==='fieldset'&&node.props?.class==='loan-request-fields').length)
  assert.equal(nodes(request.render(),node=>node?.type==='a'&&text(node)==='查看物资借用审批').length,0)
  assert.equal(nodes(request.render(),node=>node?.type==='h2'&&text(node)==='物资借用申请').length,0)
  nodes(request.render(),node=>node?.type==='button'&&text(node)==='＋ 添加物资')[0].props.onClick()
  assert.equal(nodes(request.render(),node=>node?.props?.class==='loan-batch-row').length,2)
  nodes(request.render(),node=>node?.type==='button'&&text(node)==='移除此行')[0].props.onClick()
  assert.equal(nodes(request.render(),node=>node?.props?.class==='loan-batch-row').length,1)
  const stock=await mounted(Inventory,'inventory');await stock.refresh()
  const locationChart=nodes(stock.render(),node=>node?.props?.title==='物资地点分布')[0]
  assert.equal(new Set(locationChart.props.entries.map(item=>item.color)).size,2)
  const markup=await renderToString(createSSRApp({render:stock.render}))
  assert.ok(!markup.includes('按字段搜索'));assert.match(markup,/活动室/);assert.match(markup,/仓库/)
  assert.ok(markup.includes('#6656da')&&markup.includes('#169888'))
})

test('简历卡片突出姓名部门并原页预览，移除本地证据且人员录用更名',async()=>{
  globalThis.fetch=async path=>reply(path==='/api/applications'?[{id:2,display_name:'测试面试者',department_name:'宣传部',department_id:1,introduction:'摄影经历',attachment_id:9}]:path==='/api/recruitment-reviews/current'?{configured:true}:[])
  const view=await mounted(Resume);await view.refresh()
  const markup=await renderToString(createSSRApp({render:view.render}))
  assert.match(markup,/resume-person-heading/);assert.match(markup,/resume-department/);assert.match(markup,/测试面试者/);assert.match(markup,/预览简历/)
  assert.doesNotMatch(markup,/本地关键词证据/);assert.match(markup,/我是社栈AI助手/)
  assert.equal(pages.find(page=>page.name==='recruitment-interviews').label,'人员录用')
})

test('所有登录身份可打开本人账号设置，登录页提供微信和社长重置找回说明',async()=>{
  const accountPage=pages.find(page=>page.name==='account-settings')
  for(const account of [{id:1,role:'member',planningOnly:true},{id:2,role:'member',permissions:{}},{id:3,role:'president'}])assert.equal(canOpen(accountPage,account),true)
  assert.equal(canOpen(accountPage,null),false)
  const view=await mounted(Accounts);const markup=await renderToString(createSSRApp({render:view.render}))
  assert.match(markup,/修改账号名/);assert.match(markup,/修改密码/);assert.match(markup,/社长当前密码/)
  const login=await mounted(Login)
  assert.equal(nodes(login.render(),node=>node?.type==='select').length,0)
  assert.equal(nodes(login.render(),node=>node?.type==='h2'&&text(node)==='登录').length,1)
  assert.doesNotMatch(text(login.render()),/管理员登录|成员策划案协作登录|登录入口/)
  nodes(login.render(),node=>node?.type==='button'&&text(node)==='忘记密码？')[0].props.onClick()
  assert.match(text(login.render()),/已绑定微信/);assert.match(text(login.render()),/一次性重置码/)
})


test('部门管理保留卡片维护，重命名与归档确认仍提交原接口',async()=>{
  let sent=[],confirmed=false
  globalThis.window={confirm:()=>confirmed}
  globalThis.fetch=async(path,options)=>{if(options?.method&&options.method!=='GET')sent.push([path,options.method,options.body?JSON.parse(options.body):null]);return reply([{id:3,name:'宣传部',active_members:6,managers:1}])}
  const view=await mounted(Organization,'departments');await view.refresh()
  const card=()=>nodes(view.render(),node=>String(node?.props?.class).includes('department-admin-card'))[0]
  globalThis.FormData=class{get(){return '新部门名'}}
  nodes(card(),node=>node?.type==='form')[0].props.onSubmit({preventDefault(){},currentTarget:{}})
  await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(sent[0],['/api/departments/3','PUT',{name:'新部门名'}])
  const remove=()=>nodes(card(),node=>node?.type==='button'&&text(node)==='移除部门')[0].props.onClick()
  remove();await new Promise(resolve=>setImmediate(resolve));assert.equal(sent.length,1)
  confirmed=true;remove();await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(sent[1],['/api/departments/3','DELETE',null])
})

test('部门设置单独保存招新要求，不与名称或公开介绍混写',async()=>{
  let saved
  globalThis.fetch=async(path,options={})=>{
    if(options.method==='PUT'){saved=[path,JSON.parse(options.body)];return reply(null)}
    return reply([{id:3,name:'宣传部',active_members:6,managers:1,recruitment_requirements:'熟悉摄影构图'}])
  }
  const view=await mounted(Organization,'departments');await view.refresh()
  const requirements=nodes(view.render(),node=>node?.props?.class==='department-recruitment-requirements')[0]
  assert.equal(nodes(requirements,node=>node?.type==='textarea')[0].props.value,'熟悉摄影构图')
  globalThis.FormData=class{get(){return '摄影构图\n提供作品'}}
  nodes(requirements,node=>node?.type==='form')[0].props.onSubmit({preventDefault(){},currentTarget:{}})
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(saved,['/api/departments/3/recruitment-requirements',{requirements:'摄影构图\n提供作品'}])
})
