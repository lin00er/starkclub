import assert from 'node:assert/strict'
import {test,afterEach} from 'node:test'
import {createPinia,setActivePinia} from 'pinia'
import {selectedPageText} from '../src/components/selection-question.js'
import {useAssistantChat} from '../src/store/assistant-chat.js'
import {pages} from '../src/router/pages.js'
const oldFetch=globalThis.fetch
afterEach(()=>{globalThis.fetch=oldFetch})
function selection(text='选中文字',blocked=false){const element={nodeType:1,closest(selector){return selector.includes('input')?(blocked?{}:null):this},querySelectorAll(){return []}};return {isCollapsed:false,rangeCount:1,toString:()=>text,getRangeAt:()=>({startContainer:element,endContainer:element,commonAncestorContainer:element,getBoundingClientRect:()=>({left:30,bottom:60})})}}
test('头像设置页与两个单页模块取消二级导航，其他业务保留',()=>{
  assert.deepEqual(pages.filter(page=>page.secondary===false).map(page=>page.name),['knowledge-assistant','permissions','account-settings','model-settings','map-settings','wechat-settings'])
})
test('选中文字有界读取，密码和账号区域、空选择不读取',()=>{
  assert.equal(selectedPageText(selection()).text,'选中文字');assert.equal(selectedPageText(selection('x'.repeat(5000))).text.length,4000);assert.equal(selectedPageText(selection('x'.repeat(5000))).truncated,true)
  assert.equal(selectedPageText(selection('秘密',true)),null);assert.equal(selectedPageText({...selection(),isCollapsed:true}),null);assert.equal(selectedPageText(selection('   ')),null)
  assert.equal(selectedPageText(selection(),{closest:()=>({})}),null)
})
test('引用只在发送时提交，失败保留、成功移除、账号切换清空',async()=>{
  const pinia=createPinia();setActivePinia(pinia);const store=useAssistantChat(pinia);store.bindOwner({id:1});store.current={id:8,revision:0,messages:[]};store.selection={text:'当前文字',source:'活动详情'};store.draft='这是什么意思？'
  let sent
  globalThis.fetch=async(path,options)=>{sent=JSON.parse(options.body);return new Response(JSON.stringify({code:502,msg:'暂不可用'}),{status:502})}
  await store.send();assert.equal(sent.selectedText,'当前文字');assert.equal(sent.selectionSource,'活动详情');assert.equal(store.selection.text,'当前文字')
  globalThis.fetch=async()=>new Response(JSON.stringify({code:0,data:{id:8,revision:1,messages:[]}}))
  await store.send();assert.equal(store.selection,null)
  store.selection={text:'旧账号内容'};store.bindOwner({id:2});assert.equal(store.selection,null)
})
