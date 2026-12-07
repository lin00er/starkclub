import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRenderer, defineComponent, h, KeepAlive, nextTick, onUnmounted, ref } from 'vue'
import { createMemoryHistory, createRouter, RouterView, useRoute } from 'vue-router'
import { createPageTabs } from '../src/store/page-tabs.js'
import { cachedPage, pageCacheName } from '../src/router/cached-page.js'
import { confirmCredentialLoss, protectCredentialBatch } from '../src/store/credentials.js'

const page = (name, fullPath = '/' + name) => ({ name, fullPath, meta: { page: {}, label: name } })

test('重复页面复用标签并更新地址，返回前进保留历史且关闭后不再返回已关闭页', async () => {
  const tabs = createPageTabs()
  tabs.visit(page('members'))
  tabs.visit(page('tasks', '/tasks?id=8'))
  tabs.visit(page('members', '/members?department=1'))
  assert.equal(tabs.items.value.length, 2)
  assert.deepEqual(tabs.items.value.map(item => item.name), ['members', 'tasks'])
  assert.equal(tabs.items.value[0].fullPath, '/members?department=1')
  assert.equal(tabs.canBack.value, true)
  assert.equal(tabs.canForward.value, false)
  const navigate = async path => tabs.visit(page(path.startsWith('/tasks') ? 'tasks' : 'members', path))
  await tabs.move(-1, navigate)
  assert.equal(tabs.canForward.value, true)
  assert.equal(tabs.closeTarget('tasks', 'tasks', '/overview'), '/members')
  await tabs.move(1, navigate)
  assert.equal(tabs.canForward.value, false)
  tabs.remove('tasks', '/members?department=1')
  const visited = []
  await tabs.move(-1, async path => { visited.push(path); await navigate(path) })
  assert.deepEqual(visited, ['/members'])
  assert.equal(tabs.items.value.some(item => item.name === 'tasks'), false)
  tabs.visit(page('inventory'))
  assert.deepEqual(tabs.items.value.map(item => item.name), ['members', 'inventory'])
  tabs.visit(page('members'))
  assert.deepEqual(tabs.items.value.map(item => item.name), ['members', 'inventory'])
  tabs.remove('members', '/inventory')
  tabs.visit(page('members'))
  assert.deepEqual(tabs.items.value.map(item => item.name), ['inventory', 'members'])
})

test('取消导航不移动历史，关闭后台标签不切页，关闭最后一页回到可访问首页', async () => {
  const tabs = createPageTabs()
  tabs.visit(page('members')); tabs.visit(page('tasks'))
  await tabs.move(-1, async () => false)
  assert.equal(tabs.canForward.value, false)
  assert.equal(tabs.closeTarget('members', 'tasks', '/overview'), null)
  tabs.remove('members', '/tasks')
  assert.equal(tabs.canBack.value, false)
  assert.equal(tabs.closeTarget('tasks', 'tasks', '/overview'), '/overview')
  tabs.visit({ name: 'login', fullPath: '/login', meta: {} })
  assert.equal(tabs.items.value.length, 1)
})

test('多个缓存页面的凭据保护独立注册，后台账号页仍拦截关闭与退出', () => {
  const oldWindow = globalThis.window
  globalThis.window = { confirm: () => false }
  const first = protectCredentialBatch({ pageName: 'member-accounts', pending: () => true, busy: () => false })
  const second = protectCredentialBatch({ pageName: 'departments', pending: () => false, busy: () => false })
  try {
    assert.equal(confirmCredentialLoss('departments'), true)
    assert.equal(confirmCredentialLoss('member-accounts'), false)
    assert.equal(confirmCredentialLoss(), false)
    second()
    assert.equal(confirmCredentialLoss(), false)
    first()
    assert.equal(confirmCredentialLoss(), true)
  } finally { first(); second(); globalThis.window = oldWindow }
})

