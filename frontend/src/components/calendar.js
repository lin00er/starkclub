import { h, ref } from 'vue'

const weekdays = ['一', '二', '三', '四', '五', '六', '日']

export default {
  emits: ['open'],
  props: { activities: { type: Array, required: true } },
  setup(props, { emit }) {
    const today = new Date()
    const month = ref(new Date(today.getFullYear(), today.getMonth(), 1))

    function move(amount) {
      month.value = new Date(month.value.getFullYear(), month.value.getMonth() + amount, 1)
    }

    return () => {
      const year = month.value.getFullYear()
      const number = month.value.getMonth()
      const offset = (month.value.getDay() + 6) % 7
      const count = new Date(year, number + 1, 0).getDate()
      const entries = Object.groupBy(props.activities.filter(item => {
        const date = new Date(item.start_at * 1000)
        return date.getFullYear() === year && date.getMonth() === number
      }), item => new Date(item.start_at * 1000).getDate())

      return h('section', { class: 'calendar' }, [
        h('div', { class: 'calendar-controls' }, [
          h('button', { onClick: () => move(-1) }, '上月'),
          h('h3', year + ' 年 ' + (number + 1) + ' 月'),
          h('button', { onClick: () => move(1) }, '下月'),
        ]),
        h('div', { class: 'calendar-grid' }, [
          ...weekdays.map(day => h('span', { class: 'weekday', key: day }, '周' + day)),
          ...Array.from({ length: offset }, (_, index) => h('span', { class: 'calendar-day', key: 'empty-' + index })),
          ...Array.from({ length: count }, (_, index) => {
            const day = index + 1
            return h('div', { class: 'calendar-day', key: day }, [
              h('time', { datetime: [year, String(number + 1).padStart(2, '0'), String(day).padStart(2, '0')].join('-') }, day),
              ...(entries[day] || []).map(item => h('button', { class: 'calendar-event', key: item.id, onClick: () => emit('open', item.id) }, item.title)),
            ])
          }),
        ]),
      ])
    }
  },
}
