import { h, KeepAlive, Transition, nextTick, onMounted, onUnmounted, ref, watch,provide,reactive } from 'vue'
import {pageRefreshKey}from'../components/page-refresh.js'
import { RouterLink, RouterView, useRoute, useRouter } from 'vue-router'
import Notifications from '../components/notifications.js'
import { canOpen, pages, sections } from '../router/pages.js'
import { useSession } from '../store/session.js'
import { confirmCredentialLoss } from '../store/credentials.js'
import { createPageTabs } from '../store/page-tabs.js'
import { pageCacheName } from '../router/cached-page.js'
import FilePreview from '../components/file-preview.js'
import SelectionQuestion from '../components/selection-question.js'
import AssistantChat from '../components/assistant-chat.js'
import ResizableAssistant from '../components/resizable-assistant.js'
import FloatingAssistantLauncher from '../components/floating-assistant-launcher.js'
import AssistantMascot from '../components/assistant-mascot.js'
import{useAssistantChat}from'../store/assistant-chat.js'
import {clubPageUrl} from '../club-scope.js'

function sectionIcon(label){
  const paths={工作台:['M3 3h7v7H3z','M14 3h7v7h-7z','M3 14h7v7H3z','M14 14h7v7h-7z'],权限分配:['M12 3 3 7v5c0 5 9 9 9 9s9-4 9-9V7l-9-4Z','m8 12 3 3 5-6'],活动管理:['M4 5h16v16H4z','M8 3v4m8-4v4M4 10h16','M8 14h2m4 0h2m-8 3h2'],任务管理:['M5 4h14v17H5z','M9 2h6v4H9z','m8 13 3 3 5-6'],报销管理:['M5 3h14v18l-3-2-4 2-4-2-3 2V3Z','M9 7l3 3 3-3M8 11h8m-8 4h8m-4-5v7'],'AI 社团助手':['m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z'],招新管理:['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2','M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8','M20 8v6','M17 11h6'],物资管理:['M3 7 12 3l9 4-9 4-9-4Z','M3 7v10l9 4 9-4V7','M12 11v10','M7.5 5l9 4'],成员管理:['M15 21v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2','M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8','M17 4a4 4 0 0 1 0 8','M21 21v-2a4 4 0 0 0-3-3.87'],文档管理:['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z','M14 2v6h6','M8 13h8','M8 17h6']}
  return h('svg',{viewBox:'0 0 24 24',width:24,height:24,fill:'none',stroke:'currentColor','stroke-width':1.7,'stroke-linecap':'round','stroke-linejoin':'round'},(paths[label]||paths.工作台).map(d=>h('path',{d})))
}

const roleLabels = { president: '社长', department_admin: '部长', finance: '财务专员', assets: '物资管理员', member: '成员' }

