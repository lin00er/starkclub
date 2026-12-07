import { h } from 'vue'

// 状态同时显示文字和颜色，便于区分，也避免仅依赖颜色传递信息。
export function statusBadge(status, label) {
  const tone = ({ pending: 'amber', approved: 'green', returned: 'green', done: 'green',
    rejected: 'red', overdue: 'red', doing: 'blue', review: 'amber', available: 'blue' })[status] || 'gray'
  return h('span', { class: ['business-status', 'tone-' + tone] }, [h('i', { 'aria-hidden': 'true' }), label || status])
}
