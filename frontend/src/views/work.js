import ReviewerSelect from '../components/reviewer-select.js'
import { submissionFeedback } from '../components/submission-feedback.js'
import { previewButton } from '../components/file-preview.js'
import { computed, h, onMounted, onUnmounted, ref, watch } from 'vue'
import { ElDialog } from 'element-plus'
import { useRoute, useRouter } from 'vue-router'
import { encodeAttachment } from '../attachment.js'
import { api } from '../api/index.js'
import Calendar from '../components/calendar.js'
import { exportTables } from '../export.js'
import { useListControls } from '../components/list-controls.js'
import { onPageRefresh } from '../components/page-refresh.js'
import { taskPresets, draftFromPreset } from '../components/task-presets.js'
import { statusBadge } from '../components/status-badge.js'
import{hasFeature}from'../components/feature-access.js'

const statuses = {
  pending: '待处理', approved: '已批准', rejected: '已退回',
  doing: '进行中', review: '待验收', done: '已完成',
}

function field(label, name, options = {}) {
  return h('label', [label, h('input', { name, required: true, ...(options.type==='datetime-local'?{step:60}:{}),...options })])
}

export function localTime(value) { return new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value*1000)) }

// 已批准活动按近期日程优先；待审批独立标识，结束活动放最后。
export function activityPhase(item, now = Date.now()/1000) {
  if (item.end_at <= now) return 'past'
  if (item.status !== 'approved') return 'unconfirmed'
  return item.start_at > now ? 'upcoming' : 'ongoing'
}
export function prioritizedActivities(items, now = Date.now()/1000) {
  const rank = {upcoming:0, ongoing:1, unconfirmed:2, past:3}
  return [...items].sort((a,b) => rank[activityPhase(a,now)]-rank[activityPhase(b,now)] || (activityPhase(a,now)==='past' ? b.end_at-a.end_at : a.start_at-b.start_at))
}
const phaseLabels = {upcoming:'即将举办', ongoing:'正在进行', unconfirmed:'尚未确定', past:'已结束'}

