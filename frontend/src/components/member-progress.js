import { computed, h, ref } from 'vue'
import { hasFeature } from './feature-access.js'
import { statusBadge } from './status-badge.js'

const taskLabels = { pending: '待接收', doing: '进行中', review: '待验收', done: '已完成', rejected: '需补交' }
const tabs = [['activities', '近期活动', 'activities.read'], ['tasks', '任务情况', 'tasks.read'], ['attendance', '考勤情况', 'checkins.manage']]
const recordTime = value => {
  if (typeof value === 'number') return value * 1000
  const normalized = String(value || '').replace(' ', 'T')
  return Date.parse(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(normalized) ? normalized + 'Z' : normalized) || 0
}
function dateTime(value) {
  const time = recordTime(value)
  return time ? new Date(time).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '未记录时间'
}

// 仅关联本人组织、获派任务或实际签到的可见活动，不把部门活动推断为个人参加记录。
export function memberProgress(memberId, activities, tasks, records) {
  const ownTasks = tasks.filter(item => item.assignee_id === memberId)
    .sort((left, right) => recordTime(right.update_time || right.create_time) - recordTime(left.update_time || left.create_time) || right.id - left.id)
  const attendance = records.filter(item => item.member_id === memberId)
    .sort((left, right) => recordTime(right.create_time) - recordTime(left.create_time) || right.id - left.id)
  const taskActivities = new Set(ownTasks.map(item => item.activity_id))
  const attendedActivities = new Set(attendance.map(item => item.activity_id))
  const related = activities.filter(item => item.organizer_id === memberId || taskActivities.has(item.id) || attendedActivities.has(item.id))
    .map(item => ({ ...item, relations: [item.organizer_id === memberId ? '组织者' : '', taskActivities.has(item.id) ? '有分工任务' : '', attendedActivities.has(item.id) ? '已签到' : ''].filter(Boolean) }))
    .sort((left, right) => right.start_at - left.start_at || right.id - left.id)
  return { activities: related, tasks: ownTasks, attendance }
}

export default {
  props: { member: Object, account: Object, activities: Array, tasks: Array, attendance: Object, errors: Object },
  setup(props) {
    const activeTab = ref('activities')
    const data = computed(() => memberProgress(props.member.id, props.activities, props.tasks, props.attendance.records))
    const allowed = code => hasFeature(props.account, code, true)
    return () => {
      const [key, label, code] = tabs.find(([key]) => key === activeTab.value)
      const rows = data.value[key]
      const counts = [['关联活动', 'activities', 'activities.read'], ['任务总数', 'tasks', 'tasks.read'], ['实际签到', 'attendance', 'checkins.manage']]
      return h('section', { class: 'profile-panel member-progress', 'aria-label': '成员近期动态' }, [
        h('h2', '近期动态'),
        h('p', { class: 'member-progress-hint' }, '仅展示当前权限内的记录；有关联任务不代表已参加，未签到不据此判定缺勤。'),
        h('dl', { class: 'member-progress-metrics' }, counts.map(([title, field, feature]) => h('div', [h('dt', title), h('dd', !allowed(feature) ? '无权限' : props.errors[field] ? '加载失败' : data.value[field].length)]))),
        h('nav', { class: 'member-progress-tabs', 'aria-label': '成员动态分类' }, tabs.map(([value, title]) => h('button', { type: 'button', 'aria-pressed': key === value, onClick: () => { activeTab.value = value } }, title))),
        !allowed(code) ? h('p', { class: 'empty' }, '暂无查看' + label + '的权限') : props.errors[key] ? h('p', { role: 'alert' }, props.errors[key] + '，请使用右上角刷新重试') : [
          h('p', { class: 'member-progress-hint' }, '共 ' + rows.length + ' 条，按最近时间展示最多 10 条。' + (key === 'tasks' ? '已完成 ' + rows.filter(item => item.status === 'done').length + ' 项。' : '')),
          rows.length ? h('div', { class: 'member-progress-scroll', tabindex: 0, role: 'region', 'aria-label': label + '记录' }, h('ul', { class: 'member-progress-list' }, rows.slice(0, 10).map(item => h('li', { key: item.id }, [
            h('div', [h('strong', key === 'attendance' ? item.activity_title : item.title),
              h('small', key === 'activities' ? dateTime(item.start_at) + ' · ' + item.location : key === 'tasks' ? '截止 ' + dateTime(item.deadline) : '签到 ' + dateTime(item.create_time) + ' · ' + (item.location || '未记录地点')),
              key === 'activities' ? h('small', item.relations.join(' · ')) : null,
              key === 'tasks' && item.overdue ? h('small', { class: 'overdue-label' }, '已逾期') : null,
            ]),
            key === 'tasks' ? statusBadge(item.status, taskLabels[item.status]) : key === 'attendance' ? statusBadge('done', '已签到')
              : statusBadge(item.status === 'approved' ? item.end_at <= Date.now() / 1000 ? 'done' : 'doing' : item.status, item.status === 'approved' ? item.end_at <= Date.now() / 1000 ? '已结束' : item.start_at > Date.now() / 1000 ? '即将举办' : '进行中' : item.status === 'pending' ? '待审批' : '已退回'),
            key === 'activities' ? h('a', { href: '#/activities/details?id=' + item.id }, '查看活动') : key === 'tasks' ? h('a', { href: '#/tasks?id=' + item.id }, '查看任务') : null,
          ])))) : h('p', { class: 'empty' }, '暂无可见的' + label + '记录'),
        ],
      ])
    }
  },
}
