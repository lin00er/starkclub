import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSSRApp, h, reactive } from 'vue'
import { renderToString } from '@vue/server-renderer'
import { createRouter, createMemoryHistory, RouterView } from 'vue-router'
import { createPinia } from 'pinia'
import DataChart from '../src/components/data-bars.js'
import { useListControls } from '../src/components/list-controls.js'
import { statusBadge } from '../src/components/status-badge.js'
import Work from '../src/views/work.js'
import Organization from '../src/views/organization.js'
import History from '../src/views/loan-return-history.js'
import { taskPresets } from '../src/components/task-presets.js'
import { pages, canOpen } from '../src/router/pages.js'

function find(node, predicate) {
  if (predicate(node)) return node
  for (const child of Array.isArray(node) ? node : Array.isArray(node?.children) ? node.children : []) { const match = find(child, predicate); if (match) return match }
}
async function componentRender(component, mode) {
  let render
  const wrapped = { ...component, setup(props, context) { render = component.setup(props, context); return render } }
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/test', component: wrapped, props: { mode, account: { id: 1, role: 'president' } } }] })
  await router.push('/test')
  await renderToString(createSSRApp({ render: () => h(RouterView) }).use(createPinia()).use(router))
  return () => render()
}

test('页码跳转拒绝越界、小数及空值，合法页码定位到对应记录', () => {
  const rows = reactive(Array.from({ length: 85 }, (_, i) => ({ id: i + 1 })))
  const controls = useListControls(() => rows, item => String(item.id))
  const jump = controls.pagination().children.find(node => node.type === 'form')
  const input = jump.children[0].children[1]
  assert.equal(input.props.class, 'page-number-input')
  for (const value of ['', '0', '-2', '6', '2.5']) {
    input.props.onInput({ target: { value } }); jump.props.onSubmit({ preventDefault() {} })
    assert.equal(controls.rows.value[0].id, 1)
  }
  input.props.onInput({ target: { value: '4' } }); jump.props.onSubmit({ preventDefault() {} })
  assert.equal(controls.rows.value[0].id, 61)
  rows.splice(10)
  input.props.onInput({ target: { value: '4' } }); jump.props.onSubmit({ preventDefault() {} })
  assert.equal(controls.rows.value[0].id, 1)
})

test('环形、趋势和分段图输出真实数值，空数据不生成虚假比例', async () => {
  for (const type of ['donut', 'line', 'segments', 'bars']) {
    const markup = await renderToString(createSSRApp({ render: () => h(DataChart, { title: '统计', type, entries: [{ label: '甲<script>', value: 3 }, { label: '乙', value: 1 }] }) }))
    assert.doesNotMatch(markup, /<script>|NaN|Infinity/)
    assert.match(markup, /甲&lt;script&gt;/)
    if (type === 'donut') assert.match(markup, /conic-gradient|75%/)
    if (type === 'line') assert.match(markup, /<polyline/)
    const empty = await renderToString(createSSRApp({ render: () => h(DataChart, { type, entries: [{ label: '空', value: 0 }] }) }))
    assert.doesNotMatch(empty, /NaN|Infinity/); assert.match(empty, /暂无数据/)
  }
})

test('常用分工只预填主题与要求，替换草稿需要确认，其他字段保留', async () => {
  const render = await componentRender(Work, 'task-assign')
  const preset = () => find(render(), node => node?.type === 'button' && node.props?.['aria-pressed'] === false && node.children?.some?.(child => child.children === taskPresets[0].title))
  const input = name => find(render(), node => node?.props?.name === name)
  preset().props.onClick()
  assert.equal(input('title').props.value, taskPresets[0].title)
  assert.equal(input('requirements').props.value, taskPresets[0].requirements)
  assert.equal(input('assigneeId').props.value, undefined)
  const originalWindow = globalThis.window
  input('title').props.onInput({ target: { value: '正在编辑的任务' } })
  let confirmations = 0
  globalThis.window = { confirm: () => { confirmations++; return false } }
  try { preset().props.onClick(); assert.equal(confirmations, 1); assert.equal(input('title').props.value, '正在编辑的任务') }
  finally { globalThis.window = originalWindow }
})

test('删除成员提供独立部门筛选，归还情况只读且使用有文字的颜色状态', async () => {
  const render = await componentRender(Organization, 'member-delete')
  assert.ok(find(render(), node => node?.type === 'label' && node.children?.[0] === '先选择部门'))
  const tree = (await componentRender(History, 'loan-return-history'))()
  assert.ok(find(tree, node => node?.type === 'h2' && node.children === '归还明细'))
  assert.equal(find(tree, node => node?.type === 'input' && node.props?.type === 'checkbox'), undefined)
  for (const [status, tone] of [['pending', 'amber'], ['approved', 'green'], ['rejected', 'red']]) {
    const badge = statusBadge(status, '状态文字'); assert.ok(badge.props.class.includes('tone-' + tone)); assert.equal(badge.children[1], '状态文字')
  }
  const page = pages.find(page => page.name === 'loan-return-history')
  assert.equal(canOpen(page, { role: 'department_admin' }), true)
  assert.equal(canOpen(page, { role: 'member', planningOnly: true }), false)
})
