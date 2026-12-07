import { h, ref } from 'vue'

export function groupDepartments(rows) {
  const groups = new Map()
  for (const item of rows) {
    const key = String(item.department_id ?? 'unassigned')
    if (!groups.has(key)) groups.set(key, { key, name: item.department || item.department_name || '未分配部门', rows: [] })
    groups.get(key).rows.push(item)
  }
  return [...groups.values()]
}

export default {
  props: { rows: { type: Array, required: true }, allRows: { type: Array, default: () => [] } },
  setup(props, { slots }) {
    const expanded = ref(new Set())
    return () => {
      const groups = groupDepartments(props.rows)
      const totals = new Map(groupDepartments(props.allRows).map(group => [group.key, group.rows.length]))
      return h('div', { class: 'department-groups' }, [
        h('div', { class: 'department-group-actions' }, [
          h('button', { type: 'button', onClick: () => { expanded.value = new Set(groups.map(group => group.key)) } }, '展开本页全部部门'),
          h('button', { type: 'button', onClick: () => { expanded.value = new Set() } }, '收起全部部门'),
        ]),
        ...groups.map(group => h('details', { key: group.key, class: 'department-group', open: expanded.value.has(group.key),
          onToggle: event => { const next = new Set(expanded.value); event.target.open ? next.add(group.key) : next.delete(group.key); expanded.value = next } }, [
          h('summary', [h('span', { class: 'department-card-icon', 'aria-hidden': 'true' }, '▦'),
            h('strong', group.name), h('span', '本页 ' + group.rows.length + ' 人 · 筛选共 ' + (totals.get(group.key) ?? group.rows.length) + ' 人'),
            h('small', '点击展开 / 收起成员')]),
          h('div', { class: 'department-group-body' }, slots.default?.({ rows: group.rows })),
        ])),
        !groups.length ? h('p', { class: 'empty' }, '暂无符合条件的成员') : null,
      ])
    }
  },
}
