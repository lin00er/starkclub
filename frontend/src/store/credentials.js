import { ref } from 'vue'

const protectedBatches = new Set()

export function confirmCredentialLoss(pageName) {
  const batches = [...protectedBatches].filter(batch => !pageName || batch.pageName === pageName)
  if (batches.some(batch => batch.busy?.())) return false
  return !batches.some(batch => batch.pending()) || window.confirm(batches.find(batch=>batch.pending())?.warning||'当前批次初始密码尚未导出，关闭页面或退出后无法再次查询。确认继续？')
}

export function protectCredentialBatch(batch) {
  protectedBatches.add(batch)
  return () => protectedBatches.delete(batch)
}

// 初始密码仅保留在当前页面内存中，不写入浏览器持久存储。
export function createCredentialBatch() {
  const accounts = ref([])
  const exported = ref(false)
  return {
    accounts,
    exported,
    pending: () => accounts.value.length > 0 && !exported.value,
    replace(next) {
      if (accounts.value.length && !exported.value) throw new Error('请先导出当前批次的初始账号')
      accounts.value = next
      exported.value = false
    },
  }
}