export default {
  props: { account: { type: Object, required: true }, mode: String },
  setup(props) {
    const route = useRoute()
    const router = useRouter()
    const activityId = ref(['activities', 'activity-details'].includes(props.mode) && route.query.id ? Number(route.query.id) : null)
    watch(() => route.query.id, id => {
      if (['activities', 'activity-details'].includes(props.mode)) activityId.value = Number(id) || null
    })
    const batchRows = ref([])
    const batchMode = ref(false)
    const activities = ref([])
    const tasks = ref([])
    const departments = ref([])
    const members = ref([])
    const error = ref('')
    const notice = ref('')
    const busy = ref(false)
    const activeSubmission = ref('')
    const taskDraft = ref({ title: '', requirements: '' }), presetId = ref('')
    const savedPresets = ref(taskPresets), presetEditor = ref(null), presetManager = ref(false), presetsReady = ref(false)
    const president = props.account.role === 'president'
    const can=code=>hasFeature(props.account,code,true)
    const expandedTask=ref(null)
    const selectedTaskId = ref(null)
    const taskDetailOpened = ref(false)
    const selectedTask = computed(() => tasks.value.find(item => item.id === selectedTaskId.value))
    const now = ref(Date.now()/1000)
    let phaseTimer
    onMounted(()=>{phaseTimer=setInterval(()=>{now.value=Date.now()/1000},60000)})
    onUnmounted(()=>clearInterval(phaseTimer))
    const orderedActivities=computed(()=>prioritizedActivities(activities.value,now.value))
    const activityControls = useListControls(() => orderedActivities.value, item => [item.title, item.location, item.plan].join(' '), [
      { key: 'status', label: '活动状态', value: item => item.status, options: () => ['pending', 'approved', 'rejected'].map(value => [value, statuses[value]]) },
      { key: 'department', label: '举办部门', value: item => String(item.department_id ?? 'none'), options: () => [['none', '全社团'], ...departments.value.map(item => [String(item.id), item.name])] },
      { key: 'time', label: '日程', value: item => item.end_at < Date.now() / 1000 ? 'past' : item.start_at > Date.now() / 1000 ? 'future' : 'current', options: () => [['future', '未开始'], ['current', '进行中'], ['past', '已结束']] },
    ])
    const taskControls = useListControls(() => tasks.value.filter(item =>
      props.mode !== 'tasks' || !route.query.id || String(item.id) === String(route.query.id)),
      item => [item.title, item.assignee_name, item.requirements].join(' '), [
        { key: 'status', label: '任务状态', value: item => item.status,
          options: () => [['pending', '待接收'], ['doing', '进行中'], ['review', '待验收'], ['done', '已完成'], ['rejected', '需补交']] },
        { key: 'deadline', label: '截止提醒', value: item => item.overdue ? 'overdue' : item.due_soon ? 'soon' : 'normal',
          options: () => [['overdue', '已逾期'], ['soon', '24 小时内截止'], ['normal', '其他']] },
        { key: 'department', label: '部门', value: item => String(item.department_id ?? ''),
          options: () => [...new Map(tasks.value.filter(item => item.department_id != null).map(item =>
            [String(item.department_id), item.department_name || members.value.find(member => member.id === item.assignee_id)?.department || '已归档部门'])).entries()] },
        { key: 'assignee', label: '执行人员', value: item => String(item.assignee_id),
          options: () => [...new Map(tasks.value.map(item => [String(item.assignee_id), item.assignee_name])).entries()] },
        { key: 'activity', label: '活动', value: item => String(item.activity_id ?? 'none'),
          options: () => [['none', '未关联活动'], ...activities.value.map(item => [String(item.id), item.title])] },
      ])
    watch(() => route.query.id, () => taskControls.reset())

    async function refresh() {
      const data = await Promise.all([
        can('activities.read')?api('/activities'):[], can('tasks.read')?api('/tasks'):[], can('members.read')?api('/departments'):[], can('members.read')?api('/members'):[],
      ])
      ;[activities.value, tasks.value, departments.value, members.value] = data
      if (props.mode === 'task-assign') await loadPresets()
    }

    async function loadPresets() {
      presetsReady.value = false
      try { savedPresets.value = await api('/task-preset-libraries', 'POST'); presetsReady.value = true }
      catch (failure) { savedPresets.value = []; throw failure }
    }

    async function run(action) {
      if (busy.value) return
      busy.value = true
      error.value = ''
      notice.value = ''
      try { await action() } catch (failure) { error.value = failure.message }
      finally { busy.value = false }
    }

    onPageRefresh(() => run(refresh))

    function button(label, action) {
      return h('button', { type: 'button', disabled: busy.value, onClick: () => run(action) }, label)
    }

    function form(children, label, submit) {
      return h('form', { onSubmit: event => {
        event.preventDefault()
        activeSubmission.value = label
        const formElement = event.currentTarget
        const formData = new FormData(formElement)
        run(async () => {
          await submit(formData)
          if (!notice.value) notice.value = '操作已保存'
          formElement.reset()
          await refresh()
        })
      } }, [...children, h('button', { disabled: busy.value }, label), activeSubmission.value === label ? submissionFeedback(notice.value || '申请已保存', error.value, busy.value) : null])
    }

    function select(label, name, options, required = false) {
      return h('label', [label, h('select', { name, required }, [
        h('option', { value: '' }, '请选择'),
        ...options.map(item => h('option', { value: item.id }, item.name)),
      ])])
    }

    function activityForm(batch = false) {
      return form([
        field('活动名称', 'title', { maxlength: 160 }), field('活动地点', 'location', { maxlength: 200 }),
        field('活动预估人数', 'expectedAttendees', { type: 'number', min: 1, max: 100000, step: 1 }),
        field('活动开始时间', 'startAt', { type: 'datetime-local' }), field('活动结束时间', 'endAt', { type: 'datetime-local' }),
        select('活动举办部门', 'departmentId', departments.value, true), h(ReviewerSelect, { kind: 'activities' }),
        field('预期预算（元）', 'expectedBudget', { type: 'number', min: 0, max: 1000000, step: '0.01', value: '0.00' }),

      ], batch ? '加入批量清单' : '提交活动立项', async values => {
        const payload = Object.fromEntries(values)
        for (const name of ['startAt', 'endAt']) {
          payload[name] = new Date(payload[name]).getTime() / 1000
        }
        if (payload.endAt <= payload.startAt) throw new Error('活动结束时间必须晚于开始时间')
        payload.departmentId = Number(payload.departmentId) || null
        payload.reviewerId = Number(values.get('reviewerId')) || null
        payload.expectedAttendees = Number(payload.expectedAttendees)
        payload.budgetCents = Math.round(Number(values.get('expectedBudget')) * 100)
        delete payload.expectedBudget
        if (batch) { batchRows.value.push(payload); return }
        await api('/activities', 'POST', payload)
        notice.value = '活动立项已提交审批'
      })
    }

    function activityList() {
      if (activityId.value == null) return h('section', [h('h2', '活动详情'),  activityControls.controls('搜索活动名称、地点或内容'),
        h('div', { class: 'activity-card-grid' }, activityControls.rows.value.map(item => h('button', { type: 'button', class: ['activity-summary-card','activity-'+activityPhase(item,now.value)], key: item.id,
          onClick: () => router.push({ name: 'activity-details', query: { id: item.id } }) }, [
          h('div',{class:'activity-card-status'},[h('span',{class:'activity-phase'},phaseLabels[activityPhase(item,now.value)]),h('span', { class: 'status-chip' }, statuses[item.status])]), h('h3', item.title),
          h('p', localTime(item.start_at)), h('p', item.location),
          h('small', (departments.value.find(department => department.id === item.department_id)?.name || '全社团 / 已归档部门') + ' · 预估 ' + item.expected_attendees + ' 人'),
          h('strong', '预算 ¥' + (item.budget_cents / 100).toFixed(2)), h('span', '查看详情 →'),
        ]))), activityControls.pagination(), !activityControls.rows.value.length ? h('p', '暂无符合条件的活动') : null])
      return h('section', [
        h('h2', '活动详情'),
        activityId.value != null && !activities.value.some(item => item.id === activityId.value)
          ? h('p', '该活动已归档或当前账号无权访问') : null,
        ...activities.value.filter(item => activityId.value == null || item.id === activityId.value).map(item => h('article', { key: item.id,class:['activity-detail-card','activity-'+activityPhase(item,now.value)] }, [
          h('header',{class:'section-heading'},[h('h2',item.title),h('span',{class:'activity-phase'},phaseLabels[activityPhase(item,now.value)]),statusBadge(item.status,statuses[item.status])]),
          h('div',{class:'activity-detail-grid'},[
            h('section',{class:'functional-panel'},[h('h3','活动安排'),h('dl',{class:'activity-facts'},[
              ['开始',localTime(item.start_at)],['结束',localTime(item.end_at)],['地点',item.location],['举办部门',departments.value.find(department=>department.id===item.department_id)?.name||'全社团或已归档部门'],
            ].map(([label,value])=>h('div',[h('dt',label),h('dd',value)]))),item.plan?h('p',item.plan):null]),
            h('section',{class:'functional-panel'},[h('h3','规模与经费'),h('strong',{class:'activity-stat'},item.expected_attendees+' 人'),h('p','预期参加人数'),h('strong',{class:'activity-stat'},'¥'+(item.budget_cents/100).toFixed(2)),h('p','预期预算')]),
          ]),
          h('div',{class:'document-actions'},[
          can('plans.read')?h('a', { href: '#/activities/plan-review?activityId=' + item.id }, '查看策划案'):null,
          item.end_at > now.value && can('plans.upload')?h('a',{href:'#/activities/plans/upload?activityId='+item.id},'上传策划案'):null,
          item.end_at > now.value && can('plans.review')?h('a', { href: '#/activities/plan-review?activityId=' + item.id }, '策划案批注与审核'):null,
          ]),
          item.emergency_document_id ? previewButton('活动应急方案', '/api/documents/' + item.emergency_document_id + '/preview', '/api/documents/' + item.emergency_document_id + '/content') : null,
          item.end_at > now.value ? button('查看分工与任务进度', () => { activityId.value = item.id }) : null,
          item.end_at > now.value && activityId.value === item.id ? assignmentPanel(item) : null,
          item.status === 'pending' && hasFeature(props.account,'activities.approve',president) ? [true, false].map(approved => button(approved ? '批准活动' : '退回', async () => {
            const data = await api('/activities/' + item.id + '/decision', 'PUT', { approved })
            notice.value = approved ? '活动已批准，请到签到管理设置时间地点并生成签到码' : '活动已退回'
            await refresh()
          })) : null,
          item.status === 'approved' && (president || item.organizer_id === props.account.id || item.department_id != null)
            ? h('a', { href: '#/members/attendance?activityId=' + item.id }, '在成员管理中查看出勤') : null,
          item.end_at > now.value && item.status === 'approved' ? h('a', { href: '#/activities/check-ins?activityId=' + item.id, class: 'action-link' }, '前往签到管理') : null,
          ['president','department_admin'].includes(props.account.role)?button('删除活动',async()=>{
            const title=window.prompt('请输入活动名称「'+item.title+'」确认删除。关联历史记录将保留。')
            if(title===null)return
            if(title!==item.title)throw new Error('活动名称不一致，未执行删除')
            const reason=window.prompt('请填写删除原因')
            if(reason===null)return
            if(!window.confirm('再次确认删除活动「'+item.title+'」？签到码会立即失效，活动不再展示。'))return
            await api('/activities/'+item.id+'/deletion','POST',{title,confirmed:true,reason})
            activityId.value=null;await router.replace({name:'activity-details'});await refresh();notice.value='活动已删除，历史任务、文档和签到记录保留'
          }):null,
        ])),
      ])
    }

    function taskForm(activity) {
      return form([
        h('h2', '任务内容与指派'),
        field('任务主题', 'title', { maxlength: 160, value: taskDraft.value.title, onInput: event => { taskDraft.value.title = event.target.value; presetId.value = '' } }),
        h('label', ['交付要求', h('textarea', { name: 'requirements', required: true, maxlength: 5000, value: taskDraft.value.requirements, onInput: event => { taskDraft.value.requirements = event.target.value; presetId.value = '' } })]),
        field('截止时间', 'deadline', { type: 'datetime-local' }),
        select('指派个人', 'assigneeId', members.value.filter(item => item.active).map(item => ({
          id: item.id, name: item.display_name,
        }))),
        select('或指派部门', 'departmentId', departments.value),
        activity ? null : h('label', ['关联活动（可选）', h('select', { name: 'activityId', value: route.query.activityId || '' }, [
          h('option', { value: '' }, '不关联活动'), ...activities.value.filter(item => item.status === 'approved').map(item => h('option', { value: item.id }, item.title)),
        ])]),
      ], '派发任务', async values => {
        const result = await api('/tasks', 'POST', {
          title: values.get('title'), requirements: values.get('requirements'),
          deadline: new Date(values.get('deadline')).getTime() / 1000,
          assigneeId: Number(values.get('assigneeId')) || null,
          departmentId: Number(values.get('departmentId')) || null,
          activityId: activity?.id ?? (Number(values.get('activityId')) || null),
        })
        notice.value = '已分配 ' + result.ids.length + ' 项任务，可到「任务完成情况」查看进度'
        taskDraft.value = { title: '', requirements: '' }; presetId.value = ''
      })
    }

    function presetLibrary() {
      return h('aside', { class: 'task-preset-library', 'aria-label': '常用分工预设' }, [
        h('h2', '常用分工'),
        h('button', { type: 'button', disabled: busy.value, onClick: () => { presetManager.value = !presetManager.value } }, presetManager.value ? '收起分工配置' : '配置常用分工'),
        presetManager.value ? h(ElDialog, { modelValue: true, 'onUpdate:modelValue': value => { presetManager.value = value }, title: '配置常用分工', width: 'min(760px,94vw)', top: '6vh', class: 'statistics-detail-dialog' }, { default: presetSettings }) : null,
        h('div', { class: 'task-preset-grid' }, savedPresets.value.filter(preset => preset.enabled !== 0).map(preset => h('button', { type: 'button', key: preset.id,
          class: ['task-preset-card', 'preset-' + preset.color], disabled: busy.value, 'aria-pressed': presetId.value === preset.id,
          onClick: () => {
            const next = draftFromPreset(preset)
            if ((taskDraft.value.title || taskDraft.value.requirements) && (taskDraft.value.title !== next.title || taskDraft.value.requirements !== next.requirements)
              && !window.confirm('替换当前任务主题和交付要求？人员、活动与截止时间保留。')) return
            taskDraft.value = next; presetId.value = preset.id
          },
        }, [h('span', { class: 'preset-icon', 'aria-hidden': 'true' }, preset.icon), h('small', preset.category), h('strong', preset.title), h('span', preset.description),
          h('b', presetId.value === preset.id ? '已选用 ✓' : '选用分工 →')]))),
        !savedPresets.value.some(item => item.enabled !== 0) ? h('p', '还没有可用分工，可以在配置中新增或启用。') : null,
      ])
    }

    function presetSettings() {
      const item = presetEditor.value
      const input = (label, name, max, required = true) => h('label', [label, h('input', { value: item[name], maxlength: max, required, onInput: event => { item[name] = event.target.value } })])
      return h('section', { class: 'preset-settings functional-panel' }, [
        h('h3', '我的常用分工'), h('p', '仅影响当前账号；修改或删除预设不会改变已派发的任务。'),
        button('新增分工', async () => { if (!presetsReady.value) await loadPresets(); presetEditor.value = { title: '', requirements: '', category: '我的分工', description: '', icon: '✦', color: 'violet', enabled: true } }),
        ...savedPresets.value.map(preset => h('div', { class: 'preset-setting-row', key: preset.id }, [h('span', preset.title + (preset.enabled === 0 ? ' · 已隐藏' : '')),
          button('编辑', async () => { if (!presetsReady.value) { await loadPresets(); return } presetEditor.value = { ...preset, enabled: Boolean(preset.enabled) } }),
          button('删除', async () => {
            if (!presetsReady.value) { await loadPresets(); return }
            if (!window.confirm('确认删除常用分工「' + preset.title + '」？已派发任务不会改变。')) return
            await api('/task-presets/' + preset.id + '?revision=' + preset.revision, 'DELETE')
            if (presetEditor.value?.id === preset.id) presetEditor.value = null
            await loadPresets()
          }),
        ])),
        item ? h('form', { class: 'preset-editor', onSubmit: event => { event.preventDefault(); run(async () => {
          await api('/task-presets' + (item.id ? '/' + item.id : ''), item.id ? 'PUT' : 'POST', { ...item })
          presetEditor.value = null; await loadPresets(); notice.value = '常用分工已保存'
        }) } }, [input('分工名称', 'title', 160), input('分组', 'category', 40), input('卡片简介', 'description', 200, false),
          h('label', ['交付要求', h('textarea', { value: item.requirements, required: true, maxlength: 5000, onInput: event => { item.requirements = event.target.value } })]),
          h('label', ['颜色', h('select', { value: item.color, onChange: event => { item.color = event.target.value } }, Object.entries({ violet: '紫色', orange: '橙色', teal: '青色', blue: '蓝色', pink: '粉色' }).map(([value, label]) => h('option', { value }, label)))]),
          h('label', ['图标', h('select', { value: item.icon, onChange: event => { item.icon = event.target.value } }, ['✦','▧','▣','✓','◎','↗'].map(value => h('option', { value }, value)))]),
          h('label', [h('input', { type: 'checkbox', checked: item.enabled, onChange: event => { item.enabled = event.target.checked } }), '在卡片中显示']),
          h('button', { disabled: busy.value }, '保存分工'), h('button', { type: 'button', disabled: busy.value, onClick: () => { presetEditor.value = null } }, '取消编辑'),
        ]) : null,
      ])
    }

    function taskChange(id, status, text = '', attachment) {
      return api('/tasks/' + id + '/status', 'PUT', { status, text, attachment })
    }

    function taskList() {
      const openTask = item => { selectedTaskId.value = item.id; taskDetailOpened.value = true }
      return h('section', { class: 'task-progress-panel', 'aria-label': '任务完成情况' }, [
        h('div', { class: 'task-progress-actions' }, [
          can('tasks.assign') ? h('a', { href: '#/tasks/assign' }, '前往任务分配') : null,
          button('导出筛选后的任务台账', () => exportTables('任务台账', { 任务: taskControls.filtered.value })),
          route.query.id ? h('a', { href: '#/tasks' }, '返回全部任务') : null,
        ]),
        h('dl', { class: 'metrics' }, [['任务总数', taskControls.filtered.value.length],
          ['已完成', taskControls.filtered.value.filter(item => item.status === 'done').length],
          ['待验收', taskControls.filtered.value.filter(item => item.status === 'review').length],
          ['未完成', taskControls.filtered.value.filter(item => item.status !== 'done').length]]
          .map(([label, value]) => h('div', { class: 'metric' }, [h('dt', label), h('dd', value)]))),
        taskControls.controls('任务主题、执行人、交付要求'),
        h('div', { class: 'task-progress-table', tabindex: 0, role: 'region', 'aria-label': '任务进度列表' }, [
          h('table', [
            h('thead', [h('tr', ['任务主题', '执行人 / 部门', '状态', '截止时间', '操作'].map(label => h('th', { scope: 'col' }, label)))]),
            h('tbody', taskControls.rows.value.length ? taskControls.rows.value.map(item => h('tr', { key: item.id }, [
              h('td', [h('button', { type: 'button', class: 'task-title-button', title: item.title, onClick: () => openTask(item) }, item.title)]),
              h('td', [h('span', item.assignee_name), h('small', item.department_name || departments.value.find(department => department.id === item.department_id)?.name || '未分部门')]),
              h('td', statusBadge(item.status, { pending: '待接收', rejected: '需补交' }[item.status] || statuses[item.status])),
              h('td', [h('span', localTime(item.deadline)), item.overdue ? h('small', { class: 'overdue-label' }, '已逾期') : item.due_soon ? h('small', '24 小时内截止') : null]),
              h('td', h('button', { type: 'button', onClick: () => openTask(item) }, '详情 / 处理')),
            ])) : [h('tr', h('td', { colspan: 5, class: 'empty' }, '暂无符合条件的任务'))]),
          ]),
        ]),
        taskControls.pagination(),
        taskDetailOpened.value ? h(ElDialog, { modelValue: !!selectedTask.value, 'onUpdate:modelValue': value => { if (!value) selectedTaskId.value = null },
          title: selectedTask.value?.title || '任务详情', width: 'min(680px, 94vw)', top: '6vh', class: 'task-detail-dialog', zIndex: 1100,
          closeOnClickModal: false, destroyOnClose: true, showClose: false }, {
          header: ({ titleId }) => h('div', { class: 'task-detail-heading' }, [h('h2', { id: titleId }, selectedTask.value?.title || '任务详情'),
            h('button', { type: 'button', 'aria-label': '关闭任务详情', onClick: () => { selectedTaskId.value = null } }, '关闭')]),
          default: () => selectedTask.value ? taskDetail(selectedTask.value) : null,
        }) : null,
      ])
    }

    function taskDetail(item) {
      return h('article', { key: item.id, class: 'task-detail-body' }, [
          error.value ? h('p', { role: 'alert' }, error.value) : null,
          notice.value ? h('p', { role: 'status' }, notice.value) : null,
          statusBadge(item.status, { pending: '待接收', rejected: '需补交' }[item.status] || statuses[item.status]),
          h('p', item.assignee_name + ' · 截止 ' + localTime(item.deadline)),
          h('p', { class: 'task-detail-text' }, '交付要求：' + item.requirements),
          item.status !== 'done' && can('tasks.review') && (president || props.account.permissions?.['tasks.review']==='all' || item.creator_id === props.account.id || item.department_id === props.account.department_id) ? button('一键发送任务提醒', async () => {
            const result=await api('/tasks/'+item.id+'/reminders','POST');notice.value=result.message
          }) : null,
          item.submission ? h('p', { class: 'task-detail-text' }, '交付内容：' + item.submission) : null,
          item.attachment_id ? [previewButton('交付附件', '/api/attachments/' + item.attachment_id + '?preview=true'), h('a', { href: '/api/attachments/' + item.attachment_id }, '下载交付附件')] : null,
          item.review_note ? h('p', { class: 'task-detail-text' }, '验收意见：' + item.review_note) : null,
          item.status === 'pending' && item.assignee_id === props.account.id ? button('接收', async () => {
            await taskChange(item.id, 'doing')
            await refresh()
          }) : null,
          ['doing', 'rejected'].includes(item.status) && item.assignee_id === props.account.id
            ? form([
              field('交付说明', 'text', { maxlength: 5000, required: false }),
              field('附件（最多 3 MB）', 'attachment', { type: 'file', required: false }),
            ], '提交验收', async values =>
              taskChange(item.id, 'review', values.get('text'), await encodeAttachment(values.get('attachment')))) : null,
          item.status === 'review' && can('tasks.review') && (president || props.account.permissions?.['tasks.review']==='all' || props.account.permissions?.['tasks.review']==='department' && item.department_id===props.account.department_id || item.creator_id === props.account.id) ? form([
            h('label', ['验收结果', h('select', { name: 'status' }, [
              h('option', { value: 'done' }, '通过'), h('option', { value: 'rejected' }, '退回补交'),
            ])]),
            field('验收意见', 'text', { maxlength: 5000, required: false }),
          ], '保存验收结果', values => taskChange(item.id, values.get('status'), values.get('text'))) : null,
      ])
    }

    function assignmentPanel(item) {
      const list = tasks.value.filter(task => task.activity_id === item.id)
      const completed = list.filter(task => task.status === 'done').length
      return h('aside', { class: 'detail-panel', 'aria-label': '活动分工' }, [
        h('h3', '活动分工与进度'),
        h('p', completed + ' / ' + list.length + ' 项完成'),
        h('progress', { value: completed, max: list.length || 1, 'aria-label': '完成任务数' }),
        h('div',{class:'assignment-inline-list'},list.map(task=>h('article',{key:task.id,class:'assignment-inline-card'},[
          h('button',{type:'button','aria-expanded':expandedTask.value===task.id,onClick:()=>{expandedTask.value=expandedTask.value===task.id?null:task.id}},[
            h('strong',task.title),h('span',task.assignee_name),statusBadge(task.status,statuses[task.status]||'待接收'),h('small',expandedTask.value===task.id?'收起详情 ▴':'展开详情 ▾'),
          ]),
          expandedTask.value===task.id?h('div',{class:'assignment-inline-body'},[h('p','交付要求：'+task.requirements),h('p','截止：'+localTime(task.deadline)),task.submission?h('p','交付内容：'+task.submission):null,task.review_note?h('p','验收意见：'+task.review_note):null,
            task.attachment_id?previewButton('交付附件','/api/attachments/'+task.attachment_id+'?preview=true'):null,
            task.status!=='done'&&can('tasks.review')?button('发送任务提醒',async()=>{const result=await api('/tasks/'+task.id+'/reminders','POST');notice.value=result.message}):null,
          ]):null,
        ]))),
        item.status === 'approved' ? h('a', { href: '#/tasks/assign?activityId=' + item.id }, '前往分配此活动任务') : h('p', '活动批准后可派发任务。'),
      ])
    }

    return () => h('section', { class: { 'task-progress-workspace': props.mode === 'tasks', 'compact-dashboard': props.mode === 'task-assign', 'assignment-workspace': props.mode === 'task-assign' } }, [
      error.value ? h('p', { role: 'alert' }, error.value) : null,

      busy.value ? h('p', { role: 'status' }, '正在处理，请稍候…') : null,
      notice.value ? h('p', { role: 'status' }, notice.value) : null,
      props.mode === 'activities' ? [h('h2', '活动日程'), h(Calendar, { activities: activities.value, onOpen: id => router.push({ name: 'activity-details', query: { id } }) }),
        h('a', { href: '#/activities/details' }, '按卡片查看和筛选全部活动'),
        route.query.id ? h('a', { href: '#/activities/details?id=' + route.query.id }, '查看指定活动详情') : null,
      ] : null,
      props.mode === 'activity-details' ? [
        activityId.value != null ? button('返回全部活动', async () => {
          activityId.value = null
          if (route.query.id) await router.replace({ name: 'activity-details' })
        }) : null,
        activityList(),
      ] : null,
      props.mode === 'activity-create' ? [
        button(batchMode.value ? '切换为单条创建' : '切换为批量创建', () => { batchMode.value = !batchMode.value }),
        activityForm(batchMode.value),
        batchMode.value ? [
          h('ol', batchRows.value.map((item, index) => h('li', { key: index }, [
            item.title + ' · ' + localTime(item.startAt),
            button('移除', () => batchRows.value.splice(index, 1)),
          ]))),
          batchRows.value.length ? button('批量提交 ' + batchRows.value.length + ' 项', async () => {
            const result = await api('/activity-batches', 'POST', batchRows.value)
            notice.value = result.ids.length + ' 项活动立项已提交审批'
            batchRows.value = []
            await refresh()
          }) : null,
        ] : null,
      ] : null,
      props.mode === 'tasks' ? taskList() : null,
      props.mode === 'task-assign' ? [h('div', { class: 'section-heading' }, [h('div', [h('h2', '任务分配'), null,]), h('a', { href: '#/tasks', class: 'action-link' }, '查看任务完成情况 →')]),
        h('div', { class: 'task-assignment-layout compact-details' }, [presetLibrary(), h('section', { class: 'task-assignment-editor' }, [taskForm()])])] : null,
    ])
  },
}
