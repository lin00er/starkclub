import assert from 'node:assert/strict'
import {test,afterEach} from 'node:test'
import {createSSRApp} from 'vue'
import {renderToString} from '@vue/server-renderer'
import {runResumeQueue} from '../src/components/resume-review-queue.js'
import History from '../src/components/resume-review-history.js'

const originalFetch=globalThis.fetch
afterEach(()=>{globalThis.fetch=originalFetch})
function find(node,predicate){if(predicate(node))return node;for(const child of Array.isArray(node)?node:Array.isArray(node?.children)?node.children:[]){const found=find(child,predicate);if(found)return found}}

test('逐份审阅成功立即独立保存，单份失败不阻断其他人并保留错误和耗时',async()=>{
  const calls=[],changes=[];let clock=0
  const results=await runResumeQueue([{id:1,name:'甲'},{id:2,name:'乙'},{id:3,name:'丙'}],{
    review:async id=>{calls.push(id);if(id===2)throw new Error('模型格式无效')},now:()=>clock+=100,
    onChange:items=>changes.push(items),
  })
  assert.deepEqual(calls,[1,2,3]);assert.deepEqual(results.map(item=>item.state),['saved','failed','saved'])
  assert.equal(results[1].error,'模型格式无效');assert.equal(results[0].elapsedMs,100)
  assert.ok(changes.some(items=>items[0].state==='saved'&&items[1].state==='queued'))
  const retry=[];await runResumeQueue(results.filter(item=>item.state==='failed'),{review:async id=>retry.push(id)})
  assert.deepEqual(retry,[2])
})

test('停止只阻止后续简历，已发请求仍保存；撤权不继续发送',async()=>{
  let stopped=false;const calls=[]
  const records=await runResumeQueue([{id:1},{id:2}],{review:async id=>{calls.push(id);stopped=true},stopped:()=>stopped})
  assert.deepEqual(calls,[1]);assert.deepEqual(records.map(item=>item.state),['saved','stopped'])
  const revoked=await runResumeQueue([{id:1},{id:2}],{review:async()=>{throw Object.assign(new Error('无权限'),{status:403})}})
  assert.deepEqual(revoked.map(item=>item.state),['failed','stopped'])
})

test('历史只在展开后按当前人和部门读取，分页保留旧版本且不写入',async()=>{
  const calls=[];let render
  globalThis.fetch=async(path,options)=>{
    calls.push([path,options.method])
    return new Response(JSON.stringify({code:0,data:{rows:[{id:calls.length,revision:4-calls.length,type:'ai',createdAt:'2026-12-09',actor:'测试复核人',snapshot:{material_hash:'old',requirements:'旧部门要求',ai_status:'pending',evidence:[{requirement:'摄影',reason:'经历待核实',quote:'参加过拍摄',source:'正文'}]}}],nextCursor:calls.length===1?12:0}}))
  }
  await renderToString(createSSRApp({setup(){render=History.setup({item:{applicationId:3,departmentId:7,materialHash:'current'}});return render}}))
  assert.equal(calls.length,0)
  render().props.onToggle({target:{open:true}});await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls[0][0],'/api/recruitment-screenings/3/departments/7/history?before=0')
  assert.ok(find(render(),node=>node?.children==='历史材料、要求或规则版本，与当前不同'))
  assert.ok(find(render(),node=>node?.children==='当时要求：\n旧部门要求'))
  await find(render(),node=>node?.children==='加载更早记录').props.onClick()
  assert.equal(calls[1][0],'/api/recruitment-screenings/3/departments/7/history?before=12')
  assert.ok(calls.every(([,method])=>method==='GET'))
  assert.equal(find(render(),node=>node?.children==='加载更早记录'),undefined)
})
