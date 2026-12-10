import {clubApiUrl} from '../club-scope.js'
import {filePicker} from '../components/upload-file.js'
import { useBulkSelection, memberCards } from '../components/bulk-selection.js'
import { useListControls } from '../components/list-controls.js'
import { h, onMounted, onUnmounted, ref, watch } from 'vue'
import { ElDialog } from 'element-plus'
import { onBeforeRouteLeave } from 'vue-router'
import { utils, writeFile } from 'xlsx'
import { api, request } from '../api/index.js'
import { createCredentialBatch, protectCredentialBatch, confirmCredentialLoss } from '../store/credentials.js'
import { useSession } from '../store/session.js'
import { exportTables } from '../export.js'
import { onPageRefresh } from '../components/page-refresh.js'

export default {
  props: { mode: String, account: Object },
  setup(props) {
    const data = ref([])
    const members = ref([])
    const departments = ref([])
    const bulk = useBulkSelection()
    const selected = bulk.ids
    const credentials = createCredentialBatch()
    const session = useSession()
    let releaseProtection
    onMounted(() => { releaseProtection = protectCredentialBatch({ pageName: props.mode, pending: credentials.pending, busy: () => busy.value }) })
    onUnmounted(() => releaseProtection?.())
    const newAccounts = credentials.accounts
    const importErrors = ref([])
    const error = ref('')
    const notice = ref('')
    const busy = ref(false)
    const manualAdd = ref(false)
    const importName = ref('')
    const departmentImportOpen = ref(false)
    const mode = props.mode
    const eligibleMembers = () => members.value.filter(item => item.active && item.role === 'member' && !item.has_password_account)
    const rosterColumns = ['id', '姓名', '学院', '专业', '所处部门', '部门职责']
    const accountControls = useListControls(eligibleMembers, item => item.display_name + ' ' + item.department, [
      { key:'department',label:'先选择部门',value:item=>String(item.department_id??'none'),
        options:()=>[...new Map(eligibleMembers().map(item=>[String(item.department_id??'none'),item.department||item.department_name||'未分配部门'])).entries()] },
    ])
    const removeControls = useListControls(() => members.value.filter(item => item.role !== 'president'), item => item.display_name + ' ' + item.department, [
      { key: 'department', label: '先选择部门', value: item => String(item.department_id ?? 'none'),
        options: () => [...new Map(members.value.filter(item => item.role !== 'president').map(item => [String(item.department_id ?? 'none'), item.department || item.department_name || '未分配部门'])).entries()] },
    ])
    const handoverKind = ref('department'), fromId = ref(''), handoverPreview = ref(null)
    watch(() => removeControls.filtered.value, rows => {
      if (mode === 'member-delete') bulk.prune(rows)
    }, { flush: 'sync' })
    const account = () => props.account || session.account || {}

    async function refresh() {
      if (mode === 'departments') data.value = await api('/department-dashboard')
      else {
        members.value = await api('/members')
        if (mode === 'member-add') departments.value = await api('/departments')
        if (mode === 'member-accounts') bulk.prune(eligibleMembers())
        if (mode === 'member-delete') bulk.prune(members.value.filter(item => item.role !== 'president'))
      }
    }

    async function run(action) {
      if (busy.value) return
      busy.value = true
      error.value = notice.value = ''
      importErrors.value = []
      try { await action() }
      catch (failure) {
        error.value = failure.message
        importErrors.value = failure.details?.errors || []
      }
      finally { busy.value = false }
    }
    onPageRefresh(() => run(refresh))
    function beforeUnload(event) {
      if (!credentials.pending() && !busy.value) return
      event.preventDefault()
      event.returnValue = ''
    }
    onMounted(() => window.addEventListener('beforeunload', beforeUnload))
    onUnmounted(() => window.removeEventListener('beforeunload', beforeUnload))
    // 普通标签切换保留页面和初始密码；关闭标签及退出由工作台统一检查。
    onBeforeRouteLeave(() => !session.account || !busy.value)

    function ensureExported() {
      if (credentials.pending()) throw new Error('请先导出当前批次初始账号，再开通下一批')
    }

    function form(inputs, label, action, className) {
      return h('form', { class:className, onSubmit: event => {
        event.preventDefault()
        const values = new FormData(event.currentTarget)
        run(async () => { await action(values); await refresh() })
      } }, [...inputs, h('button', { disabled: busy.value }, label)])
    }

    function field(label, name, options = {}) {
      return h('label', [label, h('input', { name, required: true, maxlength: 120, ...options })])
    }

    function template(name, columns) {
      const book = utils.book_new()
      const sheet = utils.aoa_to_sheet([columns])
      if (columns[0] === 'id') {
        for (let row = 2; row <= 1001; row++) sheet['A' + row] = { t: 's', v: '', z: '@' }
        sheet['!ref'] = 'A1:F1001'
      }
      utils.book_append_sheet(book, sheet, '导入模板')
      writeFile(book, name + '.xlsx')
    }

    function readCredentials(accounts) {
      credentials.replace(accounts)
      notice.value = accounts.length ? '已开通 ' + accounts.length + ' 个账号。请在离开页面前导出初始密码。' : '没有需开通的新账号'
    }

    function exportCredentials() {
      exportTables('成员初始账号', { 初始账号: newAccounts.value.map(account => ({
        成员编号: account.memberId, 账号: account.username, 初始密码: account.password,
      })) })
      credentials.exported.value = true
      notice.value = '已发起账号文件下载，请确认文件保存成功后再离开；本页仍可重新导出。'
    }

    function uploadForm(path, title, columns) {
      return h('section', { class: 'profile-panel' }, [
        h('h2', title),
        h('button', { onClick: () => template(title + '模板', columns) }, '下载 Excel 模板'),
        form([
          field('Excel 文件', 'file', { type: 'file', accept: '.xlsx' }),
        ], '批量导入', async values => {
          const result = await request('/' + path, {
            method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: values.get('file'),
          })
          notice.value = '已导入 ' + result.count + ' 条记录' + (path === 'roster-imports' ? '，如需登录请前往「开通系统账号」' : '')
        }),
      ])
    }

    function departmentView() {
      return [
        h('dl', { class: 'metrics' }, [
          ['部门数量', data.value.length],
          ['在职成员', data.value.reduce((sum, item) => sum + item.active_members, 0)],
          ['已配置部长的部门', data.value.filter(item => item.managers).length],
        ].map(([label, count]) => h('div', { class: 'metric', key: label }, [h('dt', label), h('dd', count)]))),
        h('div', { class: 'department-create-area functional-panel' }, [
          h('h2', '维护部门'), form([field('新部门名称', 'name', { maxlength: 80 })], '创建部门',
            values => api('/departments', 'POST', { name: values.get('name') })),
          h('button', { type: 'button', 'aria-expanded': departmentImportOpen.value, onClick: () => { departmentImportOpen.value = !departmentImportOpen.value } }, departmentImportOpen.value ? '收起批量导入 ▴' : '批量导入部门 ▾'),
          departmentImportOpen.value ? h(ElDialog, { modelValue: true, 'onUpdate:modelValue': value => { departmentImportOpen.value = value }, title: '批量导入部门', width: 'min(640px,94vw)', class: 'statistics-detail-dialog' }, { default: () => uploadForm('department-imports', '批量导入部门', ['部门名称']) }) : null,
        ]),
        h('h2', '已有部门'),
        h('div', { class: 'department-card-grid compact-details', tabindex: 0, role: 'region', 'aria-label': '已有部门明细' }, data.value.map(item => h('section', { class: 'profile-panel department-admin-card', key: item.id }, [
          h('h2', item.name), h('p', item.active_members + ' 名在职成员 · ' + item.managers + ' 名部长'),
          form([field('部门名称', 'name', { value: item.name, maxlength: 80 })], '更新名称',
            values => api('/departments/' + item.id, 'PUT', { name: values.get('name') })),
          h('details', { class: 'department-recruitment-requirements' }, [h('summary', '招新要求'),
            form([h('label', ['招新要求（每行一项，未标注按必备项）', h('textarea', { name:'requirements', value:item.recruitment_requirements||'', maxlength:3000, rows:4,
              placeholder:'必备：能提供摄影作品\n必备：能参与活动现场工作\n优先：有视频剪辑经验' })])], '保存招新要求',
              values => api('/departments/'+item.id+'/recruitment-requirements','PUT',{requirements:values.get('requirements')})),
          ]),
          h('button', { disabled: busy.value, onClick: () => {
            if (!window.confirm('确认归档「' + item.name + '」？成员及历史记录将保留，部门不再接收新成员或新活动。')) return
            run(async () => {
              await api('/departments/' + item.id, 'DELETE')
              await refresh()
              notice.value = '部门已归档，成员和历史记录已保留'
            })
          } }, '移除部门'),
        ]))),
      ]
    }

    function addView() {
      return [
        h('div',{class:'member-import-toolbar'},[
          h('div',{class:'member-import-tabs',role:'group','aria-label':'成员添加方式'},[
            h('button',{type:'button','aria-pressed':!manualAdd.value,onClick:()=>{manualAdd.value=false}},'Excel 批量导入'),
            h('button',{type:'button','aria-pressed':manualAdd.value,onClick:()=>{manualAdd.value=true}},'手动新增成员'),
          ]),
        ]),
        h('div',{class:'file-import-layout compact-details',style:manualAdd.value?{display:'none'}:null},[
          h('section',{class:'import-template-panel'},[
            h('h2','Excel 模板'),
            h('div',{class:'import-template-fields'},rosterColumns.map((name,index)=>h('div',{key:name},[h('span',String(index+1).padStart(2,'0')),h('strong',name)]))),
            h('button',{type:'button',disabled:busy.value,onClick:()=>template('批量导入成员模板',rosterColumns)},'下载 Excel 模板'),
            h('p','成员编号按文本填写，保留前导零。'),
          ]),
          h('section',{class:'import-upload-panel'},[
            h('h2','上传成员名单'),
            form([
              filePicker({title:'选择 Excel 文件',label:'Excel 文件',accept:'.xlsx',limit:'仅支持 .xlsx',disabled:busy.value,onChange:event=>{importName.value=event.target.files?.[0]?.name||''}}),
              h('p',{class:'upload-file-name'},importName.value||'尚未选择文件'),
            ],'批量导入',async values=>{
              const result=await request('/roster-imports',{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:values.get('file')})
              notice.value='已导入 '+result.count+' 条成员记录'
            },'file-import-form'),
          ]),
        ]),
        h('section',{class:'member-manual-panel compact-details',style:manualAdd.value?null:{display:'none'}},[
          h('header',[h('span',{class:'import-step'},'单个成员'),h('h2','填写成员资料')]),
          form([
          field('成员编号', 'rosterId', { maxlength: 80 }), field('姓名', 'displayName', { maxlength: 80 }),
          field('学院', 'college'), field('专业', 'major'), field('部门职责', 'duty'),
          h('label', ['所处部门', h('select', { name: 'departmentId', required: true }, [
            h('option', { value: '' }, '请选择'),
            ...departments.value.map(item => h('option', { value: item.id, key: item.id }, item.name)),
          ])]),
        ], '新增成员', async values => {
          const payload = Object.fromEntries(values)
          payload.departmentId = Number(payload.departmentId)
          await api('/members', 'POST', payload)
          notice.value = '成员已入册'
        },'member-manual-form'),
        ]),
      ]
    }

    function accountView() {
      return [
        newAccounts.value.length ? h('button', { onClick: exportCredentials }, '导出本次初始账号 Excel') : null,
        credentials.pending() ? h('p', { role: 'status' }, '当前批次尚未导出，请先保存初始账号文件。') : null,
        !busy.value && !eligibleMembers().length ? h('p', { class: 'empty' }, '暂无待开通账号的成员，可先导入成员或确认是否已开通。') : null,
        accountControls.controls('搜索姓名或部门'), bulk.toolbar(accountControls.rows.value),
        h('div', { class: 'compact-details member-choice-list', tabindex: 0, role: 'region', 'aria-label': '待开通账号成员' }, memberCards(accountControls.rows.value, bulk)), accountControls.pagination(),
        h('button', { class: 'primary member-batch-submit', disabled: busy.value || credentials.pending() || !selected.value.length || selected.value.length > 100, onClick: () => run(async () => {
          ensureExported()
          readCredentials(await api('/member-account-batches', 'POST', { memberIds: selected.value }))
          selected.value = []
          await refresh()
        }) }, '开通所选账号（' + selected.value.length + '）'),
      ]
    }

    function removeView() {
      return [
        removeControls.controls('搜索成员或部门'), bulk.toolbar(removeControls.rows.value),
        h('div', { class: 'compact-details member-choice-list', tabindex: 0, role: 'region', 'aria-label': '可移除成员' }, memberCards(removeControls.rows.value, bulk)), removeControls.pagination(),
        h('button', { class: 'danger member-batch-submit', disabled: busy.value || !selected.value.length || selected.value.length > 100, onClick: () => {
          const names = members.value.filter(item => selected.value.includes(item.id)).map(item => item.display_name).join('、')
          if (!window.confirm('确认移除所选 ' + selected.value.length + ' 位成员：' + names + '？历史记录将保留。')) return
          run(async () => {
            const result = await api('/member-archive-batches', 'POST', { memberIds: selected.value })
            bulk.clear(); await refresh(); notice.value = '已移除 ' + result.count + ' 位成员，历史已保留'
          })
        } }, '移除所选成员（' + selected.value.length + '）'),
      ]
    }

    function handoverView() {
      const owner = account().role === 'president'
      const source = members.value.find(item => item.id === (owner ? Number(fromId.value) : account().id))
      const targets = members.value.filter(item => item.active && (handoverKind.value === 'club'
        ? item.role === 'department_admin' : item.role === 'member' && item.has_password_account && !item.specialty && item.department_id === source?.department_id))
      return [
        owner ? h('p', [h('a', { href: clubApiUrl('/api/club-archives/current') }, '下载社团归档')]) : null,
        form([
          owner ? h('label', ['交接类型', h('select', { value: handoverKind.value, onChange: event => { handoverKind.value = event.target.value; handoverPreview.value = null } }, [
            h('option', { value: 'department' }, '部长权限交接'), h('option', { value: 'club' }, '社长权限交接'),
          ])]) : null,
          owner && handoverKind.value === 'department' ? h('label', ['原部长', h('select', { required: true, value: fromId.value, onChange: event => { fromId.value = event.target.value; handoverPreview.value = null } }, [
            h('option', { value: '' }, '请选择'), ...members.value.filter(item => item.active && item.role === 'department_admin').map(item => h('option', { value: item.id }, item.display_name + ' · ' + item.department)),
          ])]) : null,
          h('label', ['继任者', h('select', { name: 'memberId', required: true }, [h('option', { value: '' }, '请选择'),
            ...targets.map(item => h('option', { value: item.id }, item.display_name + ' · ' + item.department))])]),
        ], '核对交接信息', async values => {
          const target = targets.find(item => item.id === Number(values.get('memberId')))
          if (target) handoverPreview.value = { kind: handoverKind.value, sourceId: source?.id, targetId: target.id, name: target.display_name, department: target.department }
        }),
        handoverPreview.value ? h('section', { class: 'handover-confirmation' }, [
          h('h3', '二次确认'), h('p', '将' + (handoverPreview.value.kind === 'club' ? '社长' : handoverPreview.value.department + '部长') + '权限交给「' + handoverPreview.value.name + '」。原任转为普通成员，相关会话会失效。'),
          form([h('label', ['请输入继任者姓名：' + handoverPreview.value.name, h('input', { name: 'confirmationName', required: true, autocomplete: 'off' })])], '确认转让权限', async values => {
            const entry = handoverPreview.value
            if (values.get('confirmationName').trim() !== entry.name) throw new Error('姓名不一致，请重新核对')
            if (!confirmCredentialLoss('member-accounts')) return
            if (!window.confirm('最终确认：将权限交给「' + entry.name + '」？此操作会使相关账号退出登录。')) return
            const result = await api(entry.kind === 'club' ? '/club-handovers' : '/department-handovers', 'POST', {
              memberId: entry.targetId, fromMemberId: entry.sourceId, confirmationName: entry.name, confirmed: true,
            })
            handoverPreview.value = null
            if (entry.kind === 'club' || result?.requiresLogin) window.location.reload()
            else { await refresh(); notice.value = '部长权限已交接，继任者可使用原成员账号登录管理端' }
          }),
          h('button', { onClick: () => { handoverPreview.value = null } }, '取消交接'),
        ]) : null,
      ]
    }

    return () => h('section', { class: { 'compact-dashboard': ['departments','member-add','member-accounts','member-delete'].includes(mode), 'department-management': mode === 'departments','member-import-page':mode==='member-add','file-import-page':mode==='member-add','member-selection-workspace':['member-accounts','member-delete'].includes(mode) } }, [
      error.value ? h('p', { role: 'alert' }, error.value) : null,
      importErrors.value.length ? h('ul', { role: 'alert',class:'member-import-errors' }, importErrors.value.map((item, index) =>
        h('li', { key: index }, '第 ' + item.row + ' 行：' + item.message))) : null,
      notice.value ? h('p', { role: 'status' }, notice.value) : null,
      busy.value ? h('p', { role: 'status' }, '正在处理，请稍候…') : null,

      ...({ departments: departmentView, 'member-add': addView, 'member-accounts': accountView, 'member-delete': removeView, 'member-handover': handoverView })[mode](),
    ])
  },
}
