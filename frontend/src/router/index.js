import { createRouter, createWebHashHistory } from 'vue-router'
import { useSession } from '../store/session.js'
import { canOpen, pages } from './pages.js'
import { onSessionExpired } from '../api/index.js'
import { cachedPage } from './cached-page.js'
import {previewPage,previewDestination} from './file-previews.js'

export function createAdminRouter(pinia, history = createWebHashHistory()) {
  const router = createRouter({
    history,
    scrollBehavior: () => ({ top: 0 }),
    routes: [
      { path: '/login', name: 'login', component: () => import('../views/login.js'), meta: { label: '登录' } },
      {path:'/register',name:'register',component:()=>import('../views/register.js'),meta:{label:'注册账号'}},
      {path:'/clubs',name:'my-clubs',component:()=>import('../views/my-clubs.js'),meta:{label:'我的社团'}},
      {path:'/activities/plans/versions',redirect:to=>({name:'activity-plan-review',query:to.query})},
      {path:'/activities/plans',redirect:to=>({name:'activity-plan-review',query:to.query})},
      {path:'/documents/models',redirect:{name:'model-settings'}},
      {path:'/reimbursements/permissions',redirect:{name:'permissions'}},
      { path: '/inventory/return-approvals', redirect: to => ({ name: 'inventory-approvals', query: { ...to.query, kind: 'return' } }) },
      { path: '/',name:'workspace', component: () => import('../layouts/workspace.js'), children: [...pages,previewPage].map(page => ({
        path: page.path, name: page.name, component: cachedPage(page), meta: { page, label: page.label },
      })) },
      { path: '/:unmatched(.*)*', redirect: '/' },
    ],
  })

  onSessionExpired(() => {
    const session = useSession(pinia)
    if (!session.account) return
    const current = router.currentRoute.value
    session.expire()
    if (current.name !== 'login') {
      void router.replace({ name: 'login', query: { next: current.fullPath } })
    }
  })

  router.beforeEach(async to => {
    const session = useSession(pinia)
    await session.restore()
    if (!session.account) {
      if (['login','register'].includes(to.name)) return true
      return { name: 'login', query: to.path === '/' ? {} : { next: to.fullPath } }
    }
    if(session.account.platformOnly)return to.name==='my-clubs'?true:{name:'my-clubs'}
    if(to.name==='my-clubs')return {name:'login'}
    if(to.name===previewPage.name){
      const target=previewDestination(router,to.query.source,to.query.title,to.query.download)
      if(target)return {...target,replace:true}
    }
    if(to.meta.page?.preview)to.meta.label=String(to.query.title||'文件预览').slice(0,180)
    if (['login','register'].includes(to.name) || !canOpen(to.meta.page, session.account)) {
      return { name: session.account.basicMember ? 'member-home' : session.account.planningOnly ? 'activity-plan-review' : session.account.permissions != null && session.account.role!=='president' ? 'my-todos' : session.account.specialty === 'finance' ? 'reimbursement-history' : session.account.specialty === 'assets' ? 'inventory' : 'overview' }
    }
    return true
  })

  router.afterEach((to, from, failure) => {
    if (!failure) document.title = to.meta.label + ' · StackClub 社栈'
  })
  return router
}
