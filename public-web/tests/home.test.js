import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ClubPage, PhotoStory,DepartmentDetails } from '../src/home.js'
import {clubApiUrl} from '../src/club-scope.js'

test('公开页提供登录与注册创建社团入口，预览不提供账号操作',()=>{
  const markup=renderToStaticMarkup(h(ClubPage,{page:{settings:{},departments:[],albums:[]}}))
  assert.match(markup,/注册 \/ 创建社团/);assert.match(markup,/#\/register/);assert.match(markup,/#\/login/)
  const preview=renderToStaticMarkup(h(ClubPage,{preview:true,page:{settings:{},departments:[],albums:[]}}))
  assert.doesNotMatch(preview,/#\/register|#\/login/)
})

test('指定社团的公开接口和照片沿用同一社团范围',()=>{
  const original=globalThis.window
  try{
    globalThis.window={location:{search:'?club=chess',protocol:'http:',hostname:'localhost',origin:'http://localhost:5174'}}
    assert.equal(clubApiUrl('/api/recruitment-page'),'/api/c/chess/recruitment-page')
    const markup=renderToStaticMarkup(h(PhotoStory,{album:{title:'记录',photos:[{id:1}],style:'masonry'}}))
    assert.match(markup,/\/api\/c\/chess\/recruitment-photos\/1\/content/)
  }finally{globalThis.window=original}
})

test('招新页面按发布部门报名，支持主题和介绍样式，文本不执行HTML',()=>{
  const markup=renderToStaticMarkup(h(ClubPage,{club:{name:'社栈社团',description:'一起成长',achievements:['完成项目']},
    page:{settings:{theme:'forest',headline:'发现你的热爱',departmentStyle:'editorial'},departments:[
      {id:7,name:'技术部',introduction:'<script>alert(1)</script>',highlights:'创造、协作',style:'inherit'}],albums:[]}}))
  assert.match(markup,/theme-forest/)
  assert.match(markup,/发现你的热爱/)
  assert.match(markup,/name="departmentIds"/)
  assert.match(markup,/type="checkbox"[^>]*name="departmentIds"[^>]*value="7"/)
  assert.match(markup,/&lt;script&gt;/)
  assert.doesNotMatch(markup,/<script>/)
  assert.match(markup,/我想加入 技术部/)
})

test('照片轮播提供暂停和前后操作，照片使用独立公开素材地址',()=>{
  const markup=renderToStaticMarkup(h(PhotoStory,{album:{title:'团建',style:'carousel',photos:[
    {id:1,caption:'大家一起出发',url:'https://untrusted.example/image'},{id:2,caption:'协作时刻'}]}}))
  assert.match(markup,/暂停轮播/)
  assert.match(markup,/上一张：团建/)
  assert.match(markup,/下一张：团建/)
  assert.match(markup,/\/api\/recruitment-photos\/1\/content/)
  assert.doesNotMatch(markup,/untrusted.example/)
})

test('未配置部门或照片时提供真实空状态，不伪造社团成果',()=>{
  const markup=renderToStaticMarkup(h(ClubPage,{club:{name:'社团'},page:{settings:{},departments:[],albums:[]}}))
  assert.match(markup,/介绍正在准备中/)
  assert.match(markup,/招新介绍正在准备中/)
  assert.doesNotMatch(markup,/name="departmentIds"/)
})

test('样式预览禁用报名表，继承的相册随整体样式变更',()=>{
  const markup=renderToStaticMarkup(h(ClubPage,{preview:true,page:{settings:{theme:'sunset',teamStyle:'masonry'},departments:[],albums:[{id:1,kind:'team',title:'示例相册',style:'inherit',photos:[{id:2,caption:'演示素材'}]}]}}))
  assert.match(markup,/theme-sunset/);assert.match(markup,/photo-masonry/)
  assert.match(markup,/尚未保存的内容不会发布/)
  assert.doesNotMatch(markup,/<button[^>]*>提交报名|name="contact"/)
})


test('部门详情包括介绍、演示照片、实践方向和报名入口，内容转义',()=>{
  const department={id:1,name:'宣传部',introduction:'<img src=x onerror=alert(1)>',cover:'/api/recruitment-page/examples/workshop.jpg',photoCaption:'公开授权演示素材',responsibilities:['摄影与设计'],growth:['沟通协作'],welcome:'一起尝试',example:true}
  const markup=renderToStaticMarkup(h(DepartmentDetails,{department,onClose(){},onJoin(){}}))
  assert.match(markup,/<dialog/);assert.match(markup,/宣传部详情/);assert.match(markup,/公开授权演示素材/);assert.match(markup,/摄影与设计/);assert.match(markup,/加入报名意向/);assert.match(markup,/&lt;img/)
})

test('报名表提供完整字段、多选部门、简历必填和动态暂停入口',()=>{
  const markup=renderToStaticMarkup(h(ClubPage,{club:{name:'示例社团'},page:{settings:{},departments:[{id:1,name:'技术部',introduction:'一起创造',highlights:'协作',cover:'/api/recruitment-page/examples/collaboration.jpg'}],albums:[]}}))
  for(const name of ['displayName','contact','college','major','introduction','attachment','departmentIds'])assert.match(markup,new RegExp('name="'+name+'"'))
  assert.match(markup,/上传简历（必填/);assert.match(markup,/暂停动效/);assert.match(markup,/查看技术部详情/);assert.match(markup,/演示素材/)
})


test('自定义宣传标题仍始终突出社团招新、社团名称和报名入口',()=>{
  const markup=renderToStaticMarkup(h(ClubPage,{club:{name:'校园摄影社'},page:{settings:{headline:'记录光影'},departments:[],albums:[]}}))
  assert.match(markup,/社团招新 · 欢迎报名/);assert.match(markup,/hero-club-name[^>]*>校园摄影社/);assert.match(markup,/立即报名加入社团/);assert.match(markup,/记录光影/)
})
