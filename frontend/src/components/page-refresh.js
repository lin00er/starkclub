import { inject,onActivated,onMounted,onUnmounted } from 'vue'
import {routeLocationKey}from'vue-router'

export const pageRefreshKey=Symbol('页面刷新')

// 首次只加载一次；返回缓存页时刷新业务数据，保留本地表单和筛选状态。
export function onPageRefresh(refresh) {
  const register=inject(pageRefreshKey,null)
  const localRoute=inject(routeLocationKey,null)
  const release=register?.(refresh,localRoute?.name)
  onUnmounted(()=>release?.())
  let firstActivation = true
  onMounted(refresh)
  onActivated(() => {
    if (firstActivation) firstActivation = false
    else refresh()
  })
}
