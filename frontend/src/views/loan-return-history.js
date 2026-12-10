import {clubApiUrl} from '../club-scope.js'
import { h, ref } from 'vue'
import { api } from '../api/index.js'
import { exportTables } from '../export.js'
import { onPageRefresh } from '../components/page-refresh.js'
import { useListControls } from '../components/list-controls.js'
import { previewButton } from '../components/file-preview.js'
import { statusBadge } from '../components/status-badge.js'

const labels = { pending: '待审批', approved: '归还通过', rejected: '归还退回' }
export default {
  setup() {
    const records = ref([]), error = ref(''), busy = ref(false)
    const controls = useListControls(() => records.value, item => [item.resource_name, item.display_name, item.department_name, item.note, item.review_note].join(' '), [
      { key: 'status', label: '归还状态', value: item => item.status, options: () => Object.entries(labels) },
      { key: 'department', label: '部门', value: item => String(item.department_id ?? 'none'), options: () => [...new Map(records.value.map(item => [String(item.department_id ?? 'none'), item.department_name || '未分配部门'])).entries()] },
      { key: 'member', label: '借用人', value: item => String(item.member_id), options: () => [...new Map(records.value.map(item => [String(item.member_id), item.display_name])).entries()] },
    ])
    async function refresh() {
      if (busy.value) return
      busy.value = true; error.value = ''
      try { records.value = await api('/loan-returns') } catch (failure) { error.value = failure.message }
      finally { busy.value = false }
    }
    onPageRefresh(refresh)
    const time = value => value ? new Date(value.replace(' ', 'T') + 'Z').toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '—'
    return () => {
      const rows = records.value
      const approved = rows.filter(item => item.status === 'approved')
      return h('section', { class: 'return-history-page compact-dashboard' }, [
        h('div', { class: 'section-heading' }, [h('div', [h('h2', '物资归还情况')]),
          null]),
        error.value ? h('p', { role: 'alert' }, error.value) : null,
        h('dl', { class: 'metrics' }, [['归还申请', rows.length], ['待审批', rows.filter(item => item.status === 'pending').length],
          ['归还通过', approved.length], ['已归还数量', approved.reduce((sum, item) => sum + item.quantity, 0)]].map(([label, count]) => h('div', { class: 'metric' }, [h('dt', label), h('dd', count)]))),
        h('section', { class: 'compact-details compact-table-panel' }, [h('div', { class: 'section-heading' }, [h('h2', '归还明细'),
          h('button', { type: 'button', onClick: () => exportTables('物资归还情况', { 归还: controls.filtered.value.map(({ files, can_review, ...row }) => row) }) }, '导出筛选结果')]),
          controls.controls('搜索物资、借用人或归还说明'),
          h('div', { class: 'table-scroll' }, h('table', [h('thead', h('tr', ['申请编号', '物资', '数量', '部门 / 借用人', '状态', '归还说明', '提交时间', '审核人 / 意见', '归还凭证'].map(label => h('th', label)))),
            h('tbody', controls.rows.value.map(item => h('tr', { key: item.id }, [h('td', '#' + item.id), h('td', item.resource_name), h('td', item.quantity),
              h('td', (item.department_name || '未分配') + ' · ' + item.display_name), h('td', statusBadge(item.status, labels[item.status])),
              h('td', { class: 'table-wrap' }, item.note), h('td', time(item.create_time)), h('td', { class: 'table-wrap' }, (item.reviewer_name || '尚未审核') + (item.review_note ? ' · ' + item.review_note : '')),
              h('td', item.files?.map(file => previewButton(file.name, clubApiUrl('/api/loan-return-files/') + file.id + '?preview=true')) || '无'),
            ]))),
          ])), controls.pagination(),
          !controls.rows.value.length ? h('p', { class: 'empty' }, busy.value ? '正在加载归还情况…' : '暂无符合条件的归还记录') : null,
        ]),
      ])
    }
  },
}
