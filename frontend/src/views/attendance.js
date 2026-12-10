import PageFilterReset from '../components/page-filter-reset.js'
import { h, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { api } from '../api/index.js'
import { exportTables } from '../export.js'
import { useListControls } from '../components/list-controls.js'
import DepartmentGroups from '../components/department-groups.js'
import { onPageRefresh } from '../components/page-refresh.js'

function table(columns, rows) {
  return h('div', { class: 'table-scroll compact-details' }, [h('table', [
    h('thead', [h('tr', columns.map(([label]) => h('th', label)))]),
    h('tbody', rows.map(item => h('tr', { key: item.id }, columns.map(([, render]) => h('td', render(item)))))),
  ])])
}

export default {
  setup() {
    const route = useRoute()
    const tab = ref(route.query.activityId ? 'records' : 'members')
    watch(() => route.query.activityId, id => { if (id) tab.value = 'records' })
    const members = ref([]), records = ref([]), error = ref(''), busy = ref(false)
    const controls = useListControls(() => records.value.filter(item => !route.query.activityId || String(item.activity_id) === String(route.query.activityId)),
      item => [item.display_name, item.department_name, item.activity_title].join(' '), [
        { key: 'department', label: '部门', value: item => String(item.department_id),
          options: () => [...new Map(members.value.filter(item => item.department_id != null).map(item => [String(item.department_id), item.department_name])).entries()] },
        { key: 'member', label: '成员', value: item => String(item.member_id), options: () => members.value.map(item => [String(item.id), item.display_name]) },
        { key: 'activity', label: '活动', value: item => String(item.activity_id),
          options: () => [...new Map(records.value.map(item => [String(item.activity_id), item.activity_title])).entries()] },
      ])
    const memberControls = useListControls(() => members.value, item => [item.display_name, item.department_name].join(' '))
    async function refresh() {
      if (busy.value) return
      busy.value = true; error.value = ''
      try { const data = await api('/attendance-records'); members.value = data.members; records.value = data.records }
      catch (failure) { error.value = failure.message }
      finally { busy.value = false }
    }
    onPageRefresh(refresh)
    return () => h('section', { class: 'compact-dashboard' }, [
      error.value ? h('p', { role: 'alert' }, error.value) : null,

      h('dl', { class: 'metrics' }, [['签到总次数', records.value.length], ['有签到的成员', members.value.filter(item => item.attendance_count > 0).length],
        ['有签到的活动', new Set(records.value.map(item => item.activity_id)).size]].map(([label, count]) =>
        h('div', { class: 'metric' }, [h('dt', label), h('dd', count)]))),
      h('nav', { class: 'approval-tabs', 'aria-label': '出勤明细分类' }, [['members','成员出勤汇总'],['records','签到明细']].map(([key,label]) => h('button', { type: 'button', 'aria-pressed': tab.value === key, onClick: () => { tab.value = key } }, label))),
      tab.value === 'members' ? [
      memberControls.controls('搜索成员或部门'),
      h('div', { class: 'compact-details', tabindex: 0, role: 'region', 'aria-label': '成员出勤明细' }, h(DepartmentGroups, { rows: memberControls.rows.value, allRows: memberControls.filtered.value }, { default: ({ rows }) =>
        table([['成员', item => item.display_name], ['累计签到次数', item => item.attendance_count]], rows) })),
      memberControls.pagination(),
      ] : [
      route.query.activityId ? h(PageFilterReset,{label:'返回全部出勤记录'}) : null,
      controls.controls('搜索成员、部门、活动'),
      h('button', { onClick: () => exportTables('出勤明细', { 签到: controls.filtered.value }) }, '导出筛选后的签到明细'),
      table([['成员', item => item.display_name], ['部门', item => item.department_name || '未分配'], ['活动', item => item.activity_title],
        ['地点', item => item.location], ['签到时间', item => item.create_time]], controls.rows.value),
      controls.pagination(),
      !controls.rows.value.length ? h('p', { class: 'empty' }, '暂无符合条件的签到记录') : null,
      ],
    ])
  },
}
