import assert from 'node:assert/strict'
import {test,afterEach} from 'node:test'
import {createSSRApp,h,provide} from 'vue'
import {renderToString} from '@vue/server-renderer'
import {createRouter,createMemoryHistory,RouterView} from 'vue-router'
import {createPinia,setActivePinia} from 'pinia'
import {previewPage,previewDestination,previewSource,standaloneDocument} from '../src/router/file-previews.js'
import {createPageTabs} from '../src/store/page-tabs.js'
import {createAdminRouter} from '../src/router/index.js'
import {useSession} from '../src/store/session.js'
import {canOpen} from '../src/router/pages.js'
import FilePreview,{openFilePreview} from '../src/components/file-preview.js'
import PreviewPage from '../src/views/file-preview.js'
import {pageRefreshKey} from '../src/components/page-refresh.js'

const oldDocument=globalThis.document
afterEach(()=>{globalThis.document=oldDocument})

test('预览仅接受本站文件接口，PDF与Word识别不受后缀大小写影响',()=>{
  for(const url of ['javascript:alert(1)','https://other.invalid/a.pdf','/api/model-settings','/api/attachments/1\\x','/api/attachments/1\n'])assert.equal(previewSource(url),null)
  assert.equal(previewSource('/api/documents/2/preview?redirect=https://other.invalid'),'/api/documents/2/preview')
  assert.equal(standaloneDocument('简历.DOCX'),true);assert.equal(standaloneDocument('计划.pdf'),true)
  assert.equal(standaloneDocument('照片.png','image/png'),false)
  assert.equal(canOpen(previewPage,null),false);assert.equal(canOpen(previewPage,{id:2,planningOnly:true}),true)
})

test('不同文件追加工作区标签，同一文件复用，关闭后可以从深链恢复',async()=>{
  const router=createRouter({history:createMemoryHistory(),routes:[{path:'/',name:'workspace',component:{render:()=>h(RouterView)},children:[{path:'origin',name:'origin',component:{render:()=>h('p','原页面')},meta:{page:{name:'origin'},label:'原页面'}}]}]})
  const tabs=createPageTabs();router.afterEach(to=>tabs.visit(to));await router.push('/origin')
  await renderToString(createSSRApp({render:()=>h(FilePreview)}).use(router))
  await openFilePreview('/api/attachments/1?preview=true','甲.pdf')
  const first=router.currentRoute.value.name
  await openFilePreview('/api/documents/2/preview','乙.docx','/api/documents/2/content')
  const second=router.currentRoute.value.name
  assert.notEqual(first,second);assert.equal(tabs.items.value.length,3)
  await openFilePreview('/api/attachments/1?preview=true','甲.pdf')
  assert.equal(tabs.items.value.length,3);assert.deepEqual(tabs.items.value.map(item=>item.label),['原页面','甲.pdf','乙.docx'])
  const target=tabs.closeTarget(first,first,'/origin');assert.match(target,/documents_2_preview/)
  await router.push(target);tabs.remove(first,router.currentRoute.value.fullPath);router.removeRoute(first)
  const restored=previewDestination(router,'/api/attachments/1?preview=true','甲.pdf')
  await router.push(restored);assert.equal(router.currentRoute.value.name,first)
})

test('刷新直接进入预览地址会重建文件标签，文件内容不进入路由和本地存储',async()=>{
  globalThis.document={title:''}
  const pinia=createPinia();setActivePinia(pinia);const session=useSession(pinia)
  session.account={id:1,role:'president'};session.ready=true
  const router=createAdminRouter(pinia,createMemoryHistory())
  await router.push({name:'file-preview',params:{fileKey:'attachments_7'},query:{source:'/api/attachments/7?preview=true',title:'申请简历.pdf'}})
  assert.equal(router.currentRoute.value.name,'file-preview_attachments_7')
  assert.equal(router.currentRoute.value.meta.label,'申请简历.pdf')
  assert.equal(router.currentRoute.value.meta.page.preview,true)
  assert.equal(router.currentRoute.value.query.source,'/api/attachments/7?preview=true')
})

test('文件鉴权失败显示反馈，顶部刷新重新加载且不改其他文件地址',async()=>{
  let render,refresh
  const wrapper={setup(){render=PreviewPage.setup();return render}}
  const router=createRouter({history:createMemoryHistory(),routes:[{path:'/preview',component:wrapper}]})
  await router.push({path:'/preview',query:{source:'/api/documents/2/preview',download:'/api/documents/2/content',title:'乙.docx'}})
  await renderToString(createSSRApp({setup(){provide(pageRefreshKey,callback=>{refresh=callback});return()=>h(RouterView)}}).use(router))
  const frame=()=>render().children.find(node=>node?.type==='iframe')
  const key=frame().key
  frame().props.onLoad({target:{contentDocument:{contentType:'application/json',body:{textContent:JSON.stringify({code:403,msg:'无权查看该文件'})}}}})
  assert.equal(frame(),undefined);assert.ok(render().children.some(node=>node?.props?.role==='alert'&&node.children==='无权查看该文件'))
  refresh();assert.notEqual(frame().key,key);assert.equal(frame().props.src,'/api/documents/2/preview')
})
