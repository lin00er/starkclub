import {clubApiUrl} from '../club-scope.js'
import PageFilterReset from '../components/page-filter-reset.js'
import ReviewerSelect from '../components/reviewer-select.js'
import { submissionFeedback } from '../components/submission-feedback.js'
import { h, ref } from 'vue'
import { ElDialog } from 'element-plus'
import { utils, writeFile } from 'xlsx'
import { api, request } from '../api/index.js'
import { exportTables } from '../export.js'
import { useListControls } from '../components/list-controls.js'
import { useRoute } from 'vue-router'
import { onPageRefresh } from '../components/page-refresh.js'
import DataBars from '../components/data-bars.js'
import { encodeAttachment } from '../attachment.js'
import { previewButton } from '../components/file-preview.js'
import { statusBadge } from '../components/status-badge.js'
import { useBulkSelection } from '../components/bulk-selection.js'
import {hasFeature} from '../components/feature-access.js'
import {filePicker} from '../components/upload-file.js'
import {useInventoryChoices} from '../components/inventory-choices.js'

const loanStatuses = { pending: '待审批', approved: '借用中', rejected: '已退回', returned: '已归还' }
const formatTime = value => value ? new Date(value * 1000).toLocaleString() : '历史记录未填写'
function field(label, name, options = {}) {
  return h('label', [label, h('input', { name, required: true, ...options })])
}
function table(columns, rows) {
  return h('div', { class: 'table-scroll compact-details', tabindex: 0, 'aria-label': '物资明细' }, [h('table', [
    h('thead', [h('tr', columns.map(([label]) => h('th', label)))]),
    h('tbody', rows.map(item => h('tr', { key: item.id }, columns.map(([, render]) => h('td', render(item)))))),
  ])])
}

