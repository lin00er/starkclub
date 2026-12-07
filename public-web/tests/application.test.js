import assert from 'node:assert/strict'
import {test} from 'node:test'
import {applicationValues,applicationConfirmation,prepareApplication} from '../src/application-form.js'
function values(){const form=new FormData();for(const [key,value]of Object.entries({displayName:'测试同学',contact:'demo',college:'示例学院',major:'示例专业',introduction:'喜欢摄影'}))form.set(key,value);form.append('departmentIds','1');form.append('departmentIds','2');form.set('attachment',new Blob(['演示简历']),'resume.txt');return form}
test('报名保留多个意向部门、学院专业并生成二次确认资料',()=>{
  const payload=applicationValues(values());assert.deepEqual(payload.departmentIds,[1,2]);assert.equal(payload.confirmed,true);assert.equal(payload.college,'示例学院')
  const confirm=applicationConfirmation(payload,[{id:1,name:'宣传部'},{id:2,name:'技术部'}],'resume.txt');assert.match(confirm,/宣传部、技术部/);assert.match(confirm,/测试同学/);assert.match(confirm,/resume.txt/)
})
test('缺少必填、无部门、重复意向、缺简历或超限不进入提交',()=>{
  for(const field of ['college','major','displayName','contact','introduction','attachment','departmentIds']){const data=values();data.delete(field);assert.throws(()=>applicationValues(data))}
  const data=values();data.append('departmentIds','1');assert.throws(()=>applicationValues(data),/部门/)
  data.delete('departmentIds');data.set('departmentIds','1');data.set('attachment',new Blob(['x'.repeat(3*1024*1024+1)]),'large.txt');assert.throws(()=>applicationValues(data),/3 MB/)
})

test('取消二次确认不会读取或上传简历，确认后才准备附件',async()=>{
  let reads=0;const departments=[{id:1,name:'宣传部'},{id:2,name:'技术部'}]
  assert.equal(await prepareApplication(values(),[],departments,()=>false,async()=>{reads++}),null);assert.equal(reads,0)
  const payload=await prepareApplication(values(),[],departments,()=>true,async file=>{reads++;return {name:file.name,base64:'demo'}})
  assert.equal(reads,1);assert.equal(payload.confirmed,true);assert.equal(payload.attachment.name,'resume.txt')
})
