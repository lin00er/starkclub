import assert from 'node:assert/strict'
import {afterEach,test} from 'node:test'
import {createSSRApp,h,nextTick,reactive} from 'vue'
import {renderToString} from '@vue/server-renderer'
import Requirements,{requirementRows,requirementText} from '../src/components/resume-requirements.js'

const originalFetch=globalThis.fetch,originalWindow=globalThis.window
afterEach(()=>{globalThis.fetch=originalFetch;globalThis.window=originalWindow})
const reply=data=>new Response(JSON.stringify({code:0,data}))
function find(node,predicate){if(predicate(node))return node;for(const child of Array.isArray(node)?node:Array.isArray(node?.children)?node.children:[]){const result=find(child,predicate);if(result)return result}}
async function mount(props){
  let render;const events=[]
  await renderToString(createSSRApp({setup(){render=Requirements.setup(props,{emit:event=>events.push(event)});return render}}))
  await new Promise(resolve=>setImmediate(resolve))
  return {render,events}
}
const get=(render,label)=>find(render(),node=>node?.props?.['aria-label']===label)
const button=(render,text)=>find(render(),node=>node?.type==='button'&&node.children===text)

test('要求类型兼容旧前缀与分隔符，未标注项按必备，规范化后不提升优先项',()=>{
  const rows=requirementRows('摄影作品；【优先项】 视频剪辑\n[必须条件]：独立排版;加分：印刷经历\n摄影作品')
  assert.deepEqual(rows,[{kind:'required',text:'摄影作品'},{kind:'preferred',text:'视频剪辑'},{kind:'required',text:'独立排版'},{kind:'preferred',text:'印刷经历'}])
  assert.equal(requirementText(rows),'必备：摄影作品\n优先：视频剪辑\n必备：独立排版\n优先：印刷经历')
})

test('部门草稿切换与刷新不串写，保存需确认，失败保留，成功使父页更新',async()=>{
  const departments=[{id:1,name:'宣传部',recruitment_requirements:'摄影作品'},{id:2,name:'技术部',recruitment_requirements:'必备：程序作品'}]
  const writes=[];let confirmed=false,fail=true
  globalThis.window={confirm:()=>confirmed}
  globalThis.fetch=async(path,options={})=>{
    if(options.method==='PUT'){
      writes.push([path,JSON.parse(options.body)])
      return fail?new Response(JSON.stringify({code:409,msg:'请重试'}),{status:409}):reply(null)
    }
    assert.equal(path,'/api/department-dashboard');return reply(departments)
  }
  const props=reactive({account:{role:'president'},active:true,revision:0})
  const {render,events}=await mount(props)
  get(render,'第1项要求').props.onInput({target:{value:'独立摄影作品'}})
  const choose=name=>{const select=get(render,'选择要求所属部门');const option=select.children.find(node=>node.children.startsWith(name));select.props.onChange({target:{value:option.props.value}})}
  choose('技术部');assert.equal(get(render,'第1项要求').props.value,'程序作品')
  choose('宣传部');assert.equal(get(render,'第1项要求').props.value,'独立摄影作品')
  props.revision++;await nextTick();await new Promise(resolve=>setImmediate(resolve))
  assert.equal(get(render,'第1项要求').props.value,'独立摄影作品')
  const submit=()=>find(render(),node=>node?.type==='form').props.onSubmit({preventDefault(){}})
  submit();await nextTick();assert.equal(writes.length,0)
  confirmed=true;submit();await new Promise(resolve=>setImmediate(resolve))
  assert.equal(get(render,'第1项要求').props.value,'独立摄影作品');assert.ok(find(render(),node=>node?.props?.role==='alert'&&node.children==='请重试'))
  fail=false;submit();await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(writes.at(-1),['/api/departments/1/recruitment-requirements',{requirements:'必备：独立摄影作品'}])
  assert.deepEqual(events,['saved']);assert.equal(button(render,'保存审阅要求').props.disabled,true)
})

test('仅招新查看账号读取授权材料中的要求，不能发起部门配置或保存',async()=>{
  const paths=[]
  globalThis.fetch=async path=>{paths.push(path);return reply([{departmentId:2,departmentName:'技术部',requirements:'优先：有作品'}])}
  const {render}=await mount(reactive({account:{role:'member',permissions:{'recruitment.manage':true}},active:true,revision:0}))
  assert.deepEqual(paths,['/api/recruitment-screenings'])
  assert.equal(get(render,'第1项要求').props.readonly,true)
  assert.equal(button(render,'保存审阅要求'),undefined);assert.equal(button(render,'添加要求'),undefined)
  assert.equal(find(render(),node=>node?.props?.['aria-label']==='第1项类型').props.disabled,true)
})

test('空白要求与超长要求阻止保存，移除所有项可确认清空',async()=>{
  const writes=[]
  globalThis.window={confirm:()=>true}
  globalThis.fetch=async(path,options={})=>{if(options.method==='PUT'){writes.push(JSON.parse(options.body));return reply(null)}return reply([{id:1,name:'宣传部',recruitment_requirements:''}])}
  const {render}=await mount(reactive({account:{role:'president'},active:true,revision:0}))
  const submit=()=>find(render(),node=>node?.type==='form').props.onSubmit({preventDefault(){}})
  button(render,'添加要求').props.onClick();submit();await nextTick();assert.equal(writes.length,0)
  assert.ok(find(render(),node=>node?.props?.role==='alert'))
  get(render,'第1项要求').props.onInput({target:{value:'字'.repeat(3000)}})
  assert.equal(button(render,'保存审阅要求').props.disabled,true)
  submit();await nextTick();assert.equal(writes.length,0)
  get(render,'移除第1项').props.onClick();submit();await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(writes,[{requirements:''}])
})
