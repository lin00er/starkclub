import { computed, h, ref } from 'vue'

// 对当前已授权数据做本地筛选和分页，保留既有接口返回结构。
export function useListControls(source, describe, filters = []) {
  const query = ref('')
  const selected = ref(Object.fromEntries(filters.map(filter => [filter.key, ''])))
  const page = ref(1)
  const pageSize = ref(20)
  const jumpPage = ref('')
  const filtered = computed(() => {
    const term = query.value.trim().toLocaleLowerCase()
    return source().filter(item => (!term || describe(item).toLocaleLowerCase().includes(term)) &&
      filters.every(filter => !selected.value[filter.key] || (Array.isArray(filter.value(item))?filter.value(item).map(String).includes(selected.value[filter.key]):String(filter.value(item)) === selected.value[filter.key])))
  })
  const pageCount = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize.value)))
  const currentPage = computed(() => Math.min(page.value, pageCount.value))
  const rows = computed(() => filtered.value.slice((currentPage.value - 1) * pageSize.value, currentPage.value * pageSize.value))
  function reset() {
    query.value = ''
    selected.value = Object.fromEntries(filters.map(filter => [filter.key, '']))
    page.value = 1
  }
  function controls(placeholder = '搜索', {searchable = true} = {}) {
    return h('div', { class: 'list-controls' }, [
      searchable ? h('label', ['搜索', h('input', {
        type: 'search', placeholder, value: query.value, onInput: event => { query.value = event.target.value; page.value = 1 },
      })]) : null,
      ...filters.map(filter => h('label', { key: filter.key }, [filter.label, h('select', {
        value: selected.value[filter.key], onChange: event => { selected.value[filter.key] = event.target.value; page.value = 1 },
      }, [h('option', { value: '' }, '全部'), ...filter.options().map(([value, label]) => h('option', { value, key: value }, label))])])),
      h('button', { type: 'button', onClick: reset }, '清空筛选'),
    ])
  }
  function pagination() {
    return h('nav', { class: 'list-pagination', 'aria-label': '列表分页' }, [
      h('span', { role: 'status' }, '共 ' + filtered.value.length + ' 条 · 第 ' + currentPage.value + ' / ' + pageCount.value + ' 页'),
      h('label', ['每页条数', h('select', { value: pageSize.value, onChange: event => {
        const size = Number(event.target.value)
        if ([10, 20, 50, 100].includes(size)) { pageSize.value = size; page.value = 1 }
      } }, [10, 20, 50, 100].map(size => h('option', { value: size }, size + ' 条 / 页')))]),
      h('form', { class: 'page-jump', onSubmit: event => {
        event.preventDefault()
        const target = Number(jumpPage.value)
        if (Number.isInteger(target) && target >= 1 && target <= pageCount.value) { page.value = target; jumpPage.value = '' }
      } }, [h('label', ['跳至', h('input', { type: 'number', required: true, min: 1, max: pageCount.value, step: 1,
        class: 'page-number-input', 'aria-label': '目标页码', value: jumpPage.value, onInput: event => { jumpPage.value = event.target.value } }), '页']),
        h('button', { type: 'submit' }, '跳转')]),
      h('button', { type: 'button', disabled: currentPage.value <= 1, onClick: () => { page.value = currentPage.value - 1 } }, '上一页'),
      h('button', { type: 'button', disabled: currentPage.value >= pageCount.value, onClick: () => { page.value = currentPage.value + 1 } }, '下一页'),
    ])
  }
  return { rows, filtered, controls, pagination, reset, selected, pageSize, page }
}
