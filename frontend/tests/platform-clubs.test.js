import assert from 'node:assert/strict'
import {test,afterEach} from 'node:test'
import {createSSRApp,h} from 'vue'
import {renderToString} from '@vue/server-renderer'
import {createPinia,setActivePinia} from 'pinia'
import {createMemoryHistory,RouterView} from 'vue-router'
import {createAdminRouter} from '../src/router/index.js'
import {useSession} from '../src/store/session.js'
import {api,platformApi,onSessionExpired} from '../src/api/index.js'
import {currentClubCode,clubApiUrl,clubPageUrl} from '../src/club-scope.js'
import {previewSource} from '../src/router/file-previews.js'
import {pages,canOpen} from '../src/router/pages.js'
import {renderChatMarkdown} from '../src/components/chat-markdown.js'
import {readFileSync} from 'node:fs'
import MemberHome from '../src/views/member-home.js'

const originalFetch=globalThis.fetch,originalWindow=globalThis.window,originalDocument=globalThis.document
const reply=(data,status=200)=>new Response(JSON.stringify({code:status===200?0:status,msg:'测试响应',data}),{status})
afterEach(()=>{globalThis.fetch=originalFetch;globalThis.window=originalWindow;globalThis.document=originalDocument;onSessionExpired(undefined)})

test('社团来自当前标签地址，API、预览及引用不会混用其他社团',async()=>{
  globalThis.window={location:{search:'?club=chess',origin:'http://localhost:5173'}}
  assert.equal(currentClubCode(),'chess')
  assert.equal(clubApiUrl('/api/documents/1/content'),'/api/c/chess/documents/1/content')
  assert.equal(clubApiUrl('/api/c/chess/documents/1/content'),'/api/c/chess/documents/1/content')
  assert.equal(previewSource('/api/c/chess/documents/1/content'),'/api/documents/1/content')
  assert.equal(previewSource('/api/c/music/documents/1/content'),null)
  assert.match(renderChatMarkdown('[资料](/api/documents/1/preview)'),/href="\/api\/c\/chess\/documents\/1\/preview"/)
  assert.equal(clubPageUrl('/?preview=1','chess'), 'http://localhost:5173/?preview=1&club=chess')
  const calls=[]
  globalThis.fetch=async(path)=>{calls.push(path);return reply({})}
  await api('/members');await platformApi('/clubs')
  assert.deepEqual(calls,['/api/c/chess/members','/api/platform/clubs'])
})

test('个人登录优先平台，进入社团后由服务器决定身份',async()=>{
  globalThis.window={location:{search:'?club=chess'}}
  const pinia=createPinia();setActivePinia(pinia)
  const session=useSession(),calls=[]
  globalThis.fetch=async(path)=>{calls.push(path);return reply(path==='/api/platform/sessions'?{id:5,platformOnly:true}:{id:2,role:'member',planningOnly:true,clubCode:'chess',platformAccount:true})}
  assert.equal(await session.login('person','password'),true)
  assert.equal(session.account.role,'member');assert.equal(session.account.planningOnly,true)
  assert.deepEqual(calls,['/api/platform/sessions','/api/platform/clubs/chess/sessions'])
})

test('个人未加入目标社团时进入个人选择页，不保留旧社团身份',async()=>{
  globalThis.window={location:{search:'?club=chess'}}
  setActivePinia(createPinia())
  const session=useSession();session.account={id:1,role:'president'}
  globalThis.fetch=async path=>path==='/api/platform/sessions'?reply({id:5,platformOnly:true}):reply(null,403)
  assert.equal(await session.login('person','password'),true)
  assert.equal(session.account.platformOnly,true)
  assert.equal(session.account.role,undefined)
})

test('平台登录失败不能误清社团会话，原账号兼容回退',async()=>{
  setActivePinia(createPinia())
  let expired=0;onSessionExpired(()=>expired++)
  const session=useSession(),calls=[]
  globalThis.fetch=async path=>{calls.push(path);return path==='/api/platform/sessions'?reply(null,401):reply({id:1,role:'president'})}
  assert.equal(await session.login('legacy','password'),true)
  assert.deepEqual(calls,['/api/platform/sessions','/api/workspace-sessions'])
  assert.equal(expired,0)
})

test('未登录可进入注册，个人账号默认进入我的社团，注册字段带密码确认',async()=>{
  globalThis.document={title:''}
  const pinia=createPinia();setActivePinia(pinia)
  const session=useSession(pinia);session.ready=true
  const router=createAdminRouter(pinia,createMemoryHistory())
  await router.push('/register')
  assert.equal(router.currentRoute.value.name,'register')
  const markup=await renderToString(createSSRApp({render:()=>h(RouterView)}).use(pinia).use(router))
  assert.match(markup,/注册账号/);assert.match(markup,/name="confirmPassword"/)
  assert.match(markup,/autocomplete="new-password"/)
  session.account={id:1,platformOnly:true,displayName:'测试同学'}
  await router.push('/overview')
  assert.equal(router.currentRoute.value.name,'my-clubs')
})

test('入社邀请仅在新社团真实社长菜单中出现，认证动效保持开启',()=>{
  const page=pages.find(item=>item.name==='club-invitations')
  assert.equal(canOpen(page,{role:'president',clubCode:'chess'}),true)
  assert.equal(canOpen(page,{role:'member',clubCode:'chess',permissions:{}}),false)
  assert.equal(canOpen(page,{role:'president'}),false)
  const css=readFileSync(new URL('../src/auth.css',import.meta.url),'utf8')
  assert.match(css,/animation:auth-float/)
  assert.doesNotMatch(css,/prefers-reduced-motion/)
  const member={id:2,role:'member',clubCode:'chess',planningOnly:true,basicMember:true}
  assert.equal(canOpen(pages.find(item=>item.name==='member-home'),member),true)
  assert.equal(canOpen(pages.find(item=>item.name==='activity-create'),member),false)
  assert.equal(canOpen(pages.find(item=>item.name==='member-accounts'),member),false)
  assert.equal(canOpen(pages.find(item=>item.name==='permissions'),member),false)
})

test('普通成员办事区提供本人事务与共享资料，不出现管理和审批表单',async()=>{
  const markup=await renderToString(createSSRApp(MemberHome,{account:{id:2,displayName:'测试成员',role:'member',basicMember:true}}))
  for(const label of ['本人任务','活动与签到','共享资料','物资借还','报销申请'])assert.ok(markup.includes(label))
  assert.match(markup,/普通成员/)
  assert.doesNotMatch(markup,/创建活动|批准申请|权限分配|移除成员|开通系统账号/)
  assert.match(markup,/name="expenseStartDate"/)
  assert.match(markup,/name="expenseEndDate"/)
  assert.match(markup,/name="reviewerId"/)
})