test('拖动可前后移动标签，排序不改变访问历史，新页仍追加到末尾', async () => {
  const tabs = createPageTabs()
  for (const name of ['a', 'b', 'c', 'd']) tabs.visit(page(name))
  tabs.reorder('d', 'b')
  assert.deepEqual(tabs.items.value.map(item => item.name), ['a', 'd', 'b', 'c'])
  tabs.reorder('a', 'c', true)
  assert.deepEqual(tabs.items.value.map(item => item.name), ['d', 'b', 'c', 'a'])
  tabs.reorder('a', 'a'); tabs.reorder('missing', 'd'); tabs.reorder('d', 'missing')
  assert.deepEqual(tabs.items.value.map(item => item.name), ['d', 'b', 'c', 'a'])
  const visits = []
  await tabs.move(-1, async path => { visits.push(path); tabs.visit(page(path.slice(1), path)) })
  assert.deepEqual(visits, ['/c'])
  assert.deepEqual(tabs.items.value.map(item => item.name), ['d', 'b', 'c', 'a'])
  assert.equal(tabs.closeTarget('c', 'c', '/overview'), '/b')
  tabs.visit(page('new'))
  assert.deepEqual(tabs.items.value.map(item => item.name), ['d', 'b', 'c', 'a', 'new'])
})

// 轻量宿主渲染器验证真实 KeepAlive 生命周期，不启动浏览器或伪造页面源码断言。
function memoryRenderer() {
  function node(type, text = '') { return { type, text, children: [], parent: null, props: {} } }
  return createRenderer({
    createElement: type => node(type), createText: text => node('text', text), createComment: text => node('comment', text),
    setText: (target, text) => { target.text = text },
    setElementText: (target, text) => { target.text = text; target.children = [] },
    patchProp: (target, key, previous, value) => { target.props[key] = value },
    insert(child, parent, anchor = null) {
      if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1)
      const index = anchor ? parent.children.indexOf(anchor) : -1
      parent.children.splice(index < 0 ? parent.children.length : index, 0, child); child.parent = parent
    },
    remove(child) { if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1); child.parent = null },
    parentNode: target => target.parent,
    nextSibling: target => target.parent?.children[target.parent.children.indexOf(target) + 1] || null,
  })
}

test('切换标签保留表单并隔离查询参数，关闭后释放缓存，重新打开得到新页面', async () => {
  const instances = [], tabs = createPageTabs()
  const definitions = ['a', 'b'].map(name => ({ name, path: '/' + name, load: async () => ({ default: defineComponent({
    setup() {
      const route = useRoute(), draft = ref(''), instance = { name, route, draft, removed: false }
      instances.push(instance)
      onUnmounted(() => { instance.removed = true })
      return () => h('p', draft.value + ':' + route.query.id)
    },
  }) }) }))
  const router = createRouter({ history: createMemoryHistory(), routes: definitions.map(item => ({ path: item.path, name: item.name, component: cachedPage(item), meta: { page: {}, label: item.name } })) })
  router.afterEach((to, from, failure) => { if (!failure) tabs.visit(to) })
  await router.push('/a?id=1')
  const root = { children: [] }
  const app = memoryRenderer().createApp({ render: () => h(RouterView, null, { default: ({ Component, route }) => h(KeepAlive, { include: tabs.items.value.map(item => pageCacheName(item.name)) }, { default: () => Component ? h(Component, { key: route.name }) : null }) }) })
  app.use(router); app.mount(root); await nextTick()
  try {
    const first = instances.find(item => item.name === 'a'); first.draft.value = '未提交内容'
    await router.push('/b?id=9'); await nextTick()
    assert.equal(first.route.query.id, '1')
    assert.equal(first.removed, false)
    await router.push('/a?id=1'); await nextTick()
    assert.equal(instances.filter(item => item.name === 'a').length, 1)
    assert.equal(first.draft.value, '未提交内容')
    await router.push('/b?id=9'); await nextTick()
    tabs.remove('a', '/b?id=9'); await nextTick()
    assert.equal(first.removed, true)
    await router.push('/a?id=2'); await nextTick()
    assert.equal(instances.filter(item => item.name === 'a').length, 2)
    assert.equal(instances.at(-1).draft.value, '')
    assert.equal(instances.at(-1).route.query.id, '2')
  } finally { app.unmount() }
})
