import { defineComponent, h, provide, shallowReactive, watch } from 'vue'
import { routeLocationKey, useRoute } from 'vue-router'

export const pageCacheName = name => 'WorkspacePage_' + name

export function cachedPage(page) {
  return async () => {
    const loaded = await page.load()
    return defineComponent({
      name: pageCacheName(page.name),
      inheritAttrs: false,
      setup(_, { attrs }) {
        const route = useRoute()
        const localRoute = shallowReactive({ ...route })
        // 缓存页保留自己的查询条件，其他页面切换不会触发它的路由筛选。
        watch(() => route.fullPath, () => {
          if (route.name === page.name) Object.assign(localRoute, route)
        }, { flush: 'sync' })
        provide(routeLocationKey, localRoute)
        return () => h(loaded.default, attrs)
      },
    })
  }
}
