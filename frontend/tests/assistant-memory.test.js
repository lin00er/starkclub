import assert from'node:assert/strict'
import{test,afterEach}from'node:test'
import{createPinia,setActivePinia}from'pinia'
import{useAssistantChat}from'../src/store/assistant-chat.js'
import{chatEnter}from'../src/components/assistant-chat.js'
import{createSSRApp,h,provide,reactive}from'vue'
import{renderToString}from'@vue/server-renderer'
import{createRouter,createMemoryHistory,RouterView}from'vue-router'
import AssistantChat from'../src/components/assistant-chat.js'
import{pageRefreshKey}from'../src/components/page-refresh.js'
import ResizableAssistant, { drawerBounds,drawerPosition } from '../src/components/resizable-assistant.js'

const originalFetch=globalThis.fetch
afterEach(()=>{globalThis.fetch=originalFetch})
const reply=data=>new Response(JSON.stringify({code:0,data}))

test('Enter发送、Shift Enter换行，中文输入法确认不发送',()=>{
  let sent=0,prevented=0
  for(const event of [{key:'Enter'},{key:'Enter',shiftKey:true},{key:'Enter',isComposing:true},{key:'Enter',keyCode:229},{key:'a'}])chatEnter({...event,preventDefault(){prevented++}},()=>{sent++})
  assert.equal(sent,1);assert.equal(prevented,1)
})

test('页面与侧边框共用对话，切换历史保留各自未发送草稿',async()=>{
  const pinia=createPinia();setActivePinia(pinia)
  const page=useAssistantChat(pinia),drawer=useAssistantChat(pinia)
  page.bindOwner({id:1});page.current={id:1,revision:1,messages:[]};page.draft='第一组草稿'
  globalThis.fetch=async path=>reply({id:Number(path.split('/').at(-1)),revision:1,messages:[]})
  await drawer.select(2);drawer.draft='第二组草稿'
  await page.select(1)
  assert.equal(page.draft,'第一组草稿');assert.equal(drawer.current.id,1)
  drawer.newConversation();assert.equal(page.current,null)
  await drawer.select(2);assert.equal(page.draft,'第二组草稿')
})

test('发送在服务端创建历史并拒绝重复发送，失败保留草稿',async()=>{
  const pinia=createPinia();setActivePinia(pinia)
  const store=useAssistantChat(pinia);store.bindOwner({id:1});store.draft='如何创建活动'
  let finish,calls=[]
  globalThis.fetch=async(path,options)=>{
    calls.push(path)
    if(path==='/api/assistant-conversations')return reply({id:8,revision:0,messages:[]})
    assert.equal(JSON.parse(options.body).question,'如何创建活动')
    await new Promise(resolve=>{finish=resolve})
    return reply({id:8,revision:1,title:'如何创建活动',messages:[{id:1,role:'assistant',text:'答案'}]})
  }
  const pending=store.send();await new Promise(resolve=>setImmediate(resolve));await store.send();assert.equal(calls.length,2);assert.equal(store.pendingText,'如何创建活动')
  finish();await pending
  assert.equal(store.draft,'');assert.equal(store.conversations[0].id,8)
  globalThis.fetch=async()=>new Response(JSON.stringify({code:502,msg:'服务暂时不可用'}),{status:502})
  store.draft='追问';await store.send();assert.equal(store.draft,'追问');assert.equal(store.current.messages.length,1);assert.match(store.error,/暂时不可用/)
})

test('切换账号或退出时清空助手并阻止旧响应写入新账号',async()=>{
  const pinia=createPinia();setActivePinia(pinia)
  const store=useAssistantChat(pinia);store.bindOwner({id:1});store.current={id:8,revision:0,messages:[]};store.open=true
  let finish
  globalThis.fetch=async()=>{await new Promise(resolve=>{finish=resolve});return reply({id:8,title:'旧账号秘密',revision:1,messages:[{text:'秘密'}]})}
  const pending=store.send('提问');await new Promise(resolve=>setImmediate(resolve))
  store.bindOwner({id:2});finish();await pending
  assert.equal(store.owner,'2');assert.equal(store.current,null);assert.equal(store.open,false);assert.equal(store.conversations.length,0)
  store.draft='新草稿';store.clear();assert.equal(store.draft,'');assert.equal(store.owner,null)
})

