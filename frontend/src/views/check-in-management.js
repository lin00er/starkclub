import { h, ref, computed, watch } from 'vue'
import { useRoute } from 'vue-router'
import QRCode from 'qrcode'
import { api } from '../api/index.js'
import { onPageRefresh } from '../components/page-refresh.js'
import { submissionFeedback } from '../components/submission-feedback.js'
import AmapPicker from '../components/amap-picker.js'

const activityStatusLabels = { approved: '已批准', pending: '待批准', rejected: '已退回' }
function localTime(value) {
  const date = new Date(value * 1000)
  return new Date(date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
function settingsDraft(activity) {
  return {
    startAt: localTime(activity.check_in_start), endAt: localTime(activity.check_in_end),
    latitude: activity.latitude ?? '', longitude: activity.longitude ?? '',
    radiusMeters: activity.radius_meters || 500, placeName: activity.place_name || activity.location,
    coordinateSystem: 'wgs84',
  }
}

export default {
  setup() {
    const route = useRoute()
    const activities = ref([]), selected = ref(String(route.query.activityId || '')), draft = ref(null)
    const qr = ref(''), busy = ref(false), error = ref(''), notice = ref(''), dirty = ref(false)
    const current = computed(() => activities.value.find(item => String(item.id) === selected.value))
    const canGenerateCode = computed(() => !busy.value && !dirty.value && current.value?.status === 'approved' && current.value.latitude != null && current.value.longitude != null)
    let selectionVersion = 0

    function choose(id) {
      ++selectionVersion
      selected.value = String(id || '')
      qr.value = error.value = notice.value = ''
      dirty.value = false
      draft.value = current.value ? settingsDraft(current.value) : null
    }
    function updateDraft(values) {
      if (busy.value || !draft.value) return
      Object.assign(draft.value, values)
      qr.value = ''
      dirty.value = true
    }
    async function refresh() {
      const version = selectionVersion
      const rows = await api('/check-in-management')
      if (version !== selectionVersion) return
      activities.value = rows
      if (!current.value && selected.value) {
        // 活动消失或权限变化时移除旧草稿，不继续展示不可操作的地点。
        choose(selected.value)
      } else if (!dirty.value) {
        if (!selected.value) choose(rows[0]?.id)
        else {
          const nextDraft = settingsDraft(current.value)
          if (JSON.stringify(nextDraft) !== JSON.stringify(draft.value)) {
            ++selectionVersion
            qr.value = ''
          }
          draft.value = nextDraft
        }
      }
      return true
    }
    async function run(action) {
      if (busy.value) return
      busy.value = true
      error.value = notice.value = ''
      const version = selectionVersion
      try { await action() }
      catch (failure) { if (version === selectionVersion) error.value = failure.message }
      finally { busy.value = false }
    }
    async function saveSettings() {
      const id = selected.value, version = selectionVersion, values = { ...draft.value }
      if (values.latitude === '' || values.longitude === '' || values.latitude == null || values.longitude == null) {
        throw new Error('请先在高德地图选择签到地点')
      }
      await api('/activities/' + id + '/check-in-settings', 'PUT', {
        startAt: new Date(values.startAt).getTime() / 1000, endAt: new Date(values.endAt).getTime() / 1000,
        latitude: Number(values.latitude), longitude: Number(values.longitude), radiusMeters: Number(values.radiusMeters),
        placeName: values.placeName, coordinateSystem: values.coordinateSystem,
      })
      if (version !== selectionVersion) return
      dirty.value = false
      qr.value = ''
      // 以保存后的服务端WGS84地点重建草稿，避免重复提交时再次换算。
      const refreshed = await refresh()
      if (refreshed && selected.value === id) notice.value = '签到时间与地点已保存，请生成新的签到码'
    }
    async function generateCode() {
      const id = selected.value, version = selectionVersion
      const data = await api('/activities/' + id + '/check-in-codes', 'POST')
      const image = await QRCode.toDataURL(data.checkInCode)
      if (version !== selectionVersion) return
      qr.value = image
      notice.value = '新签到码已生成，旧码已失效'
    }
    onPageRefresh(() => run(refresh))
    watch(() => route.query.activityId, id => { if (id) choose(id) })

    function field(label, name, type, options = {}) {
      return h('label', [label, h('input', {
        type, value: draft.value[name], required: true, disabled: busy.value, ...options,
        onInput: event => updateDraft({ [name]: event.target.value }),
      })])
    }
    return () => h('section', [
      h('h2', '活动签到管理'), h('p', '在高德地图点击签到地点，或搜索地址后选点，再保存时间与签到范围（默认500米）。修改后旧签到码失效，需重新生成。'),
      h('label', ['选择活动', h('select', { value: selected.value, disabled: busy.value, onChange: event => choose(event.target.value) }, [
        h('option', { value: '' }, '请选择'), ...activities.value.map(item => h('option', { value: item.id }, item.title + ' · ' + activityStatusLabels[item.status])),
      ])]),
      draft.value ? h('form', { onSubmit: event => { event.preventDefault(); return run(saveSettings) } }, [
        field('签到开始', 'startAt', 'datetime-local', { step: 60 }), field('签到结束', 'endAt', 'datetime-local', { step: 60 }), field('签到地点名称', 'placeName', 'text', { maxlength: 200 }),
        h(AmapPicker, { key: selected.value, latitude: draft.value.latitude, longitude: draft.value.longitude,
          coordinateSystem: draft.value.coordinateSystem, radiusMeters: draft.value.radiusMeters, disabled: busy.value, onSelect: updateDraft }),
        field('签到半径（米）', 'radiusMeters', 'number', { min: 30, max: 5000, step: 1 }),
        h('button', { disabled: busy.value || current.value?.status !== 'approved' }, '保存签到设置'), submissionFeedback(notice.value, error.value, busy.value),
      ]) : null,
      current.value ? h('section', { class: 'functional-panel' }, [
        h('h2', '签到码与签到情况'), dirty.value ? h('p', { role: 'status' }, '签到地点或时间已修改，请先保存设置，再生成签到码。') : null,
        h('p', '已签到 ' + current.value.attendance_count + ' 人'),
        h('button', { type: 'button', disabled: !canGenerateCode.value, onClick: () => { if (canGenerateCode.value) return run(generateCode) } }, '生成 / 更新签到码'),
        qr.value ? [h('img', { src: qr.value, alt: '此活动签到二维码', width: 240, height: 240 }), h('a', { href: qr.value, download: '签到-' + selected.value + '.png' }, '下载签到码')] : null,
      ]) : null,
      !draft.value && error.value ? h('p', { role: 'alert' }, error.value) : null,
    ])
  },
}
