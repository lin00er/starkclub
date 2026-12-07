import { h, ref } from 'vue'

export function useBulkSelection() {
  const ids = ref([])
  function toggle(id, checked) { ids.value = checked ? [...new Set([...ids.value, id])] : ids.value.filter(item => item !== id) }
  function clear() { ids.value = [] }
  function prune(rows) { const allowed = new Set(rows.map(item => item.id)); ids.value = ids.value.filter(id => allowed.has(id)) }
  function toolbar(rows) {
    return h('div', { class: 'bulk-toolbar' }, [
      h('label', [h('input', { type: 'checkbox', checked: rows.length > 0 && rows.every(item => ids.value.includes(item.id)),
        indeterminate: rows.some(item => ids.value.includes(item.id)) && !rows.every(item => ids.value.includes(item.id)),
        disabled: !rows.length, onChange: event => rows.forEach(item => toggle(item.id, event.target.checked)) }), '全选本页']),
      h('span', { role: 'status' }, '已选择 ' + ids.value.length + ' 项（单批最多100项）'),
      h('button', { type: 'button', onClick: clear }, '清空勾选'),
    ])
  }
  return { ids, toggle, clear, prune, toolbar }
}

export function memberCards(rows, selection) {
  return h('div', { class: 'selectable-member-grid' }, rows.map(item => h('label', {
    class: ['selectable-member-card', selection.ids.value.includes(item.id) ? 'selected' : ''], key: item.id,
  }, [
    h('input', { type: 'checkbox', checked: selection.ids.value.includes(item.id), onChange: event => selection.toggle(item.id, event.target.checked) }),
    h('span', { class: 'roster-avatar', 'aria-hidden': 'true' }, Array.from(item.display_name)[0]),
    h('span', [h('strong', item.display_name), h('small', item.department || item.department_name || '未分配部门'),
      h('small', '编号：' + (item.roster_id || item.id)),
      h('small', item.has_password_account ? '已开通成员账号' : item.enabled !== undefined ? item.enabled ? '已获审核权限' : '未获审核权限' : '成员档案')]),
  ])))
}
