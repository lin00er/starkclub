import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readFile,readdir} from 'node:fs/promises'
import {createSSRApp,h,provide} from 'vue'
import {renderToString} from '@vue/server-renderer'
import {createPinia} from 'pinia'
import {createRouter,createMemoryHistory} from 'vue-router'
import {pages} from '../src/router/pages.js'
import {pageRefreshKey} from '../src/components/page-refresh.js'
import Work from '../src/views/work.js'

test('所有菜单功能页及其共享正文组件没有跨功能hash链接',async()=>{
  const views=await readdir(new URL('../src/views/',import.meta.url))
  const components=['assistant-chat.js','member-progress.js','resume-screening.js']
  for(const [directory,names] of [['views',views],['components',components]]){
    for(const name of names.filter(name=>name.endsWith('.js'))){
      const source=await readFile(new URL('../src/'+directory+'/'+name,import.meta.url),'utf8')
      assert.doesNotMatch(source,/href\s*:\s*['"`]#\//,directory+'/'+name)
      assert.doesNotMatch(source,/emit\(['"]navigate['"]/,directory+'/'+name)
    }
  }
  assert.ok(pages.length>40)
})

test('日程查看活动在原页弹窗打开，不切换到活动详情功能',async()=>{
  let render
  const router=createRouter({history:createMemoryHistory(),routes:[{path:'/calendar',name:'activities',component:{}}]})
  await router.push('/calendar')
  await renderToString(createSSRApp({setup(){provide(pageRefreshKey,()=>{});render=Work.setup({mode:'activities',account:{id:1,role:'president'}});return render}}).use(router).use(createPinia()))
  function find(node,predicate){if(predicate(node))return node;for(const child of Array.isArray(node)?node:Array.isArray(node?.children)?node.children:[]){const result=find(child,predicate);if(result)return result}}
  const calendar=find(render(),node=>typeof node?.props?.onOpen==='function')
  calendar.props.onOpen(1)
  assert.equal(router.currentRoute.value.name,'activities')
  assert.equal(find(render(),node=>node?.props?.title==='活动详情').props.modelValue,true)
})
