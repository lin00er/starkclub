import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSSRApp, h, reactive } from 'vue'
import { renderToString } from '@vue/server-renderer'
import { useListControls } from '../src/components/list-controls.js'
import DepartmentGroups, { groupDepartments } from '../src/components/department-groups.js'
import { previewButton, openFilePreview } from '../src/components/file-preview.js'
import { useBulkSelection } from '../src/components/bulk-selection.js'

test('部门分组按ID隔离同名部门，保留未分配成员和当前筛选人数', async () => {
  const rows = [{ id: 1, department_id: 1, department: '技术' }, { id: 2, department_id: 1, department: '技术' },
    { id: 3, department_id: 2, department: '技术' }, { id: 4, department_id: null }]
  assert.deepEqual(groupDepartments(rows).map(group => group.rows.length), [2, 1, 1])
  const markup = await renderToString(createSSRApp({ render: () => h(DepartmentGroups, { rows: rows.slice(0, 1), allRows: rows },
    { default: ({ rows }) => h('p', rows.map(item => item.id).join(',')) }) }))
  assert.match(markup, /本页 1 人 · 筛选共 2 人/)
  assert.match(markup, /展开本页全部部门/)
  assert.doesNotMatch(markup, /<details[^>]* open/)
})

test('筛选与底部分页分离，每页条数改变后返回首页且覆盖空数据', () => {
  const entries = reactive(Array.from({ length: 85 }, (_, index) => ({ id: index + 1 })))
  const controls = useListControls(() => entries, item => String(item.id))
  assert.equal(controls.controls().children.some(node => node?.props?.role === 'status'), false)
  controls.pagination().children.at(-1).props.onClick()
  assert.equal(controls.rows.value[0].id, 21)
  controls.pagination().children[1].children[1].props.onChange({ target: { value: '50' } })
  assert.equal(controls.rows.value.length, 50)
  assert.equal(controls.rows.value[0].id, 1)
  controls.pagination().children.at(-1).props.onClick()
  assert.equal(controls.rows.value.length, 35)
  controls.pagination().children[1].children[1].props.onChange({ target: { value: '0' } })
  assert.equal(controls.pageSize.value, 50)
  entries.splice(0)
  assert.equal(controls.rows.value.length, 0)
  assert.equal(controls.pagination().children.at(-1).props.disabled, true)
})

test('附件预览使用工作区按钮，拒绝不安全文件地址', () => {
  const button = previewButton('凭据.pdf', '/api/loan-files/1?preview=true')
  assert.equal(button.type, 'button')
  assert.equal(button.props.type, 'button')
  assert.equal(button.props.href, undefined)
  assert.doesNotThrow(() => openFilePreview('javascript:alert(1)'))
})

test('批量勾选支持当前页全选且不重复，刷新后移除失效选择', () => {
  const selection=useBulkSelection()
  const rows=[{id:1},{id:2}]
  selection.toolbar(rows).children[0].children[0].props.onChange({target:{checked:true}})
  selection.toggle(1,true)
  assert.deepEqual(selection.ids.value,[1,2])
  selection.toggle(2,false)
  assert.deepEqual(selection.ids.value,[1])
  selection.toggle(3,true)
  selection.prune([{id:3}])
  assert.deepEqual(selection.ids.value,[3])
  selection.clear()
  assert.deepEqual(selection.ids.value,[])
})
