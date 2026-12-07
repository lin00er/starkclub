import { computed, h, onMounted, onUnmounted, ref } from 'vue'
import { api } from '../api/index.js'
import { useRouter } from 'vue-router'

const targetPages = Object.freeze({
  tasks: 'tasks', activities: 'activity-details', applications: 'recruitment-todos', loans: 'loans',
  reimbursements: 'reimbursement-history', documents: 'documents', plans: 'activity-plan-review',
})

export function notificationTarget(item) {
  const name = Object.hasOwn(targetPages, item.target_type) ? targetPages[item.target_type] : null
  if (!name || item.target_id == null) return null
  const query = { id: String(item.target_id) }
  if (item.target_type === 'plans') query.activityId = String(item.target_id)
  if (item.target_type === 'loans') query.tab = 'inventory'
  if (item.target_type === 'reimbursements') query.tab = 'expenses'
  return { name, query }
}

export default {
  setup() {
    const router = useRouter(), items = ref([]), open = ref(false), error = ref(''), busy = ref(false)
    const unread = computed(() => items.value.filter(item => !item.read_at))
    let refreshVersion = 0, timer
    async function refresh() {
      const version = ++refreshVersion
      try {
        const data = await api('/notifications?unreadOnly=true')
        if (version !== refreshVersion) return
        items.value = data
        error.value = ''
      } catch (failure) { if (version === refreshVersion) error.value = failure.message }
    }
    async function markRead(item) {
      if (busy.value) return false
      const throughId = unread.value.reduce((latest, row) => Math.max(latest, row.id), 0)
      if (!item && !throughId) return false
      busy.value = true; error.value = ''; ++refreshVersion
      try {
        if (item) await api('/notifications/' + item.id, 'PUT')
        else await api('/notifications/read-batches', 'POST', { throughId })
        items.value = items.value.filter(row => item ? row.id !== item.id : row.id > throughId)
        await refresh()
        return true
      } catch (failure) { error.value = failure.message; return false }
      finally { busy.value = false }
    }
    onMounted(() => { refresh(); timer = setInterval(() => { if (!busy.value) refresh() }, 30000) })
    onUnmounted(() => { ++refreshVersion; clearInterval(timer) })
    return () => h('div', { class: 'notifications-menu' }, [
      h('button', { class: 'notifications-trigger', 'aria-label': unread.value.length ? '通知，' + unread.value.length + '条未读' : '通知，无未读消息', 'aria-expanded': open.value, onClick: () => {
        open.value = !open.value
        if (open.value && !busy.value) refresh()
      } }, ['通知', unread.value.length ? h('span', { class: 'notification-dot', 'aria-hidden': 'true' }) : null]),
      open.value ? h('section', { class: 'notifications-popup', 'aria-label': '消息通知' }, [
        h('header', { class: 'notifications-heading' }, [h('h3', '未读通知' + (unread.value.length ? ' · ' + unread.value.length : '')),
          h('button', { type: 'button', disabled: busy.value || !unread.value.length, onClick: () => markRead() }, busy.value ? '处理中…' : '全部已读')]),
        error.value ? h('p', { role: 'alert' }, [error.value, h('button', { type: 'button', disabled: busy.value, onClick: refresh }, '重试')]) : null,
        unread.value.length ? h('ul', unread.value.map(item => h('li', { key: item.id }, [
          h('p', item.message),
          h('div', { class: 'notification-actions' }, [
            notificationTarget(item) ? h('button', { disabled: busy.value, onClick: async () => {
              if (!await markRead(item)) return
              try {
                await router.push(notificationTarget(item))
                open.value = false
              } catch (failure) { error.value = failure.message }
            } }, '查看相关事务') : null,
            h('button', { disabled: busy.value, onClick: () => markRead(item) }, '标为已读'),
          ]),
        ]))) : h('p', { class: 'notifications-empty' }, '暂无未读通知'),
      ]) : null,
    ])
  },
}
