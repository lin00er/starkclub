import assert from 'node:assert/strict'
import {test,afterEach} from 'node:test'
import {createSSRApp,provide,h} from 'vue'
import {renderToString} from '@vue/server-renderer'
import {createRouter,createMemoryHistory} from 'vue-router'
import {pageRefreshKey} from '../src/components/page-refresh.js'
import Inventory from '../src/views/inventory.js'
import Disposals from '../src/views/disposal-requests.js'

const originalFetch=globalThis.fetch
afterEach(()=>{globalThis.fetch=originalFetch})
const reply=data=>new Response(JSON.stringify({code:0,data}))
const stock=[{id:1,name:'相机',location:'活动室',quantity:5,available:3},{id:2,name:'话筒',location:'器材库',quantity:4,available:0},{id:3,name:'相机支架',location:'器材库',quantity:6,available:6}]
function find(node,predicate){if(predicate(node))return node;for(const child of Array.isArray(node)?node:Array.isArray(node?.children)?node.children:[]){const result=find(child,predicate);if(result)return result}}
async function mount(component,props={}){
  let render,refresh
  const router=createRouter({history:createMemoryHistory(),routes:[{path:'/',name:'test',component:{}}]});await router.push('/')
  const child={setup(){render=component.setup({...props,account:{id:1,role:'president'}});return render}}
  await renderToString(createSSRApp({setup(){provide(pageRefreshKey,action=>{refresh=action});return()=>h(child)}}).use(router))
  if(refresh)await refresh()
  return render
}
function search(tree,term){find(tree,node=>node?.props?.type==='search').props.onInput({target:{value:term}})}
function filter(tree,label,value){const wrapper=find(tree,node=>node?.type==='label'&&node.children?.[0]===label);wrapper.children[1].props.onChange({target:{value}})}

test('借用物资可搜索和组合筛选，已选物资及数量不会因筛选丢失',async()=>{
  globalThis.fetch=async path=>reply(path==='/api/inventory'?stock:[])
  const render=await mount(Inventory,{mode:'loan-request'})
  const batch=()=>find(render(),node=>node?.props?.class==='loan-batch-items')
  const choice=()=>find(batch(),node=>node?.type==='select'&&node.props?.required)
  choice().props.onChange({target:{value:'1'}})
  assert.deepEqual(choice().children.slice(1).map(option=>option.props.value),[1,3])
  search(batch(),'相机');filter(batch(),'存放地点','器材库')
  assert.deepEqual(choice().children.slice(1).map(option=>option.props.value),[1,3])
  assert.equal(choice().props.value,'1')
  search(batch(),'不存在的器材');assert.deepEqual(choice().children.slice(1).map(option=>option.props.value),[1])
})

test('废弃物资只按存放地点筛选，借用审批两个按钮共享行容器',async()=>{
  globalThis.fetch=async path=>reply(path==='/api/inventory'?stock:[])
  const render=await mount(Disposals,{reviewing:false})
  const form=()=>find(render(),node=>node?.type==='form')
  const choice=()=>find(form(),node=>node?.props?.name==='resourceId')
  assert.equal(find(form(),node=>node?.props?.type==='search'),undefined)
  assert.equal(find(form(),node=>node?.type==='label'&&node.children?.[0]==='可用库存'),undefined)
  filter(form(),'存放地点','器材库')
  assert.deepEqual(choice().children.slice(1).map(item=>item.props.value),[2,3])
  choice().props.onChange({target:{value:'2'}});filter(form(),'存放地点','活动室')
  assert.equal(choice().props.value,'2');assert.deepEqual(choice().children.slice(1).map(item=>item.props.value),[1,2])
  const approval=await mount(Inventory,{mode:'loan-approvals'})
  const actions=find(approval(),node=>node?.props?.class==='loan-review-actions')
  assert.deepEqual(actions.children.map(node=>node.children),['批量批准借用','批量退回借用'])
})
