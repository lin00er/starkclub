import { computed, ref } from 'vue'

// 仅保存当前登录期间的页面地址与标题，不持久化表单、聊天或账号密码。
export function createPageTabs() {
  const items = ref([]), history = ref([]), position = ref(-1)
  let movingTo = null
  const canBack = computed(() => position.value > 0)
  const canForward = computed(() => position.value >= 0 && position.value < history.value.length - 1)
  function visit(route) {
    if (!route.meta?.page || !route.name) return
    const entry = { name: route.name, fullPath: route.fullPath, label: route.meta.label }
    const found = items.value.find(item => item.name === entry.name)
    if (found) Object.assign(found, entry)
    // 新页面始终追加到末尾；与历史记录分开保存，切换时不重排标签。
    else items.value.push({ ...entry })
    if (movingTo !== null && history.value[movingTo]?.fullPath === entry.fullPath) {
      position.value = movingTo
      return
    }
    if (history.value[position.value]?.fullPath === entry.fullPath) return
    history.value = [...history.value.slice(0, position.value + 1), entry]
    position.value = history.value.length - 1
  }
  async function move(delta, navigate) {
    const next = position.value + delta
    if (movingTo !== null || next < 0 || next >= history.value.length) return
    movingTo = next
    try { await navigate(history.value[next].fullPath) }
    finally { movingTo = null }
  }
  function closeTarget(name, activeName, fallback) {
    if (name !== activeName) return null
    const recent = history.value.slice(0, position.value).reverse().find(item => item.name !== name && items.value.some(tab => tab.name === item.name))
    return recent?.fullPath || items.value.find(item => item.name !== name)?.fullPath || fallback
  }
  function remove(name, activePath) {
    items.value = items.value.filter(item => item.name !== name)
    history.value = history.value.filter(item => item.name !== name)
    position.value = history.value.map(item => item.fullPath).lastIndexOf(activePath)
    if (position.value < 0 && history.value.length) position.value = history.value.length - 1
  }
  function reorder(name, targetName, after = false) {
    if (name === targetName) return
    const source = items.value.find(item => item.name === name)
    if (!source || !items.value.some(item => item.name === targetName)) return
    const ordered = items.value.filter(item => item.name !== name)
    const target = ordered.findIndex(item => item.name === targetName)
    ordered.splice(target + Number(after), 0, source)
    items.value = ordered
  }
  return { items, canBack, canForward, visit, move, closeTarget, remove, reorder }
}
