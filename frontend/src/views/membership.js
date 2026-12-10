import {clubApiUrl} from '../club-scope.js'
import PageFilterReset from '../components/page-filter-reset.js'
import { previewButton } from '../components/file-preview.js'
import { h, ref, watch } from 'vue'
import { api } from '../api/index.js'
import { exportTables } from '../export.js'
import { useRoute } from 'vue-router'
import { useListControls } from '../components/list-controls.js'
import DepartmentGroups from '../components/department-groups.js'
import { onPageRefresh } from '../components/page-refresh.js'
import{hasFeature}from'../components/feature-access.js'
import MemberProgress from '../components/member-progress.js'
import { ElDialog } from 'element-plus'

const roleLabels = Object.freeze({ member: '干事', department_admin: '部长', president: '社长', finance: '财务专员', assets: '物资管理员' })

export default {
  props: { account: { type: Object, required: true }, mode: String },
  setup(props) {
    const route = useRoute()
    const departments = ref([])
    const members = ref([])
    const applications = ref([])
    const recruitmentFields = ref([])
    const applicationDetail = ref(null), enrollmentDrafts = ref({}), fieldsDraft = ref(null)
    const applicationsPage = props.mode.startsWith('recruitment')
    const selectedMember = ref(null)
    const tasks = ref([])
    const activities = ref([]), progressErrors = ref({})
    const attendanceData = ref({ members: [], records: [] })

    const hiringCandidate = ref(null), hiringDecision = ref(''), hiringNote = ref('')
    const name = ref('')
    const dossier = { rosterId: ref(''), college: ref(''), major: ref(''), duty: ref('') }
    const department = ref('')
    const contact = ref('')
    const skills = ref('')
    const studentNumber = ref('')
    const editing = ref(null)
    const active = ref(true)
    const error = ref('')
    const notice = ref('')
    const busy = ref(false)
    const president = props.account.role === 'president'
    const memberControls = useListControls(() => members.value,
      item => [item.display_name, item.roster_id, item.department, item.skills, item.college, item.major].join(' '), [
        { key: 'department', label: '部门', value: item => item.department_id,
          options: () => departments.value.map(item => [String(item.id), item.name]) },
        { key: 'active', label: '成员状态', value: item => item.active ? 'active' : 'inactive',
          options: () => [['active', '在职'], ['inactive', '往届']] },
      ])
    const applicationControls = useListControls(() => applications.value.filter(item =>
      (props.mode !== 'recruitment-todos' || item.status === 'accepted' && !item.member_id) &&
      (props.mode !== 'recruitment-interviews' || ['accepted','rejected'].includes(item.status) || item.qualified_department_ids?.length) &&
      (!route.query.id || String(item.id) === String(route.query.id))),
      item => [item.display_name, item.contact, item.introduction].join(' '), [
        ...(props.mode === 'recruitment-todos' ? [] : [{ key: 'status', label: '报名状态', value: item => props.mode === 'recruitment-interviews' && ['applied','interviewed'].includes(item.status) ? 'pending' : item.status,
          options: () => props.mode === 'recruitment-interviews' ? [['pending', '待录用'], ['accepted', '已录取'], ['rejected', '未录取']] : [['applied', '待面试'], ['interviewed', '已面试'], ['accepted', '已录取'], ['rejected', '未录取']] }]),
        { key: 'department', label: '报名部门', value: item => props.mode==='recruitment-interviews'&&['applied','interviewed'].includes(item.status)?(item.qualified_department_ids||[]).map(String):item.department_ids?.length?item.department_ids.map(String):String(item.department_id??''),
          options: () => [...new Map(applications.value.flatMap(item=>(item.department_ids?.length?item.department_ids:[item.department_id]).filter(id=>id!=null).map((id,index)=>[String(id),item.department_names?.[index]||item.department_name]))).entries()] },
      ])
    watch(() => route.query.id, () => applicationControls.reset())

    async function refresh() {
      const historyModules = [['tasks', 'tasks.read', '/tasks', []], ['attendance', 'checkins.manage', '/attendance-records', { members: [], records: [] }], ['activities', 'activities.read', '/activities', []]]
      const [nextDepartments, nextMembers, nextApplications, nextFields, history] = await Promise.all([
        api('/departments'), api('/members'), president && applicationsPage ? api('/applications') : [],
        president && applicationsPage ? api('/recruitment-forms/current') : [],
        Promise.allSettled(historyModules.map(([, code, path, empty]) => !applicationsPage && hasFeature(props.account, code, true) ? api(path) : empty)),
      ])
      departments.value = nextDepartments
      members.value = nextMembers
      applications.value = nextApplications

      recruitmentFields.value = nextFields
      if (fieldsDraft.value === null) fieldsDraft.value = nextFields.map(field => (field.required ? '*' : '') + field.label).join('\n')
      const historyData = {}, failures = {}
      history.forEach((result, index) => {
        const [key, , , empty] = historyModules[index]
        historyData[key] = result.status === 'fulfilled' ? result.value : empty
        if (result.status === 'rejected') failures[key] = result.reason.message
      })
      tasks.value = historyData.tasks; attendanceData.value = historyData.attendance; activities.value = historyData.activities
      progressErrors.value = failures
      if (!department.value && nextDepartments.length) department.value = String(nextDepartments[0].id)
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

    function field(label, value, required = false) {
      return h('label', [label, h('input', {
        value: value.value, required, onInput: event => { value.value = event.target.value },
      })])
    }

    function departmentField() {
      return h('label', ['部门', h('select', {
        value: department.value, required: true, onChange: event => { department.value = event.target.value },
      }, [
        h('option', { value: '' }, '请选择'),
        ...departments.value.map(item => h('option', { value: String(item.id) }, item.name)),
      ])])
    }

    function memberForm() {
      return h('form', { onSubmit: event => {
        event.preventDefault()
        run(async () => {
          const id = editing.value
          await api(id ? '/members/' + id : '/members', id ? 'PUT' : 'POST', {
            displayName: name.value, departmentId: Number(department.value),
            ...Object.fromEntries(Object.entries(dossier).map(([key, value]) => [key, value.value])),
            contact: contact.value, skills: skills.value, studentNumber: studentNumber.value, active: active.value,
          })
          editing.value = null
          name.value = contact.value = skills.value = studentNumber.value = ''
          active.value = true
          await refresh()
          notice.value = '成员档案已保存'
        })
      } }, [
        field('姓名', name, true), departmentField(), field('技能标签', skills),
        field('id', dossier.rosterId), field('学院', dossier.college),
        field('专业', dossier.major), field('部门职责', dossier.duty),
        field('联系方式', contact), field('学号', studentNumber),
        h('label', [h('input', {
          type: 'checkbox', checked: active.value, onChange: event => { active.value = event.target.checked },
        }), '在职']),
        h('button', { disabled: busy.value }, editing.value ? '保存成员' : '新增成员'),
      ])
    }

    function edit(member) {
      editing.value = member.id
      name.value = member.display_name
      dossier.rosterId.value = member.roster_id || ''
      dossier.college.value = member.college || ''
      dossier.major.value = member.major || ''
      dossier.duty.value = member.duty || ''
      department.value = String(member.department_id)
      contact.value = member.contact || ''
      skills.value = member.skills || ''
      studentNumber.value = member.student_number || ''
      active.value = Boolean(member.active)
    }

    function command(label, action) {
      return h('button', { type: 'button', disabled: busy.value, onClick: () => run(action) }, label)
    }

    function memberList(entries = memberControls.rows.value) {
      if (!members.value.length) return h('p', '暂无成员')
      if (!memberControls.rows.value.length) return h('p', '没有符合筛选条件的成员')
      return h('div', { class: 'roster-list' }, entries.map(member => {
        const bindingPending = member.active && member.role === 'member' && !member.wechat_bound
        const status = !member.active ? 'neutral' : bindingPending ? 'pending' : 'active'
        const open = () => { selectedMember.value = member.id }
        const canManage = president && (member.role === 'department_admin' || member.specialty)
        return h('article', { key: member.id, class: 'roster-card' }, [
          h('span', { class: ['roster-avatar', !member.active ? 'inactive' : ''], 'aria-hidden': 'true' },
            Array.from(member.display_name.trim())[0] || '员'),
          h('div', { class: 'roster-identity' }, [
            h('button', { class: 'roster-name', title: member.display_name, onClick: open }, member.display_name),
            h('span', { title: roleLabels[member.specialty || member.role] + ' · ' + (member.department || '未分配部门') }, roleLabels[member.specialty || member.role] + ' · ' + (member.department || '未分配部门')),
          ]),
          h('span', { class: ['roster-status', status] }, !member.active ? '往届' : bindingPending ? '待绑定' : '在职'),
          h('div', { class: 'roster-actions' }, [
            h('button', { class: 'roster-view', title: '查看详情', 'aria-label': '查看 ' + member.display_name, onClick: open }, '↗'),
            member.role === 'member' ? h('button', {
              title: '编辑成员', 'aria-label': '编辑 ' + member.display_name,
              onClick: () => { edit(member); open() },
            }, '✎') : null,
            canManage || bindingPending ? h('details', { class: 'roster-more' }, [
              h('summary', { 'aria-label': member.display_name + ' 的更多操作', title: '更多操作' }, '⋯'),
              h('div', { class: 'roster-menu' }, [
                president && (member.role === 'department_admin' || member.specialty)
                  ? command('撤销后台权限', async () => {
                    if (!window.confirm('撤销后，该成员的后台会话将退出。是否继续？')) return
                    await api('/members/' + member.id + '/manager-credentials', 'DELETE')
                    await refresh()
                    notice.value = '后台权限已撤销'
                  }) : null,
                member.role === 'member' && member.active && !member.wechat_bound ? [
                  command('签发邀请码', async () => {
                    const invitation = await api('/members/' + member.id + '/invitations', 'POST')
                    notice.value = '邀请码（24 小时有效） ' + invitation.code
                  }),
                  command('撤销邀请码', async () => {
                    await api('/members/' + member.id + '/invitations/current', 'DELETE')
                    notice.value = '邀请码已撤销'
                  }),
                ] : null,
              ]),
            ]) : null,
          ]),
        ])
      }))
    }

    function hiringList() {
      const statusLabel = item => ({accepted:'已录取',rejected:'未录取'})[item.status] || '待录用'
      const open = item => { hiringCandidate.value=item; hiringDecision.value=''; hiringNote.value=item.interview_note||'' }
      const candidate = hiringCandidate.value
      const pending = applications.value.filter(item=>['applied','interviewed'].includes(item.status)&&item.qualified_department_ids?.length).length
      return h('div',{class:'compact-dashboard hiring-workspace'},[
        route.query.id ? h(PageFilterReset,{label:'返回全部记录'}) : null,
        h('div',{class:'hiring-summary'},[h('strong','待录用 '+pending+' 人'),h('span','待人工审查 '+applications.value.filter(item=>['applied','interviewed'].includes(item.status)&&!item.qualified_department_ids?.length).length+' 人'),h('span','已录取 '+applications.value.filter(item=>item.status==='accepted').length+' 人'),h('span','未录取 '+applications.value.filter(item=>item.status==='rejected').length+' 人')]),
        applicationControls.controls('搜索姓名、联系方式或自我介绍'),
        h('div',{class:'compact-details compact-table-panel hiring-records',tabindex:0,'aria-label':'人员录用列表'},[
          h('table',[
            h('thead',h('tr',['姓名','意向部门','学院 / 专业','联系方式','录用结果','操作'].map(label=>h('th',label)))),
            h('tbody',applicationControls.rows.value.map(item=>h('tr',{key:item.id},[
              h('td',h('button',{type:'button',class:'table-link',onClick:()=>open(item)},item.display_name)),
              h('td',item.department_names?.join('、')||item.department_name||'未选部门'),
              h('td',[item.college,item.major].filter(Boolean).join(' / ')||'—'),h('td',item.contact||'—'),
              h('td',h('span',{class:['hiring-status',item.status==='accepted'?'accepted':item.status==='rejected'?'rejected':'pending']},statusLabel(item))),
              h('td',h('button',{type:'button',disabled:busy.value,onClick:()=>open(item)},['applied','interviewed'].includes(item.status)?'处理录用':'查看详情')),
            ]))),
          ]),
          !applicationControls.rows.value.length?h('p',{class:'empty-state'},'暂无符合条件的人员'):null,
        ]),applicationControls.pagination(),
        h(ElDialog,{modelValue:Boolean(candidate),'onUpdate:modelValue':value=>{if(!value&&!busy.value)hiringCandidate.value=null},title:candidate?candidate.display_name+' · 录用详情':'录用详情',width:'min(1000px,94vw)',top:'4vh',class:'hiring-detail-dialog',closeOnClickModal:false,closeOnPressEscape:!busy.value,showClose:!busy.value},{default:()=>candidate?[
          h('div',{class:'hiring-person-details'},[
            h('dl',{class:'hiring-facts'},[['录用结果',statusLabel(candidate)],['意向部门',candidate.department_names?.join('、')||candidate.department_name||'未选部门'],['联系方式',candidate.contact||'—'],['学院 / 专业',[candidate.college,candidate.major].filter(Boolean).join(' / ')||'—']].map(([label,value])=>h('div',[h('dt',label),h('dd',value)]))),
            candidate.qualified_department_ids?.length?h('p',{class:'hiring-human-clearance'},'已人工确认合格：'+candidate.qualified_department_ids.map(id=>departments.value.find(item=>item.id===id)?.name||'部门 #'+id).join('、')):null,
            h('h4','自我介绍'),h('p',candidate.introduction||'未填写'),
            ...Object.entries(JSON.parse(candidate.answers_json||'{}')).map(([label,value])=>h('p',[h('strong',label+'：'),String(value)])),
            candidate.attachment_id?h('div',{class:'document-actions'},[previewButton('预览简历',clubApiUrl('/api/attachments/')+candidate.attachment_id+'?preview=true'),h('a',{href:clubApiUrl('/api/attachments/')+candidate.attachment_id},'下载简历')]):null,
          ]),
          ['applied','interviewed'].includes(candidate.status)?h('form',{class:'hiring-decision-form',onSubmit:event=>{event.preventDefault();if(!['accepted','rejected'].includes(hiringDecision.value))return;run(async()=>{await api('/applications/'+candidate.id,'PUT',{status:hiringDecision.value,interviewNote:hiringNote.value});await refresh();hiringCandidate.value=null;notice.value=candidate.display_name+'：'+(hiringDecision.value==='accepted'?'已录取，已进入入册待办':'未录取')})}},[
            h('h3','录用决定'),
            h('label',['录用结果',h('select',{required:true,value:hiringDecision.value,disabled:busy.value,onChange:event=>{hiringDecision.value=event.target.value}},[h('option',{value:'',disabled:true},'请选择录用结果'),h('option',{value:'accepted'},'录取'),h('option',{value:'rejected'},'未录取')])]),
            h('label',['备注',h('textarea',{value:hiringNote.value,maxlength:3000,disabled:busy.value,onInput:event=>{hiringNote.value=event.target.value}})]),
            error.value?h('p',{role:'alert'},error.value):null,
            h('button',{class:'primary',disabled:busy.value||!hiringDecision.value},busy.value?'正在保存…':'确认录用结果'),
          ]):h('div',{class:'hiring-result'},[candidate.interview_note?h('p',candidate.interview_note):null,candidate.status==='accepted'?h('p',candidate.member_id?'已转为成员':'已进入入册待办'):null]),
        ]:[]}),
      ])
    }

    function applicationList() {
      if (props.mode === 'recruitment-interviews') return hiringList()
      const collection = props.mode === 'recruitment'
      const enrolling = props.mode === 'recruitment-todos'
      const entries = applicationControls.rows.value
      const labels = { applied: '待面试', interviewed: '已面试', accepted: '已录取', rejected: '未录取' }
      const person = applicationDetail.value
      const departmentNames = item => item.department_names?.join('、') || item.department_name || '未选部门'
      const open = item => {
        applicationDetail.value = item
        if (!enrollmentDrafts.value[item.id]) enrollmentDrafts.value[item.id] = {
          rosterId: '', college: item.college || '', major: item.major || '', duty: '',
          departmentId: String(item.screened_department_ids ? JSON.parse(item.screened_department_ids)[0] || '' : item.department_id || ''),
        }
      }
      return h('div', { class: 'compact-dashboard recruitment-list-workspace' }, [
        route.query.id ? h(PageFilterReset,{label:'返回全部记录'}) : null,
        h('div', { class: 'recruitment-list-heading' }, [
          h('strong', (enrolling ? '待入册 ' : '报名记录 ') + applicationControls.filtered.value.length + ' 人'),
          collection ? h('div', { class: 'document-actions' }, [
            h('a', { href: clubApiUrl('/api/recruitment-archives/current') }, '批量下载简历 ZIP'),
            command('导出报名表', () => exportTables('报名表', { 报名: applications.value.map(({department_ids,department_names,...item})=>({...item,意向部门:(department_names||[item.department_name]).filter(Boolean).join('、'),意向部门编号:(department_ids||[]).join('、')})) })),
          ]) : null,
        ]),
        collection ? h('details', { class: 'recruitment-form-settings' }, [h('summary', '报名表问题设置'), h('form', { onSubmit: event => {
          event.preventDefault()
          run(async () => {
            const fields = fieldsDraft.value.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
              .map(line => ({ label: line.replace(/^\*/, '').trim(), required: line.startsWith('*') }))
            await api('/recruitment-forms/current', 'PUT', { fields })
            await refresh()
            notice.value = '招新表单已保存'
          })
        } }, [
          h('label', ['自定义问题（每行一项，必填项以 * 开头）', h('textarea', {
            name: 'fields', value: fieldsDraft.value, disabled: busy.value, onInput: event => { fieldsDraft.value = event.target.value },
          })]), h('button', { disabled: busy.value }, '保存招新表单'),
        ])]) : null,
        applicationControls.controls('姓名、联系方式、自我介绍'),
        h('div', { class: 'compact-details compact-table-panel recruitment-records', tabindex: 0, role: 'region', 'aria-label': enrolling ? '入册待办列表' : '报名记录列表' }, [
          h('table', [h('thead', h('tr', ['姓名', '意向部门', '学院 / 专业', '联系方式', enrolling ? '入册状态' : '报名状态', '操作'].map(label => h('th', label)))),
            h('tbody', entries.map(item => h('tr', { key: item.id }, [
              h('td', h('button', { type: 'button', class: 'table-link', onClick: () => open(item) }, item.display_name)),
              h('td', departmentNames(item)), h('td', [item.college,item.major].filter(Boolean).join(' / ') || '—'),
              h('td', item.contact || '—'), h('td', enrolling ? '待入册' : labels[item.status] || item.status),
              h('td', h('button', { type: 'button', disabled: busy.value, onClick: () => open(item) }, enrolling ? '办理入册' : '查看资料')),
            ]))),
          ]), !entries.length ? h('p', { class: 'empty-state' }, enrolling ? '暂无待入册成员' : '暂无报名记录') : null,
        ]), applicationControls.pagination(),
        h(ElDialog, { modelValue: Boolean(person), 'onUpdate:modelValue': value => { if (!value && !busy.value) applicationDetail.value = null },
          title: person ? person.display_name + (enrolling ? ' · 办理入册' : ' · 报名资料') : '报名资料', width: 'min(1000px,94vw)', top: '5vh',
          class: ['recruitment-detail-dialog', enrolling ? 'enrollment-detail-dialog' : ''], closeOnClickModal: false, closeOnPressEscape: !busy.value, showClose: !busy.value,
        }, { default: () => person ? [
          h('section', { class: 'recruitment-person-details' }, [
            h('dl', { class: 'hiring-facts' }, [['报名状态', labels[person.status]], ['意向部门', departmentNames(person)], ['学院 / 专业', [person.college,person.major].filter(Boolean).join(' / ') || '—'], ['联系方式', person.contact || '—']].map(([label,value]) => h('div', [h('dt',label), h('dd',value)]))),
            h('h3', '自我介绍'), h('p', { class: 'preserve-lines' }, person.introduction || '未填写'),
            ...Object.entries(JSON.parse(person.answers_json || '{}')).map(([label,value]) => h('div', [h('h3',label), h('p',{class:'preserve-lines'},String(value))])),
            person.attachment_id ? h('div', { class: 'document-actions' }, [previewButton('预览简历', clubApiUrl('/api/attachments/') + person.attachment_id + '?preview=true'), h('a', { href: clubApiUrl('/api/attachments/') + person.attachment_id }, '下载简历')]) : null,
            person.member_id ? h('p', '已转为成员') : null,
          ]),
          enrolling ? h('form', { class: 'enrollment-form', onSubmit: event => {
            event.preventDefault()
            run(async () => {
              const values = enrollmentDrafts.value[person.id]
              await api('/applications/' + person.id + '/members', 'POST', { ...values, displayName: person.display_name, departmentId: Number(values.departmentId) })
              await refresh(); delete enrollmentDrafts.value[person.id]; applicationDetail.value = null
              notice.value = '已录入部门花名册'
            })
          } }, [h('h3', '成员档案'),
            ...[['成员编号','rosterId'], ['学院','college'], ['专业','major'], ['部门职责','duty']].map(([label,name]) => h('label', { key: name }, [label, h('input', {
              name, value: enrollmentDrafts.value[person.id][name], required: true, disabled: busy.value, maxlength: name === 'rosterId' ? 80 : 120,
              onInput: event => { enrollmentDrafts.value[person.id][name] = event.target.value },
            })])),
            h('label', ['所处部门', h('select', { name: 'departmentId', required: true, disabled: busy.value, value: enrollmentDrafts.value[person.id].departmentId, onChange: event => { enrollmentDrafts.value[person.id].departmentId = event.target.value } }, [
              h('option', { value: '' }, '请选择'),
              ...departments.value.filter(dept => !person.screened_department_ids || JSON.parse(person.screened_department_ids).includes(dept.id)).map(dept => h('option', { value: String(dept.id), key: dept.id }, dept.name)),
            ])]), error.value ? h('p', { role: 'alert' }, error.value) : null,
            h('button', { class: 'primary', disabled: busy.value }, busy.value ? '正在入册…' : '确认入册'),
          ]) : null,
        ] : [] }),
      ])
    }

    function memberDetail(member) {
      const fields = [
        ['部门', member.department || '未分配'], ['联系方式', member.contact || '未填写'],
        ['id', member.roster_id || String(member.id)],
        ['学院', member.college || '未填写'], ['专业', member.major || '未填写'],
        ['部门职责', member.duty || '未填写'], ['学号', member.student_number || '未填写'],
        ['微信绑定', member.wechat_bound ? '已绑定' : '未绑定'],
      ]
      return h('div', { class: 'member-profile' }, [
        h('button', { onClick: () => { selectedMember.value = null; editing.value = null } }, '返回成员列表'),
        h('div', { class: 'member-profile-layout' }, [
          h('aside', { class: 'profile-identity' }, [
            h('span', { class: 'profile-avatar', 'aria-hidden': 'true' }, Array.from(member.display_name.trim())[0] || '员'),
            h('h2', member.display_name),
            h('p', roleLabels[member.specialty || member.role]),
            h('span', { class: ['roster-status', member.active ? 'active' : 'neutral'] }, member.active ? '在职' : '往届'),
            h('h3', '技能标签'),
            member.skills ? h('ul', { class: 'profile-tags' }, member.skills.split(/[、,，;；]+/).map(label => label.trim()).filter(Boolean)
              .map((label, index) => h('li', { key: index }, label))) : h('p', '暂无技能标签'),
          ]),
          h('div', { class: 'profile-content' }, [
            h('section', { class: 'profile-panel' }, [
              h('header', { class: 'profile-panel-header' }, [
                h('h2', '成员档案'),
                member.role === 'member' && editing.value !== member.id ? command('编辑档案', () => edit(member)) : null,
              ]),
              editing.value === member.id ? memberForm() : h('dl', { class: 'profile-fields' },
                fields.map(([label, value]) => h('div', { key: label }, [h('dt', label), h('dd', value)]))),
            ]),
            h(MemberProgress, { key: member.id, member, account: props.account, activities: activities.value, tasks: tasks.value, attendance: attendanceData.value, errors: progressErrors.value }),
            president && member.role !== 'president' && member.active && member.department_id != null ? h('section', { class: 'profile-panel' }, [h('form', { onSubmit: event => {
            event.preventDefault()
            const form = event.currentTarget
            const values = new FormData(form)
            run(async () => {
              await api('/members/' + member.id + '/manager-credentials', 'PUT', {
                username: values.get('username'), password: values.get('password'), assignment: values.get('assignment'),
              })
              form.reset()
              await refresh()
              notice.value = '管理账号已配置'
            })
          } }, [
            h('h3', '配置管理角色账号'),
            h('label', ['职责', h('select', { name: 'assignment' }, [
              h('option', { value: 'department_admin' }, '部长'),
              h('option', { value: 'finance' }, '财务专员'),
              h('option', { value: 'assets' }, '物资管理员'),
            ])]),
            h('label', ['登录账号', h('input', { name: 'username', required: true, maxlength: 80 })]),
            h('label', ['初始密码', h('input', { name: 'password', type: 'password',
              required: true, minlength: 12, maxlength: 256, autocomplete: 'new-password' })]),
            h('button', { disabled: busy.value }, '保存管理账号'),
          ])]) : null
          ]),
        ]),
      ])
    }

    return () => {
      const member = members.value.find(item => item.id === selectedMember.value)
      return h('section', { class: { 'compact-dashboard': !member, 'preserve-dashboard': !applicationsPage && !member } }, [
      error.value ? h('p', { role: 'alert' }, error.value) : null,

      busy.value ? h('p', { role: 'status' }, '正在处理，请稍候…') : null,
      notice.value ? h('p', { role: 'status' }, notice.value) : null,
      member ? memberDetail(member) : null,
      !applicationsPage && !member ? [
        h('dl', { class: 'metrics' }, [
          ['成员总数', members.value.length], ['在职成员', members.value.filter(item => item.active).length],
          ['已开通账号', members.value.filter(item => item.has_password_account).length],
          ['覆盖部门', new Set(members.value.map(item => item.department_id).filter(Boolean)).size],
        ].map(([label, count]) => h('div', { class: 'metric', key: label }, [h('dt', label), h('dd', count)]))),
        command('导出花名册', () => exportTables('成员花名册', { 成员: members.value.map(item => ({
          id: item.roster_id ?? item.id, 姓名: item.display_name, 学院: item.college, 专业: item.major,
          所处部门: item.department, 部门职责: item.duty,
        })) })),
        memberControls.controls('姓名、成员 ID、部门、技能、学院或专业'),
        h('div', { class: 'compact-details', tabindex: 0, role: 'region', 'aria-label': '部门成员明细' }, h(DepartmentGroups, { rows: memberControls.rows.value, allRows: memberControls.filtered.value }, { default: ({ rows }) => memberList(rows) })), memberControls.pagination(),
      ] : null,
      applicationsPage ? [
        applicationList(),
      ] : null,
    ])
    }
  },
}