export default {
  setup() {
    const route = useRoute()
    const router = useRouter()
    const session = useSession()
    const assistant=useAssistantChat(),assistantButton=ref(null)
    const assistantSize = ref(null)
    const assistantPosition=ref(null)
    const launcherPosition=ref(null)
    const secondaryCollapsed = ref(false)
    const settingsMenu=ref(null)
    function closeSettings(event){if(settingsMenu.value&&!settingsMenu.value.contains(event.target))settingsMenu.value.open=false}
    const primaryNavigation = ref(null), secondaryNavigation = ref(null)
    const primaryIndicator = ref({ opacity: 0 }), secondaryIndicator = ref({ opacity: 0 })
    let navigationObserver
    function indicatorPosition(element, selector) {
      const selected = element?.querySelector(selector)
      if (!selected || element.inert || !element.clientWidth) return { opacity: 0 }
      const parent = element.getBoundingClientRect(), bounds = selected.getBoundingClientRect()
      return { opacity: 1, width: bounds.width + 'px', height: bounds.height + 'px',
        transform: `translate(${bounds.left - parent.left + element.scrollLeft}px,${bounds.top - parent.top + element.scrollTop}px)` }
    }
    async function updateNavigationIndicator() {
      await nextTick()
      primaryIndicator.value = indicatorPosition(primaryNavigation.value, 'button[aria-current=true]')
      secondaryIndicator.value = indicatorPosition(secondaryNavigation.value, 'a[aria-current=page]')
    }
    watch(() => [route.name, route.meta.page?.group, secondaryCollapsed.value], updateNavigationIndicator)
    onMounted(() => {
      window.addEventListener('pointerdown',closeSettings)
      if (typeof ResizeObserver !== 'undefined') {
        navigationObserver = new ResizeObserver(updateNavigationIndicator)
        if (primaryNavigation.value) navigationObserver.observe(primaryNavigation.value)
        if (secondaryNavigation.value) navigationObserver.observe(secondaryNavigation.value)
      }
      updateNavigationIndicator()
    })
    onUnmounted(() => {navigationObserver?.disconnect();window.removeEventListener('pointerdown',closeSettings)})
    watch(() => route.meta.page?.group, () => { secondaryCollapsed.value = false })
    assistant.bindOwner(session.account)
    function closeAssistant(){assistant.open=false;nextTick(()=>assistantButton.value?.focus())}
    const refreshers=reactive(new Map()),refreshing=ref(false),refreshError=ref('')
    provide(pageRefreshKey,(callback,pageName)=>{const name=pageName||route.name;refreshers.set(name,callback);return()=>{if(refreshers.get(name)===callback)refreshers.delete(name)}})
    async function refreshCurrent(){if(refreshing.value)return;refreshing.value=true;refreshError.value='';try{await refreshers.get(route.name)?.()}catch(error){refreshError.value=error.message}finally{refreshing.value=false}}
    const tabs = createPageTabs()
    const contentElement = ref(null), scrollPositions = new Map()
    watch(() => route.fullPath, async (path, previous) => {
      if(settingsMenu.value)settingsMenu.value.open=false
      if (contentElement.value && previous) scrollPositions.set(previous, contentElement.value.scrollTop)
      await nextTick()
      if (route.fullPath === path && contentElement.value) contentElement.value.scrollTop = scrollPositions.get(path) || 0
    })
    const tabsBusy = ref(false), tabError = ref(''), tabsStrip = ref(null)
    const draggedTab = ref(null), dropTarget = ref(null), reorderNotice = ref('')
    let pointerDrag = null
    function clearDrag() { draggedTab.value = null; dropTarget.value = null; pointerDrag = null }
    function pointerStart(event, tab) {
      if (event.button !== 0 || tabsBusy.value) return
      event.preventDefault(); event.stopPropagation()
      pointerDrag = { name: tab.name, x: event.clientX, y: event.clientY }
      event.currentTarget.setPointerCapture(event.pointerId)
    }
    function pointerMove(event) {
      if (!pointerDrag) return
      if (!draggedTab.value && Math.hypot(event.clientX - pointerDrag.x, event.clientY - pointerDrag.y) < 5) return
      draggedTab.value = pointerDrag.name
      const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-page-tab]')
      if (target && tabsStrip.value?.contains(target)) {
        const bounds = target.getBoundingClientRect()
        dropTarget.value = { name: target.dataset.pageTab, after: event.clientX > bounds.left + bounds.width / 2 }
      }
      const strip = tabsStrip.value
      if (strip) {
        const bounds = strip.getBoundingClientRect()
        if (event.clientX < bounds.left + 35) strip.scrollLeft -= 18
        else if (event.clientX > bounds.right - 35) strip.scrollLeft += 18
      }
    }
    function pointerEnd(event) {
      if (!pointerDrag) return
      event.preventDefault(); event.stopPropagation()
      if (draggedTab.value && dropTarget.value) {
        tabs.reorder(draggedTab.value, dropTarget.value.name, dropTarget.value.after)
        reorderNotice.value = '标签顺序已调整'
      }
      clearDrag()
    }
    function moveTabWithKeyboard(event, tab) {
      if (!event.altKey || !['ArrowLeft', 'ArrowRight'].includes(event.key) || tabsBusy.value) return
      event.preventDefault()
      const index = tabs.items.value.findIndex(item => item.name === tab.name)
      const right = event.key === 'ArrowRight'
      const adjacent = tabs.items.value[index + (right ? 1 : -1)]
      if (adjacent) {
        tabs.reorder(tab.name, adjacent.name, right)
        reorderNotice.value = tab.label + '已向' + (right ? '右' : '左') + '移动'
      }
    }
    function track(current) {
      if (canOpen(current.meta.page, session.account)) {
        tabs.visit(current)
        nextTick(() => tabsStrip.value?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
      }
    }
    track(router.currentRoute.value)
    const stopTracking = router.afterEach((to, from, failure) => { if (!failure) track(to) })
    onUnmounted(stopTracking)
    watch(() => session.account, account => {
      if (String(account?.id) !== assistant.owner) {assistantSize.value = null;assistantPosition.value=null;launcherPosition.value=null}
      if (!account){assistant.clear();return}
      assistant.bindOwner(account)
      if(!canOpen(pages.find(page=>page.name==='knowledge-assistant'),account))assistant.clear()
      for (const tab of [...tabs.items.value]) {
        const page=pages.find(page=>page.name===tab.name)||router.getRoutes().find(record=>record.name===tab.name)?.meta.page
        if (!canOpen(page, account)) tabs.remove(tab.name, route.fullPath)
      }
    })
    async function tabAction(action) {
      if (tabsBusy.value) return
      tabsBusy.value = true; tabError.value = ''
      try { await action() } catch { tabError.value = '页面切换失败，请稍后重试' }
      finally { tabsBusy.value = false }
    }
    function fallbackPath() {
      const home = pages.find(page => page.name === 'overview' && canOpen(page, session.account)) || pages.find(page => canOpen(page, session.account))
      return '/' + home.path
    }
    async function closeTab(tab) {
      if (!confirmCredentialLoss(tab.name)) return
      const target = tabs.closeTarget(tab.name, route.name, fallbackPath())
      if (target === route.fullPath) return
      if (target) {
        const failure = await router.replace(target)
        if (failure || route.name === tab.name) return
      }
      tabs.remove(tab.name, route.fullPath)
      if(router.getRoutes().find(record=>record.name===tab.name)?.meta.page?.preview)router.removeRoute(tab.name)
      scrollPositions.delete(tab.fullPath)
    }

    function navigate(name) {
      if (canOpen(pages.find(page => page.name === name), session.account)) router.push({ name })
    }

    return () => {
      const account = session.account
      if (!account) return null
      const noSecondary=route.meta.page?.secondary===false || secondaryCollapsed.value
      const primarySections = sections.filter(section => section.primary !== false && pages.some(page => page.group === section.label && canOpen(page, account)))
      return h('div', { class: ['app-shell',{'without-secondary':noSecondary}] }, [
        h(FilePreview),
        canOpen(pages.find(page=>page.name==='knowledge-assistant'),account)?h(SelectionQuestion):null,
        h('aside', { class: 'navigation-shell' }, [
          h('nav', { ref: primaryNavigation, class: 'navigation-rail', 'aria-label': '业务分组', style: { '--navigation-count': primarySections.length } }, [
            h('span', { class: 'navigation-indicator primary-indicator', 'aria-hidden': 'true', style: primaryIndicator.value }),
            h('span', { class: 'rail-brand', title:'社栈 StackClub', 'aria-label': 'StackClub 社栈' }, h('img',{src:'/brand/stackclub-mark.svg',alt:'',width:38,height:38})),
            ...primarySections
              .map(section => h('button', {
                key: section.label, title: account.basicMember&&section.label==='活动管理'?'活动协作':section.label, 'aria-label': account.basicMember&&section.label==='活动管理'?'活动协作':section.label,
                'aria-current': route.meta.page?.group === section.label ? 'true' : undefined,
                'aria-expanded': route.meta.page?.group === section.label && route.meta.page?.secondary !== false ? !secondaryCollapsed.value : undefined,
                'aria-controls': route.meta.page?.secondary !== false ? 'secondary-navigation' : undefined,
                onClick: () => {
                  if (route.meta.page?.group === section.label && route.meta.page?.secondary !== false) {
                    secondaryCollapsed.value = !secondaryCollapsed.value
                    return
                  }
                  secondaryCollapsed.value = false
                  const first = pages.find(page => page.group === section.label && canOpen(page, account))
                  navigate(first.name)
                },
              }, [h('span', { class: 'rail-icon', 'aria-hidden': 'true' }, sectionIcon(section.label)),
                h('span', { class: 'rail-label' }, account.basicMember&&section.label==='活动管理'?'活动协作':section.label)])),
          ]),
          h('nav', { ref: secondaryNavigation, id: 'secondary-navigation', class: ['sidebar secondary-navigation', { 'navigation-collapsed': noSecondary }],
            'aria-label': '具体功能', 'aria-hidden': noSecondary ? 'true' : undefined, inert: noSecondary ? true : undefined }, [
            h('span', { class: 'navigation-indicator secondary-indicator', 'aria-hidden': 'true', style: secondaryIndicator.value }),
            h(Transition, { name: 'navigation-switch', mode: 'out-in', onAfterEnter: updateNavigationIndicator }, { default: () => h('div', { class: 'secondary-menu', key: route.meta.page?.group }, [
            h('h2', account.basicMember&&route.meta.page?.group==='活动管理'?'活动协作':route.meta.page?.group),
            ...pages.filter(page => page.group === route.meta.page?.group && canOpen(page, account))
              .map(page => h(RouterLink, { key: page.name, to: { name: page.name } }, () => page.label)),
            ]) }),
          ]),
        ]),
        h('div', { class: 'workspace' }, [
          h('header', { class: 'topbar' }, [
            h('div', { class: 'workspace-trail', 'aria-label': '当前位置' }, [
              h('span', account.basicMember&&route.meta.page?.group==='活动管理'?'活动协作':route.meta.page?.group), h('span', { 'aria-hidden': 'true' }, '/'), h('strong', route.meta.label),
            ]),
            h('div', { class: 'account-actions' }, [
              account.specialty || account.planningOnly ? null : h(Notifications),
              h('details',{ref:settingsMenu,class:'account-menu',onKeydown:event=>{if(event.key==='Escape'){event.currentTarget.open=false;event.currentTarget.querySelector('summary')?.focus()}}},[
                h('summary',{'aria-label':'打开账号菜单',title:'账号与设置'},[
                  h('span',{class:'account-avatar','aria-hidden':'true'},(account.displayName||account.display_name||account.username||roleLabels[account.specialty||account.role]||'我').slice(0,1)),
                  h('svg',{class:'account-menu-chevron',viewBox:'0 0 16 16',width:14,height:14,fill:'none',stroke:'currentColor','stroke-width':1.7,'aria-hidden':'true'},h('path',{d:'m4 6 4 4 4-4','stroke-linecap':'round','stroke-linejoin':'round'})),
                ]),
                h('div',{class:'account-menu-card'},[
                  h('header',[h('strong',account.displayName||account.display_name||account.username||'我的账号'),h('span',{class:'account-role'},roleLabels[account.specialty||account.role])]),
                  account.clubName?h('p',{class:'account-menu-caption'},account.clubName):null,
                  account.platformAccount?h('button',{onClick:()=>{if(confirmCredentialLoss())window.location.assign(clubPageUrl('/','','/clubs'))}},'我的社团 / 切换社团'):null,
                  h('span',{class:'account-menu-caption'},'设置'),
                  h('nav',{'aria-label':'设置菜单'},pages.filter(page=>page.group==='设置'&&canOpen(page,account)).map(page=>h(RouterLink,{to:{name:page.name},onClick:()=>{if(settingsMenu.value)settingsMenu.value.open=false}},()=>page.label))),
                  h('button', {class:'account-logout',disabled: session.busy, onClick: async () => {
                if (!confirmCredentialLoss()) return
                if (await session.logout()) await router.replace({ name: 'login' })
                  } }, '退出登录'),
                ]),
              ]),
              refreshers.has(route.name) ? h('button', { type: 'button', class: 'page-refresh-button', title: '刷新当前页面',
                disabled: refreshing.value, onClick: refreshCurrent }, refreshing.value ? '刷新中…' : '刷新') : null,
            ]),
          ]),
          h('div', { class: 'page-tabs-bar', 'aria-label': '多页面工作区' }, [
            h('div', { class: 'page-history-actions' }, [
              h('button', { type: 'button', title: '返回上一个访问页面', 'aria-label': '返回上一个页面', disabled: tabsBusy.value || !tabs.canBack.value, onClick: () => tabAction(() => tabs.move(-1, path => router.push(path))) }, '←'),
              h('button', { type: 'button', title: '前进到下一个访问页面', 'aria-label': '前进到下一个页面', disabled: tabsBusy.value || !tabs.canForward.value, onClick: () => tabAction(() => tabs.move(1, path => router.push(path))) }, '→'),
            ]),
            h('nav', { class: 'page-tabs-strip', ref: tabsStrip, 'aria-label': '已打开的子页面' }, tabs.items.value.map(tab => h('div', {
              class: ['page-tab', { active: tab.name === route.name, dragging: draggedTab.value === tab.name,
                'drop-before': dropTarget.value?.name === tab.name && !dropTarget.value.after,
                'drop-after': dropTarget.value?.name === tab.name && dropTarget.value.after }], key: tab.name,
              draggable: false, tabindex: 0, role: 'group', 'aria-label': tab.label + '页面标签', 'data-page-tab': tab.name,
              title: '拖拽调整顺序，也可按 Alt + 左右方向键移动',
              onKeydown: event => moveTabWithKeyboard(event, tab),
            }, [
              h('span', { class: 'page-tab-grip', 'aria-hidden': 'true', onPointerdown: event => pointerStart(event, tab),
                onPointermove: pointerMove, onPointerup: pointerEnd, onPointercancel: clearDrag, onLostpointercapture: clearDrag }, '⠿'),
              h(RouterLink, { to: tab.fullPath, title: tab.label, draggable: false }, () => tab.label),
              h('button', { type: 'button', class: 'page-tab-close', 'aria-label': '关闭页面：' + tab.label, title: '关闭此页面',
                disabled: tabsBusy.value || tabs.items.value.length === 1 && route.fullPath === fallbackPath(),
                onClick: () => tabAction(() => closeTab(tab)) }, '×'),
            ]))),
            h('span', { class: 'page-tabs-announcement', 'aria-live': 'polite' }, reorderNotice.value),
          ]),
          h('main', { 'aria-label': route.meta.label + '内容区', class: ['workspace-page','page-'+route.name] }, [
            h('div', { ref: contentElement, tabindex: 0, role: 'region', 'aria-label': route.meta.label + '正文', class: ['workspace-content','page-'+route.name] }, [
              refreshError.value?h('p',{role:'alert'},refreshError.value):null,
              session.error ? h('p', { role: 'alert' }, session.error) : null,
              tabError.value ? h('p', { role: 'alert' }, tabError.value) : null,
              h(RouterView, null, {
                default: ({ Component, route: current }) => h(KeepAlive, { include: tabs.items.value.map(tab => pageCacheName(tab.name)) }, {
                  default: () => Component ? h(Component, { key: current.name, account, mode: current.name, onNavigate: navigate }) : null,
                }),
              }),
            ]),
          ]),
        ]),
        h(Transition, { name: 'assistant-pop' }, { default: () => route.name !== 'knowledge-assistant' && canOpen(pages.find(page => page.name === 'knowledge-assistant'), account) && assistant.open ? h(ResizableAssistant,{
          size: assistantSize.value, 'onUpdate:size': value => { assistantSize.value = value },
          position:assistantPosition.value,'onUpdate:position':value=>{assistantPosition.value=value},
          role:'region','aria-label':'社团助手侧边对话',onKeydown:event=>{if(event.key==='Escape'&&!event.isComposing){event.preventDefault();closeAssistant()}}
        },{default:({moveHandle})=>[h('header',{...moveHandle,class:'assistant-drawer-heading'},[
          h('button',{type:'button',class:'assistant-move-handle','aria-label':'移动助手窗口',title:'拖动标题栏移动，聚焦此按钮可用方向键移动'},'⠿'),
          h('strong',{class:'assistant-brand'},[h(AssistantMascot),'社团助手']),h('div',[
          h('button',{type:'button','aria-label':'关闭助手侧边框',onClick:closeAssistant},'×'),
        ])]),h(AssistantChat,{compact:true,account})]}):null }),
        route.name !== 'knowledge-assistant' && canOpen(pages.find(page => page.name === 'knowledge-assistant'), account) ? h(FloatingAssistantLauncher, {
          ref:assistantButton,position:launcherPosition.value,open:assistant.open,'onUpdate:position':value=>{launcherPosition.value=value},
          onActivate:()=>{assistant.open?closeAssistant():assistant.open=true},
        }) : null,
      ])
    }
  },
}
