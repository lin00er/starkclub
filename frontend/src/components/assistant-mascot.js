import { h } from 'vue'

// 共用矢量形象，兼容侧栏、悬浮入口和聊天头像。
export default {
  setup: () => () => h('svg', { class: 'assistant-mascot', viewBox: '0 0 48 48', fill: 'none', 'aria-hidden': 'true' }, [
    h('path', { d: 'M24 7V4m-2 0h4', stroke: '#8B70D4', 'stroke-width': 2.5, 'stroke-linecap': 'round' }),
    h('rect', { x: 6, y: 12, width: 36, height: 29, rx: 12, fill: '#EDE5FF', stroke: '#8B70D4', 'stroke-width': 2 }),
    h('path', { d: 'M12 12v-1a4 4 0 0 1 4-4h16a4 4 0 0 1 4 4v1', fill: '#FFF4CF', stroke: '#8B70D4', 'stroke-width': 2 }),
    h('path', { d: 'M18 10h12', stroke: '#D4BE89', 'stroke-width': 1.5, 'stroke-linecap': 'round' }),
    h('circle', { cx: 17, cy: 25, r: 2.3, fill: '#58418E' }), h('circle', { cx: 31, cy: 25, r: 2.3, fill: '#58418E' }),
    h('ellipse', { cx: 12.5, cy: 30, rx: 3, ry: 1.7, fill: '#F4B7CC' }), h('ellipse', { cx: 35.5, cy: 30, rx: 3, ry: 1.7, fill: '#F4B7CC' }),
    h('path', { d: 'M20 30q4 5 8 0', stroke: '#58418E', 'stroke-width': 2, 'stroke-linecap': 'round' }),
    h('path', { d: 'm8 36-4 3m36-3 4 3', stroke: '#8B70D4', 'stroke-width': 2.5, 'stroke-linecap': 'round' }),
  ]),
}