test('完整对话页显示独立历史侧栏与可控记忆设置',async()=>{
  const pinia=createPinia();setActivePinia(pinia)
  let render
  const wrapped={...AssistantChat,setup(props,context){render=AssistantChat.setup(props,context);return render}}
  const router=createRouter({history:createMemoryHistory(),routes:[{path:'/chat',component:wrapped,props:{account:{id:1,role:'president'}}}]})
  await router.push('/chat')
  await renderToString(createSSRApp({setup(){provide(pageRefreshKey,()=>{});return()=>h(RouterView)}}).use(pinia).use(router))
  const store=useAssistantChat(pinia);store.current={id:1,revision:1,title:'测试历史',memory:{summary:'活动（咨询2次）',recentCount:6},messages:[]};store.conversations=[{id:1,title:'测试历史'}]
  const markup=await renderToString(createSSRApp({render}).use(pinia))
  assert.match(markup,/对话列表/);assert.match(markup,/测试历史/);assert.match(markup,/短期记忆/);assert.match(markup,/主题摘要/);assert.match(markup,/长期偏好/);assert.doesNotMatch(markup,/href="#\/workbench\/models/)
})

test('侧边助手隐藏模型配置，引用默认折叠且移除不改变草稿',async()=>{
  const pinia=createPinia();setActivePinia(pinia)
  const store=useAssistantChat(pinia);store.bindOwner({id:1});store.selection={source:'活动说明',text:'引用正文'.repeat(1000)};store.draft='我的问题'
  let render
  const wrapped={setup(){render=AssistantChat.setup({account:{id:1,role:'president'},compact:true});return render}}
  await renderToString(createSSRApp(wrapped).use(pinia))
  const markup=await renderToString(createSSRApp({render}).use(pinia))
  assert.doesNotMatch(markup,/workbench\/models/);assert.match(markup,/查看引用内容/);assert.doesNotMatch(markup,/<details open/)
  function find(node){if(node?.type==='button'&&node.children==='移除引用')return node;for(const child of Array.isArray(node)?node:Array.isArray(node?.children)?node.children:[]){const found=find(child);if(found)return found}}
  find(render()).props.onClick();assert.equal(store.selection,null);assert.equal(store.draft,'我的问题')
})

test('助手拖动宽高和键盘调节受视口约束，取消后不再改变尺寸',async()=>{
  assert.deepEqual(drawerBounds({width:9999,height:9999},{width:640,height:720}),{width:624,height:720})
  assert.deepEqual(drawerBounds({width:1,height:1},{width:1280,height:720}),{width:240,height:320})
  assert.deepEqual(drawerBounds(null,{width:1280,height:720}),{width:320,height:720})
  assert.deepEqual(drawerBounds(null,{width:1920,height:1080}),{width:480,height:1080})
  let render,updated,captured
  const props=reactive({size:{width:700,height:500}})
  const wrapped={setup(){render=ResizableAssistant.setup(props,{emit:(_,value)=>{updated=value;props.size=value},slots:{default:()=>[]},attrs:{}});return render}}
  await renderToString(createSSRApp(wrapped))
  let handle=render().children[2]
  handle.props.onPointerdown({button:0,clientX:100,clientY:100,pointerId:7,preventDefault(){},currentTarget:{setPointerCapture(id){captured=id}}})
  handle.props.onPointermove({clientX:200,clientY:150});assert.equal(captured,7);assert.deepEqual(updated,{width:600,height:450})
  handle.props.onPointercancel();handle.props.onPointermove({clientX:0,clientY:0});assert.deepEqual(updated,{width:600,height:450})
  render().children[2].props.onKeydown({key:'ArrowLeft',shiftKey:true,preventDefault(){}});assert.equal(updated.width,650)
})

test('助手位置可拖动及键盘移动，窗口边界与取消保护保持有效',async()=>{
  assert.deepEqual(drawerPosition(null,{width:320,height:720},{width:1280,height:720}),{x:948,y:0})
  assert.deepEqual(drawerPosition({x:-100,y:999},{width:320,height:400},{width:1280,height:720}),{x:0,y:320})
  let render,move,captured
  const props=reactive({size:{width:320,height:400},position:{x:900,y:200}})
  const app={setup(){render=ResizableAssistant.setup(props,{emit:(event,value)=>{if(event==='update:position')props.position=value;else props.size=value},
    slots:{default:({moveHandle})=>{move=moveHandle;return []}},attrs:{}});return render}}
  await renderToString(createSSRApp(app));render()
  move.onPointerdown({button:0,clientX:920,clientY:220,preventDefault(){},currentTarget:{setPointerCapture(id){captured=id}},pointerId:4})
  move.onPointermove({clientX:420,clientY:120});assert.equal(captured,4);assert.deepEqual(props.position,{x:400,y:100})
  move.onPointercancel();move.onPointermove({clientX:20,clientY:20});assert.deepEqual(props.position,{x:400,y:100})
  move.onKeydown({target:{closest:()=>true},key:'ArrowRight',shiftKey:true,preventDefault(){},stopPropagation(){}})
  assert.deepEqual(props.position,{x:450,y:100});assert.equal(render().props['data-panel-placement'],'left')
  props.position={x:0,y:0};assert.equal(render().props['data-panel-placement'],'right')
  props.size={width:1100,height:720};props.position={x:0,y:0};assert.equal(render().props['data-panel-placement'],'inside')
})

test('侧边助手工具融入输入区，对话列表与轮次侧栏分别展开且新对话保留旧草稿',async()=>{
  const pinia=createPinia();setActivePinia(pinia);let render
  await renderToString(createSSRApp({setup(){render=AssistantChat.setup({account:{id:1},compact:true});return render}}).use(pinia))
  const store=useAssistantChat(pinia);store.current={id:8,revision:1,messages:[{id:9,role:'user',text:'合成问题'}]};store.draft='待发送草稿'
  function find(node,predicate){if(predicate(node))return node;for(const child of Array.isArray(node)?node:Array.isArray(node?.children)?node.children:[]){const result=find(child,predicate);if(result)return result}}
  assert.equal(find(render(),node=>node?.props?.class==='assistant-chat-actions'),undefined)
  const tools=()=>find(render(),node=>node?.props?.class==='assistant-composer-tools')
  tools().children[0].props.onClick()
  assert.ok(find(render(),node=>node?.props?.['aria-label']==='对话列表'&&node.type==='aside'))
  tools().children[2].props.onClick()
  assert.equal(find(render(),node=>node?.props?.['aria-label']==='对话列表'&&node.type==='aside'),undefined)
  assert.ok(find(render(),node=>node?.props?.['aria-label']==='当前对话轮次定位'))
  let stopped=false
  render().props.onKeydown({key:'Escape',isComposing:false,preventDefault(){},stopPropagation(){stopped=true}})
  assert.equal(stopped,true);assert.equal(find(render(),node=>node?.props?.['aria-label']==='当前对话轮次定位'),undefined)
  tools().children[1].props.onClick();assert.equal(store.current,null)
  globalThis.fetch=async()=>reply({id:8,revision:1,messages:[]});await store.select(8)
  assert.equal(store.draft,'待发送草稿')
})