export default {
  props: { mode: String, account: Object },
  setup(props) {
    const inventory = ref([]), loans = ref([]), departments = ref([])
    const busy = ref(false), error = ref(''), notice = ref(''), errors = ref([])
    const stockEditor = ref(false)
    const importName=ref('')
    const activeSubmission = ref(''), borrowItems=ref([{key:1,resourceId:'',quantity:1}]);let borrowKey=1
    const owner = hasFeature(props.account,'inventory.manage',props.account.role === 'president')
    const route = useRoute()
    const selection = useBulkSelection()
    const requestChoices=useInventoryChoices(()=>inventory.value,{availableOnly:true})
    const stockControls=useListControls(()=>inventory.value,item=>[item.name,item.location,item.stocked_at,item.quantity,item.available].join(' '),[
      {key:'availability',label:'库存情况',value:item=>item.available===0?'empty':item.available<item.quantity?'borrowed':'available',options:()=>[['available','全部可用'],['borrowed','部分借出'],['empty','无可用库存']]},
      {key:'location',label:'存放地点',value:item=>item.location||'none',options:()=>[...new Set(inventory.value.map(item=>item.location||'none'))].map(value=>[value,value==='none'?'未填写':value])},
    ])
    const loanControls = useListControls(() => loans.value.filter(item => !route.query.id || String(item.id) === String(route.query.id)), item => [item.resource_name, item.department_name, item.display_name].join(' '), [
      { key: 'status', label: '借用状态', value: item => item.status, options: () => Object.entries(loanStatuses) },
      { key: 'department', label: '借用部门', value: item => String(item.department_id ?? ''),
        options: () => [...new Map(loans.value.filter(item => item.department_id != null).map(item => [String(item.department_id), item.department_name])).entries()] },
    ])
    if (props.mode === 'loan-approvals' && !route.query.id) loanControls.selected.value.status = 'pending'
    async function refresh() {
      const values = await Promise.all([api('/inventory'), hasFeature(props.account,'loans.read',true)?api('/loans'):[],
        !hasFeature(props.account,'members.read',true)||props.account.specialty ? Promise.resolve([]) : api('/departments')])
      ;[inventory.value, loans.value, departments.value] = values
      selection.prune(loans.value.filter(item => item.can_review))
    }
    async function run(action) {
      if (busy.value) return
      busy.value = true
      error.value = notice.value = ''
      errors.value = []
      try { await action() } catch (failure) { error.value = failure.message; errors.value = failure.details?.errors || [] }
      finally { busy.value = false }
    }
    onPageRefresh(() => run(refresh))
    function button(label, action) {
      return h('button', { type: 'button', disabled: busy.value, onClick: () => run(action) }, label)
    }
    function form(children, label, action, className) {
      return h('form', { class:className,onSubmit: event => {
        event.preventDefault()
        activeSubmission.value = label
        const element = event.currentTarget, values = new FormData(element)
        run(async () => { await action(values); element.reset(); await refresh() })
      } }, [...children, h('button', { class:'primary application-submit',disabled: busy.value }, label), activeSubmission.value === label ? submissionFeedback(notice.value || '申请已保存', error.value, busy.value) : null])
    }
    function stockView() {
      const total = inventory.value.reduce((sum, item) => sum + item.quantity, 0)
      const available = inventory.value.reduce((sum, item) => sum + item.available, 0)
      return [
        h('dl', { class: 'metrics' }, [['物资种类', inventory.value.length], ['库存总数', total], ['当前可用', available], ['已借出', total - available]]
          .map(([label, value]) => h('div', { class: 'metric' }, [h('dt', label), h('dd', value)]))),
        h('div', { class: 'dashboard-charts' }, [
          h(DataBars, { title: '库存使用情况', type: 'donut', entries: [{ label: '当前可用', value: available, color: '#0e9384' }, { label: '已借出', value: total - available }] }),
          h(DataBars, { title: '库存数量 · 前 6 项', entries: [...inventory.value].sort((a, b) => b.quantity - a.quantity).slice(0, 6).map(item => ({ label: item.name, value: item.quantity })) }),
          h(DataBars, { title: '物资地点分布', type: 'segments', entries: [...new Map(inventory.value.map(item => [item.location || '未填写地点', 0])).keys()].map((location,index) => ({ label: location, color:'hsl('+((index*137.508)%360).toFixed(2)+' 62% 47%)', value: inventory.value.filter(item => (item.location || '未填写地点') === location).reduce((sum, item) => sum + item.quantity, 0) })) }),
        ]),
        owner ? h('a', { href: clubApiUrl('/api/inventory-examples') }, '下载测试物资列表（Excel）') : null,
        stockControls.controls('搜索物资名称、存放地点'),
        table([['物资名称', item => item.name], ['数量', item => item.quantity], ['可用数量', item => item.available],
          ['地点', item => item.location || '未填写'], ['入库时间', item => item.stocked_at || '未填写']], stockControls.rows.value),
        stockControls.pagination(),
        h('div', { class: 'compact-actions' }, [
          button('导出物资台账', () => exportTables('物资台账', { 物资: stockControls.filtered.value })),
          owner ? button('新增 / 更新库存', () => { stockEditor.value = true }) : null,
        ]),

        !inventory.value.length ? h('p', { class: 'empty' }, '暂无物资，请社长通过批量导入建立台账。') : null,
        owner && stockEditor.value ? h(ElDialog, { modelValue: true, 'onUpdate:modelValue': value => { stockEditor.value = value }, title: '新增或更新库存', width: 'min(600px,94vw)', class: 'statistics-detail-dialog' }, { default: () => form([
          field('物资名称', 'name', { maxlength: 120 }), field('库存总数', 'quantity', { type: 'number', min: 0, max: 100000, step: 1 }),
          field('地点', 'location', { maxlength: 200 }), field('入库时间', 'stockedAt', { type: 'datetime-local' }),
        ], '保存物资', async values => {
          await api('/inventory', 'POST', { ...Object.fromEntries(values), quantity: Number(values.get('quantity')) })
          notice.value = '物资已保存'
        }) }) : null,
      ]
    }
    function importView() {
      return [
        h('div',{class:'file-import-layout compact-details'},[
        h('section',{class:'import-template-panel'},[
        h('h2','Excel 模板'),
        h('div',{class:'import-template-fields'},['物资名称','数量','地点','入库时间'].map((name,index)=>h('div',{key:name},[h('span',String(index+1).padStart(2,'0')),h('strong',name)]))),
        button('下载物资 Excel 模板', () => {
          const workbook = utils.book_new()
          utils.book_append_sheet(workbook, utils.aoa_to_sheet([['物资名称', '数量', '地点', '入库时间']]), '物资导入')
          writeFile(workbook, '物资导入模板.xlsx')
        }),
        h('p','最多 2 MB、1000 行；时间使用标准日期格式。'),
        ]),
        h('section',{class:'import-upload-panel'},[
        h('h2','上传物资名单'),
        form([filePicker({title:'选择 Excel 文件',label:'Excel 文件（最多 2 MB、1000 行）',accept:'.xlsx',limit:'仅支持 .xlsx · 最多 2 MB',disabled:busy.value,onChange:event=>{importName.value=event.target.files?.[0]?.name||''}}),h('p',{class:'upload-file-name'},importName.value||'尚未选择文件')], '批量导入物资', async values => {
          const file = values.get('file')
          if (!file?.size || file.size > 2 * 1024 * 1024) throw new Error('请选择不超过 2 MB 的非空 Excel 文件')
          const result = await request('/inventory-imports', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file })
          notice.value = '已导入 ' + result.count + ' 条物资'
          importName.value=''
        },'file-import-form'),
        ]),
        ]),
      ]
    }
    function loanView() {
      return [

        props.mode === 'loan-approvals' ? button('查看全部借用记录', loanControls.reset) : null,
        route.query.id ? h(PageFilterReset,{label:'返回全部借用记录'}) : null,
        h('dl', { class: 'metrics' }, [['借用申请', loans.value.length], ['待审批', loans.value.filter(item => item.status === 'pending').length],
          ['借用中', loans.value.filter(item => item.status === 'approved').length], ['已归还', loans.value.filter(item => item.status === 'returned').length],
          ['借出总数量', loans.value.filter(item => item.status === 'approved').reduce((sum, item) => sum + item.quantity, 0)],
          ['逾期待归还', loans.value.filter(item => item.status === 'approved' && item.return_deadline && item.return_deadline < Date.now()/1000).length]]
          .map(([label, value]) => h('div', { class: 'metric' }, [h('dt', label), h('dd', value)]))),
        loanControls.controls('搜索物资、部门、借用人'),
        props.mode === 'loan-approvals' ? [selection.toolbar(loanControls.rows.value.filter(item => item.can_review)),
          h('div',{class:'loan-review-actions'},['approved', 'rejected'].map(status => button(status === 'approved' ? '批量批准借用' : '批量退回借用', async () => {
            if (!selection.ids.value.length) throw new Error('请先勾选待审批申请')
            if (!window.confirm('确认处理所选 ' + selection.ids.value.length + ' 项借用申请？')) return
            await api('/loan-review-batches', 'POST', { loanIds: selection.ids.value, status }); selection.clear(); await refresh()
          })))] : null,
        table([...(props.mode === 'loan-approvals' ? [['选择', item => h('input', { type: 'checkbox', disabled: busy.value || !item.can_review, checked: selection.ids.value.includes(item.id), 'aria-label': '选择' + item.resource_name, onChange: event => selection.toggle(item.id, event.target.checked) })]] : []),
          ['借用物资名称', item => item.resource_name], ['借用物资部门', item => item.department_name || '未分配'],
          ['借用人', item => item.display_name], ['借用数量', item => item.quantity],
          ['是否归还', item => item.status === 'returned' ? '是' : item.status === 'approved' ? '否' : '尚未借出'],
          ['归还截止日期', item => [formatTime(item.return_deadline), item.status === 'approved' && item.return_deadline && item.return_deadline < Date.now() / 1000 ? h('span', { class: 'overdue-label' }, ' 已逾期') : null]],
          ['状态', item => statusBadge(item.status === 'approved' ? 'doing' : item.status, loanStatuses[item.status])],
          ['借用凭据', item => item.files?.length ? item.files.map(file => previewButton(file.name, clubApiUrl('/api/loan-files/') + file.id + '?preview=true')) : '无'],
          ['操作', item => [
            props.mode === 'loan-approvals' && item.can_review ? ['approved', 'rejected'].map(status => button(status === 'approved' ? '批准借用' : '退回', async () => {
              await api('/loans/' + item.id + '/status', 'PUT', { status }); await refresh()
            })) : null,
            item.return_pending ? '归还待审批' : null,
          ]]], loanControls.rows.value),
        loanControls.pagination(),
        !loanControls.rows.value.length ? h('p', { class: 'empty' }, props.mode === 'loan-approvals' && loanControls.selected.value.status === 'pending'
          ? '当前筛选下没有待审批申请，可清空筛选或查看全部借用记录。' : '暂无符合条件的借用记录') : null,
        button('导出借用记录', () => exportTables('物资借用', { 借用: loanControls.filtered.value.map(({ files, ...row }) => row) })),
      ]
    }
    function requestView() {
      return [
        form([
          h('div',{class:'loan-batch-items'},[
            h('h3','选择借用物资'),requestChoices.controls('搜索物资名称或存放地点'),
            h('p',{class:'inventory-choice-count',role:'status'},'可借用 '+requestChoices.filtered.value.length+' 种物资；仅可选择有可用库存的物资'),
            h('div', { class: 'loan-batch-list' }, borrowItems.value.map((row,index)=>h('div',{key:row.key,class:'loan-batch-row'},[
              h('label',['物资 '+(index+1),h('select',{required:true,value:row.resourceId,onChange:event=>{row.resourceId=event.target.value}},[h('option',{value:''},'请选择物资'),...requestChoices.options(row.resourceId).map(item=>h('option',{value:item.id,disabled:item.available<=0||borrowItems.value.some(other=>other!==row&&Number(other.resourceId)===item.id)},item.name+' · 可用 '+item.available+(item.location?' · '+item.location:'')))])]),
              h('label',['数量',h('input',{type:'number',required:true,min:1,max:inventory.value.find(item=>String(item.id)===String(row.resourceId))?.available||1,step:1,value:row.quantity,onInput:event=>{row.quantity=Number(event.target.value)}})]),
              h('button',{type:'button',disabled:busy.value||borrowItems.value.length===1,onClick:()=>{borrowItems.value=borrowItems.value.filter(item=>item.key!==row.key)}},'移除此行'),
            ]))),h('button',{type:'button',disabled:busy.value||borrowItems.value.length>=100,onClick:()=>{borrowItems.value.push({key:++borrowKey,resourceId:'',quantity:1})}},'＋ 添加物资'),
          ]),
          h('fieldset', { class: 'loan-request-fields' }, [h('legend', '申请信息'),
          props.account.specialty ? null : h('label', ['借用部门', h('select', { name: 'departmentId', required: true }, [h('option', { value: '' }, '请选择'),
            ...departments.value.map(item => h('option', { value: item.id }, item.name))])]),
          h(ReviewerSelect, { kind: 'loans' }), field('借用用途', 'purpose', { maxlength: 1000 }), field('归还截止日期', 'returnDeadline', { type: 'datetime-local' }),
          h('label', ['凭据（选填，最多5个，每个3 MB，总计10 MB）', h('input', {
            name: 'files', type: 'file', multiple: true, accept: '.pdf,.png,.jpg,.jpeg,.gif,.webp,.docx,.xlsx,.pptx,.txt,.md,.csv,.mp3,.wav,.m4a,.mp4,.webm',
          })]),
          ]),
        ], '提交借用申请', async values => {
          if(borrowItems.value.some(row=>{const item=inventory.value.find(item=>String(item.id)===String(row.resourceId));return !item||item.available<=0||!Number.isInteger(row.quantity)||row.quantity<1||row.quantity>item.available}))throw new Error('请选择有可用库存的物资，借用数量不能超过当前可用数量')
          const files = values.getAll('files').filter(file => file.size)
          if (files.length > 5 || files.reduce((sum, file) => sum + file.size, 0) > 10 * 1024 * 1024) throw new Error('凭据最多5个，每个3 MB，总计10 MB')
          const attachments = await Promise.all(files.map(encodeAttachment))
          const result=await api('/loan-application-batches','POST',{reviewerId:Number(values.get('reviewerId'))||null,items:borrowItems.value.map(row=>({resourceId:Number(row.resourceId),quantity:row.quantity})),departmentId:Number(values.get('departmentId'))||null,purpose:values.get('purpose'),returnDeadline:new Date(values.get('returnDeadline')).getTime()/1000,attachments})
          borrowItems.value=[{key:++borrowKey,resourceId:'',quantity:1}]
          notice.value='已提交 '+result.count+' 项借用申请，批准后占用库存'
        }),
      ]
    }
    return () => h('section', { class: { 'compact-dashboard': ['inventory','inventory-import','loans','loan-approvals','loan-request'].includes(props.mode), 'file-import-page':props.mode==='inventory-import','preserve-dashboard': props.mode === 'inventory', 'loan-request-page': props.mode === 'loan-request' } }, [

      error.value ? h('p', { role: 'alert' }, error.value) : null,
      errors.value.length ? h('ul', errors.value.map(item => h('li', '第 ' + item.row + ' 行：' + item.message))) : null,
      notice.value ? h('p', { role: 'status' }, notice.value) : null,
      busy.value ? h('p', { role: 'status' }, '正在处理…') : null,
      ...(props.mode === 'inventory-import' ? importView() : ['loans', 'loan-approvals'].includes(props.mode) ? loanView() : props.mode === 'loan-request' ? requestView() : stockView()),
    ])
  },
}
