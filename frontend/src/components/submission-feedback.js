import { h } from 'vue'

export function submissionFeedback(message, error, busy = false) {
  if (!message && !error && !busy) return null
  return h('div', { class: ['submission-feedback', error ? 'failed' : busy ? 'processing' : 'success'], role: error ? 'alert' : 'status', 'aria-live': 'polite' }, [
    h('strong', error ? '提交未成功' : busy ? '正在提交，请稍候…' : '提交成功'),
    !busy ? h('p', error || message) : null,
  ])
}
