import assert from 'node:assert/strict'
import {test,afterEach} from 'node:test'
import {createSSRApp,h,provide} from 'vue'
import {pageRefreshKey}from'../src/components/page-refresh.js'
import {renderToString} from '@vue/server-renderer'
import {createRouter,createMemoryHistory,RouterView} from 'vue-router'
import {pages,canOpen} from '../src/router/pages.js'
import Approvals from '../src/views/inventory-approvals.js'
import Todos from '../src/views/my-todos.js'
import Returns from '../src/views/loan-returns.js'
import Inventory from '../src/views/inventory.js'

const originalFetch=globalThis.fetch
afterEach(()=>{globalThis.fetch=originalFetch})
function find(node,predicate){
  if(predicate(node))return node
  for(const child of Array.isArray(node)?node:Array.isArray(node?.children)?node.children:[]){const value=find(child,predicate);if(value)return value}
}
async function renderPage(component,props){
  let render,refresh
  const wrapper={...component,setup(p,context){render=component.setup(p,context);return render}}
  const router=createRouter({history:createMemoryHistory(),routes:[{path:'/:path(.*)*',component:wrapper,props}]})
  await router.push('/test')
  await renderToString(createSSRApp({setup(){provide(pageRefreshKey,callback=>{refresh=callback});return()=>h(RouterView)}}).use(router))
  const result=()=>render();result.refresh=()=>refresh();return result
}

test('自定义权限只显示授权页面，最高权限不能由普通功能分配取得',()=>{
  const account={role:'member',permissions:{'loans.read':'all','returns.review':'department'}}
  for(const name of ['my-todos','loans','inventory-approvals'])assert.equal(canOpen(pages.find(page=>page.name===name),account),true)
  for(const name of ['permissions','map-settings','wechat-settings','member-handover','inventory-import','loan-request'])assert.equal(canOpen(pages.find(page=>page.name===name),account),false)
  assert.equal(canOpen(pages.find(page=>page.name==='permissions'),{role:'president'}),true)
})

test('合并审批仅呈现获授权类型，社长可见借用归还和废弃',async()=>{
  const limited=await renderPage(Approvals,{account:{role:'member',permissions:{'returns.review':'department'}}})
  const nav=find(limited(),node=>node?.props?.['aria-label']==='申请审批类型')
  assert.deepEqual(nav.children.map(node=>node.children),['归还申请'])
  const full=await renderPage(Approvals,{account:{role:'president'}})
  assert.deepEqual(find(full(),node=>node?.props?.['aria-label']==='申请审批类型').children.map(node=>node.children),['借用申请','归还申请','废弃申请'])
})

test('待办从本人汇总接口加载，仅展示本人事项不提供跨功能跳转',async()=>{
  const data=Object.fromEntries(['tasks','activities','loans','returns','disposals','documents','expenses','reviewHistory'].map(key=>[key,[]]))
  data.tasks=[{id:7,title:'本人任务',status:'doing'}]
  data.pendingReviews=[{kind:'归还审批',id:8,title:'相机归还',path:'/inventory/approvals?kind=return'}]
  globalThis.fetch=async path=>{assert.equal(path,'/api/my-todos');return new Response(JSON.stringify({code:0,data}))}
  const render=await renderPage(Todos,{account:{role:'member',permissions:{}}})
  await render.refresh()
  assert.ok(find(render(),node=>node?.type==='td'&&node.props?.title==='本人任务'))
  assert.equal(find(render(),node=>node?.type==='article'),undefined)
  assert.equal(find(render(),node=>node?.props?.href==='#/inventory/approvals?kind=return'),undefined)
})

test('借用和归还提交按钮有主操作样式，反馈紧随按钮下方',async()=>{
  for(const [component,mode,label]of [[Inventory,'loan-request','提交借用申请'],[Returns,'loan-returns','提交批量归还申请']]){
    const render=await renderPage(component,{mode,account:{role:'president'}})
    const form=find(render(),node=>node?.type==='form'&&node.children?.some(child=>child?.type==='button'&&child.children===label))
    const index=form.children.findIndex(node=>node?.type==='button'&&node.children===label)
    assert.match(form.children[index].props.class,/primary/)
    assert.equal(index,form.children.length-2)
  }
})
