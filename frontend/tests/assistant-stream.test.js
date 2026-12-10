import assert from 'node:assert/strict'
import {afterEach,test} from 'node:test'
import {createPinia,setActivePinia} from 'pinia'
import {answerStream,onSessionExpired} from '../src/api/index.js'
import {useAssistantChat} from '../src/store/assistant-chat.js'

const originalFetch=globalThis.fetch
afterEach(()=>{globalThis.fetch=originalFetch;onSessionExpired(undefined)})
const reply=data=>new Response(JSON.stringify({code:0,data}),{headers:{'content-type':'application/json'}})

test('进度跨网络分片及中文字符边界解析，完整结果才返回',async()=>{
  const bytes=new TextEncoder().encode(JSON.stringify({type:'progress',stage:'正在核对引用'})+'\n'+JSON.stringify({type:'result',result:{code:0,data:{answer:'完成'}}})+'\n')
  globalThis.fetch=async()=>new Response(new ReadableStream({start(controller){for(let index=0;index<bytes.length;index+=7)controller.enqueue(bytes.slice(index,index+7));controller.close()}}),{headers:{'content-type':'application/x-ndjson'}})
  const stages=[]
  assert.deepEqual(await answerStream('/test',{}, {onProgress:stage=>stages.push(stage)}),{answer:'完成'})
  assert.deepEqual(stages,['正在核对引用'])
})

test('错误和缺失最终结果不当作成功，401撤销当前身份',async()=>{
  let expired=0;onSessionExpired(()=>expired++)
  globalThis.fetch=async()=>new Response(JSON.stringify({code:401,msg:'登录失效'}),{status:401,headers:{'content-type':'application/json'}})
  await assert.rejects(answerStream('/test',{}),/登录失效/);assert.equal(expired,1)
  globalThis.fetch=async()=>new Response('{"type":"heartbeat"}\n',{headers:{'content-type':'application/x-ndjson'}})
  await assert.rejects(answerStream('/test',{}),/连接中断/)
  globalThis.fetch=async()=>new Response('{"type":"error","result":{"code":409,"msg":"权限已变化"}}\n',{headers:{'content-type':'application/x-ndjson'}})
  await assert.rejects(answerStream('/test',{}),/权限已变化/)
})

test('停止保留草稿和选中文字，重查确认没有保存半轮',async()=>{
  setActivePinia(createPinia());const store=useAssistantChat()
  store.bindOwner({id:1});store.current={id:8,revision:0,messages:[]};store.draft='原始问题';store.selection={text:'选择内容',source:'页面'}
  globalThis.fetch=async(path,options={})=>{
    if(options.method==='POST')return await new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new DOMException('停止','AbortError'))))
    return reply({id:8,revision:0,messages:[]})
  }
  const pending=store.send();await new Promise(resolve=>setImmediate(resolve));store.stop();await pending
  assert.equal(store.draft,'原始问题');assert.equal(store.selection.text,'选择内容')
  assert.equal(store.sending,false);assert.equal(store.current.revision,0);assert.match(store.cancelNotice,/已停止本轮/)
})

test('开发工具为不同操作创建独立代理时，停止仍能取消正在读取的进度流',async()=>{
  setActivePinia(createPinia());const store=useAssistantChat()
  store.bindOwner({id:1});store.current={id:8,revision:0,messages:[]};store.draft='代理中的问题'
  let cancelled=false
  globalThis.fetch=async(path,options={})=>{
    if(options.method==='POST')return new Response(new ReadableStream({start(controller){
      controller.enqueue(new TextEncoder().encode('{"type":"progress","stage":"正在核对引用"}\n'))
      options.signal.addEventListener('abort',()=>{cancelled=true;controller.error(new DOMException('停止','AbortError'))})
    }}),{headers:{'content-type':'application/x-ndjson'}})
    return reply({id:8,revision:0,messages:[]})
  }
  const sendingProxy=new Proxy(store,{}),stoppingProxy=new Proxy(store,{})
  const pending=store.send.call(sendingProxy);await new Promise(resolve=>setImmediate(resolve))
  assert.equal(store.phase,'正在核对引用');store.stop.call(stoppingProxy);assert.equal(cancelled,true)
  await pending;assert.equal(store.draft,'代理中的问题');assert.match(store.cancelNotice,/已停止本轮/)
})

test('取消发生在服务端提交后，重查正确显示已保存且不自动再次发送',async()=>{
  setActivePinia(createPinia());const store=useAssistantChat()
  store.bindOwner({id:1});store.current={id:8,revision:0,messages:[]};store.draft='问题'
  let posts=0
  globalThis.fetch=async(path,options={})=>{
    if(options.method==='POST'){posts++;return await new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new DOMException('停止','AbortError'))))}
    return reply({id:8,revision:1,messages:[{role:'user',text:'问题'},{role:'assistant',text:'完整答案'}]})
  }
  const pending=store.send();await new Promise(resolve=>setImmediate(resolve));store.stop();await pending
  assert.equal(posts,1);assert.equal(store.current.revision,1);assert.equal(store.draft,'问题');assert.match(store.cancelNotice,/已完成并保存/)
})
