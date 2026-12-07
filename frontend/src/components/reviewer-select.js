import { h, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { api } from '../api/index.js'

export default {
  props: { kind: String, activityId: [Number, String], departmentId: [Number, String] },
  setup(props) {
    const element = ref(null), options = ref([]), selected = ref(''), error = ref(''), loading = ref(false)
    let form, requestId = 0, scope = ''
    async function load(force = false) {
      const department = props.departmentId ?? form?.elements.namedItem('departmentId')?.value ?? ''
      const activity = props.activityId ?? form?.elements.namedItem('activityId')?.value ?? ''
      const params = new URLSearchParams({ kind: props.kind })
      if (department) params.set('departmentId', department)
      if (activity) params.set('activityId', activity)
      if (!force && scope === String(params)) return
      scope = String(params); const id = ++requestId
      options.value = []; selected.value = ''; loading.value = true; error.value = ''
      try { const rows = await api('/approval-reviewers?' + params); if (id === requestId) options.value = rows }
      catch (failure) { if (id === requestId) error.value = failure.message }
      finally { if (id === requestId) loading.value = false }
    }
    const reset = () => { selected.value = ''; nextTick(() => load(true)) }
    const validate = event => {
      if (loading.value || !selected.value) { event.preventDefault(); event.stopImmediatePropagation(); element.value?.querySelector('select')?.reportValidity() }
    }
    const changed = () => load()
    onMounted(() => { form = element.value?.closest('form'); form?.addEventListener('change', changed); form?.addEventListener('reset', reset); form?.addEventListener('submit', validate, true); load(true) })
    onUnmounted(() => { requestId++; form?.removeEventListener('change', changed); form?.removeEventListener('reset', reset); form?.removeEventListener('submit', validate, true) })
    watch(() => [props.kind, props.activityId, props.departmentId], () => load(true))
    return () => h('label', { class: 'reviewer-select', ref: element, title: '仅所选审核人处理，社长可兜底；仍遵守原审核权限' }, ['审核人',
      h('select', { name: 'reviewerId', required: true, value: selected.value, onChange: event => { selected.value = event.target.value } }, [
        h('option', { value: '' }, loading.value ? '加载审核人…' : '请选择审核人'), ...options.value.map(item => h('option', { value: item.id }, item.display_name + (item.department_name ? ' · ' + item.department_name : ''))),
      ]),
      error.value ? h('small', { role: 'alert' }, error.value) : !loading.value && !options.value.length ? h('small', '当前范围内没有可选审核人，请联系社长配置权限') : null,
      h('button', { type: 'button', disabled: loading.value, onClick: () => load(true) }, '刷新审核人'),
    ])
  },
}
