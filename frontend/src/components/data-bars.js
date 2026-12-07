import { h, ref } from 'vue'
import { ElDialog } from 'element-plus'

const DataChart = {
  props: { title: String, entries: { type: Array, required: true }, type: { type: String, default: 'bars' }, compact: Boolean },
  setup(props) {
    const expanded = ref(false)
    return () => {
      const colors = ['#6656da', '#169888', '#e7a13f', '#d56b82', '#5389ca', '#a473ce']
      const allEntries = props.entries.map((item, index) => ({ ...item, value: Math.max(0, Number(item.value) || 0), color: item.color || colors[index % colors.length] }))
      // 紧凑统计保留合计，完整分类在详情弹窗查看，避免类别过多挤占业务明细。
      const entries = props.compact && props.type !== 'line' && allEntries.length > 4
        ? [...allEntries.slice(0, 3), { label: '其余 ' + (allEntries.length - 3) + ' 项', value: allEntries.slice(3).reduce((sum, item) => sum + item.value, 0), color: '#97a1b3' }]
        : allEntries
      const maximum = Math.max(1, ...entries.map(item => item.value))
      const total = entries.reduce((sum, item) => sum + item.value, 0)
      const legend = () => h('ul', { class: 'chart-legend' }, entries.map(item => h('li', { key: item.label }, [
        h('span', { class: 'chart-dot', style: { background: item.color }, 'aria-hidden': 'true' }), h('span', { title: item.label }, item.label),
        h('strong', String(item.value)), h('small', total ? Math.round(item.value / total * 100) + '%' : '0%'),
      ])))
      let graphic
      if (props.type === 'donut') {
        let offset = 0
        const stops = entries.map(item => {
          const start = offset; offset += total ? item.value / total * 100 : 0
          return item.color + ' ' + start + '% ' + offset + '%'
        })
        graphic = h('div', { class: 'donut-layout' }, [h('div', { class: 'donut-chart', 'aria-hidden': 'true',
          style: { background: total ? 'conic-gradient(' + stops.join(',') + ')' : '#e8eaf0' } },
          h('div', { class: 'donut-center' }, [h('strong', String(total)), h('small', '合计')])), legend()])
      } else if (props.type === 'line') {
        const points = entries.map((item, index) => [24 + index / Math.max(1, entries.length - 1) * 432, 146 - item.value / maximum * 116])
        graphic = h('div', { class: 'line-chart' }, [
          h('svg', { viewBox: '0 0 480 180', role: 'img', 'aria-label': props.title + '趋势' }, [
            ...[0, 0.5, 1].map(ratio => h('g', [h('line', { x1: 24, x2: 456, y1: 146 - ratio * 116, y2: 146 - ratio * 116, stroke: '#e7e9f2', 'stroke-dasharray': '4 4' }), h('text', { x: 6, y: 150 - ratio * 116, 'font-size': 10, fill: '#69728a' }, String(Math.round(maximum * ratio)))])),
            total && points.length ? h('polygon', { points: [[24, 146], ...points, [points.at(-1)[0], 146]].map(point => point.join(',')).join(' '), fill: '#6656da12' }) : null,
            h('polyline', { points: points.map(point => point.join(',')).join(' '), fill: 'none', stroke: '#6656da', 'stroke-width': 3, 'stroke-linejoin': 'round' }),
            ...points.map(([x, y], index) => h('g', { key: entries[index].label }, [h('circle', { cx: x, cy: y, r: 4, fill: '#6656da' }), h('text', { x, y: y - 9, 'text-anchor': 'middle', 'font-size': 12, fill: '#31394e' }, String(entries[index].value)), h('text', { x, y: 172, 'text-anchor': 'middle', 'font-size': 11, fill: '#69728a' }, entries[index].label)])),
          ]),
          h('p', { class: 'chart-caption' }, '期间合计 ' + total + ' · 单日最高 ' + Math.max(0, ...entries.map(item => item.value))),
        ])
      } else if (props.type === 'segments') {
        graphic = h('div', [h('div', { class: 'segmented-chart', 'aria-hidden': 'true' }, entries.filter(item => item.value > 0).map(item => h('span', { key: item.label, style: { flex: item.value, background: item.color } }))), legend()])
      } else graphic = entries.map(item => h('div', { class: 'data-chart-row', key: item.label }, [
        h('span', { title: item.label }, item.label), h('div', { class: 'data-chart-track' }, h('span', {
          class: 'data-chart-fill', style: { width: (item.value / maximum * 100) + '%', background: item.color },
        })), h('strong', String(item.value)),
      ]))
      return h('section', { class: ['data-chart', { 'compact-chart': props.compact }], 'aria-label': props.title }, [
        h('h2', props.title),
        graphic,
        !total ? h('p', { class: 'empty' }, '暂无数据，新增记录后会自动更新。') : null,
        props.compact ? h('button', { type: 'button', class: 'chart-details-button', onClick: () => { expanded.value = true } }, '查看完整统计') : null,
        expanded.value ? h(ElDialog, { modelValue: true, 'onUpdate:modelValue': value => { expanded.value = value }, title: props.title, width: 'min(760px,94vw)', top: '6vh', class: 'statistics-detail-dialog' }, {
          default: () => h(DataChart, { title: props.title, entries: props.entries, type: props.type }),
        }) : null,
      ])
    }
  },
}
export default DataChart
