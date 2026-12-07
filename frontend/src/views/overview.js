import { h, onMounted, ref } from 'vue'
import { api } from '../api/index.js'
import { onPageRefresh } from '../components/page-refresh.js'
import DataBars from '../components/data-bars.js'

export default {
  emits: ['navigate'],
  setup(_, { emit }) {
    const summary = ref(null)
    const error = ref('')
    const busy = ref(false)
    async function refresh() {
      if (busy.value) return
      busy.value = true
      error.value = ''
      try {
        const [members, tasks, activities, notices] = await Promise.all([
          api('/members'), api('/tasks'), api('/activities'), api('/notifications'),
        ])
        summary.value = { members, tasks, activities, notices }
      } catch (failure) {
        error.value = failure.message
      } finally {
        busy.value = false
      }
    }
    onPageRefresh(refresh)

    return () => {
      const data = summary.value
      return h('div', { class: 'overview compact-dashboard preserve-dashboard' }, [
        h('section', { class: 'hero-panel' }, [
          h('div', [
            h('h2', '社团工作概览'),

          ]),
          h('button', { class: 'primary', onClick: () => emit('navigate', 'activities') }, '打开任务与活动'),
        ]),
        error.value ? h('p', { role: 'alert' }, error.value) : null,

        busy.value ? h('p', { role: 'status' }, '正在加载概览…') : null,
        h('dl', { class: 'metrics' }, [
          ['在职成员', data?.members.filter(item => item.active).length],
          ['待验收任务', data?.tasks.filter(item => item.status === 'review').length],
          ['待审批活动', data?.activities.filter(item => item.status === 'pending').length],
          ['未读通知', data?.notices.filter(item => !item.read_at).length],
        ].map(([label, count]) => h('div', { class: 'metric', key: label }, [
          h('dt', label), h('dd', count ?? '—'),
        ]))),
        data ? h('div', { class: 'dashboard-charts' }, [
          h(DataBars, { title: '任务进度分布', type: 'donut', entries: Object.entries({ pending: '待接收', doing: '进行中', review: '待验收', done: '已完成', rejected: '需补交' })
            .map(([status, label]) => ({ label, value: data.tasks.filter(item => item.status === status).length })) }),
          h(DataBars, { title: '未来 7 天活动', type: 'line', entries: Array.from({ length: 7 }, (_, index) => {
            const start = new Date(); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() + index)
            const end = new Date(start); end.setDate(end.getDate() + 1)
            return { label: start.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' }),
              value: data.activities.filter(item => item.status === 'approved' && item.start_at * 1000 >= start && item.start_at * 1000 < end).length, color: '#0e9384' }
          }) }),
          h(DataBars, { title: '活动状态密度', type: 'segments', entries: Object.entries({ pending: '待审批', approved: '已通过', rejected: '已退回' }).map(([status, label]) => ({ label, value: data.activities.filter(item => item.status === status).length, color: status === 'approved' ? '#0e9384' : status === 'rejected' ? '#d56b6b' : '#e28b45' })) }),
        ]) : null,
        h('section', { class: 'table-panel compact-details compact-table-panel' }, [
          h('h2', '近期任务'),
          data?.tasks.length ? h('div', { class: 'table-scroll' }, h('table', [
            h('thead', h('tr', ['任务', '执行人', '截止时间', '状态'].map(label =>
              h('th', { scope: 'col', key: label }, label)))),
            h('tbody', data.tasks.slice(0, 8).map(item => h('tr', { key: item.id }, [
              h('td', item.title), h('td', item.assignee_name),
              h('td', new Date(item.deadline * 1000).toLocaleString()),
              h('td', h('span', { class: ['status-chip', item.status === 'done' ? 'resolved' : ''] },
                item.overdue ? '已超期' : ({
                  pending: '待接收', doing: '进行中', review: '待验收', done: '已完成', rejected: '需补交',
                })[item.status])),
            ]))),
          ])) : h('p', { class: 'empty' }, data ? '暂无任务' : error.value ? '暂时无法加载任务' : '正在加载任务'),
        ]),
      ])
    }
  },
}
