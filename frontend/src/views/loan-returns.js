import {clubApiUrl} from '../club-scope.js'
import ReviewerSelect from '../components/reviewer-select.js'
import { submissionFeedback } from '../components/submission-feedback.js'
import { h, ref } from 'vue'
import { api } from '../api/index.js'
import { encodeAttachment } from '../attachment.js'
import { useListControls } from '../components/list-controls.js'
import { useBulkSelection } from '../components/bulk-selection.js'
import { onPageRefresh } from '../components/page-refresh.js'
import { statusBadge } from '../components/status-badge.js'
import { previewButton } from '../components/file-preview.js'
import DataChart from '../components/data-bars.js'

const labels = { pending: '待审批', approved: '归还通过', rejected: '归还退回' }
export default {
  props: { mode: String, account: { type: Object, required: true } },
  setup(props) {
    const loans = ref([]), returns = ref([]), busy = ref(false), error = ref(''), notice = ref('')
    const selection = useBulkSelection()
    const reviewing = props.mode === 'loan-return-approvals'
    const controls = useListControls(() => reviewing ? returns.value : loans.value.filter(item => item.status === 'approved' && item.member_id === props.account.id),
      item => [item.resource_name, item.department_name, item.display_name].join(' '), [
        { key: 'department', label: '部门', value: item => String(item.department_id ?? ''), options: () => [...new Map((reviewing?returns.value:loans.value).map(item => [String(item.department_id ?? ''), item.department_name || '未分配'])).entries()] },
        ...(reviewing ? [{ key: 'status', label: '归还状态', value: item => item.status, options: () => Object.entries(labels) }] : []),
      ])
    if (reviewing) controls.selected.value.status = 'pending'
    const eligible = item => reviewing ? item.can_review : item.member_id === props.account.id && item.can_return
    async function refresh() {
      ;[loans.value, returns.value] = await Promise.all([api('/loans'), api('/loan-returns')])
      selection.prune((reviewing ? returns.value : loans.value).filter(eligible))
    }
    async function run(action) {
      if (busy.value) return
      busy.value = true; error.value = ''; notice.value = ''
      try { await action() } catch (failure) { error.value = failure.message }
      finally { busy.value = false }
    }
    onPageRefresh(() => run(refresh))
    function button(text, action) { return h('button', { type: 'button', disabled: busy.value, onClick: () => run(action) }, text) }
    async function review(status) {
      if (!selection.ids.value.length) throw new Error('请先勾选待审批归还')
      const reason = status === 'rejected' ? window.prompt('请填写本批归还的退回理由') : ''
      if (reason === null) return
      if (status === 'rejected' && !reason.trim()) throw new Error('退回必须填写理由')
      if (!window.confirm('确认' + (status === 'approved' ? '通过' : '退回') + '所选 ' + selection.ids.value.length + ' 项归还？通过后恢复对应库存。')) return
      const result = await api('/loan-return-review-batches', 'POST', { returnIds: selection.ids.value, status, reason })
      selection.clear(); await refresh(); notice.value = '已处理 ' + result.count + ' 项归还'
    }
    function recordTable() { return h('div', { class: 'table-scroll compact-details' }, h('table', [
        h('thead', h('tr', ['选择', '物资 / 数量', '部门 / 借用人', '状态', '归还说明', '凭证预览', '审核情况'].map(text => h('th', text)))),
        h('tbody', controls.rows.value.map(item => {
          const history = reviewing ? item : returns.value.find(record => record.loan_id === item.id)
          return h('tr', { key: item.id }, [
            h('td', h('input', { type: 'checkbox', 'aria-label': '选择' + item.resource_name, disabled: busy.value || !eligible(item), checked: selection.ids.value.includes(item.id), onChange: event => selection.toggle(item.id, event.target.checked) })),
            h('td', item.resource_name + ' × ' + item.quantity), h('td', (item.department_name || '未分配') + ' · ' + item.display_name),
            h('td', statusBadge(reviewing ? item.status : item.return_pending ? 'pending' : history?.status === 'rejected' ? 'rejected' : 'available', reviewing ? labels[item.status] : item.return_pending ? '归还待审批' : history?.status === 'rejected' ? '被退回，可重新提交' : '可申请归还')),
            h('td', history?.note || '—'), h('td', history?.files?.map(file => previewButton(file.name, clubApiUrl('/api/loan-return-files/') + file.id + '?preview=true')) || '—'),
            h('td', history ? (history.reviewer_name || '尚未审核') + (history.review_note ? ' · ' + history.review_note : '') : '—'),
          ])
        })),
      ])) }
    return () => h('section', { class: 'compact-dashboard return-application-page' }, [
      reviewing ? h('h2', '物资归还审批') : null,
      error.value ? h('p', { role: 'alert' }, error.value) : null,
      notice.value ? h('p', { role: 'status' }, notice.value) : null,
      reviewing ? h('section', { class: 'return-dashboard', 'aria-label': '归还审批统计' }, [
        h('dl', { class: 'metrics' }, [['归还申请总数',returns.value.length],['待审批单数',returns.value.filter(item=>item.status==='pending').length],['待审批数量',returns.value.filter(item=>item.status==='pending').reduce((sum,item)=>sum+item.quantity,0)],['已归还数量',returns.value.filter(item=>item.status==='approved').reduce((sum,item)=>sum+item.quantity,0)]].map(([label,count])=>h('div',{class:'metric'},[h('dt',label),h('dd',count)]))),
        h('div', { class: 'dashboard-charts' }, [h(DataChart,{compact:true,title:'归还申请进度',type:'donut',entries:Object.entries(labels).map(([status,label])=>({label,value:returns.value.filter(item=>item.status===status).length}))}),
          h(DataChart,{compact:true,title:'部门待审归还数量',type:'segments',entries:[...new Set(returns.value.map(item=>item.department_id))].map(id=>({label:returns.value.find(item=>item.department_id===id)?.department_name||'未分配',value:returns.value.filter(item=>item.department_id===id&&item.status==='pending').reduce((sum,item)=>sum+item.quantity,0)}))})]),
      ]) : null,
      controls.controls('搜索物资、借用人、部门'),
      selection.toolbar(controls.rows.value.filter(eligible)),
      reviewing ? [
        recordTable(), controls.pagination(),
        !controls.rows.value.length ? h('p', { class: 'empty' }, '暂无符合条件的记录') : null,
        h('div', { class: 'document-actions' }, [button('批量通过归还', () => review('approved')), button('批量退回归还', () => review('rejected'))]),
      ] : h('div', { class: 'return-request-workspace compact-details' }, [
        h('section', { class: 'compact-table-panel return-loan-list', 'aria-label': '可归还借用记录' }, [
        recordTable(), controls.pagination(),
          !controls.rows.value.length ? h('p', { class: 'empty' }, '暂无符合条件的记录') : null,
        ]),
        h('aside', { class: 'return-submission', 'aria-label': '归还申请详情' }, [
h('form', { onSubmit: event => {
        event.preventDefault()
        const element = event.currentTarget, data = new FormData(element)
        run(async () => {
          if (!selection.ids.value.length) throw new Error('请先勾选要归还的物资')
          const files = data.getAll('files').filter(file => file.size)
          if (!files.length || files.length > 5 || files.some(file => file.size > 3 * 1024 * 1024) || files.reduce((sum, file) => sum + file.size, 0) > 10 * 1024 * 1024) throw new Error('请上传1～5个凭证，每个最多3 MB，总计10 MB')
          const attachments = await Promise.all(files.map(encodeAttachment))
          if (!window.confirm('确认提交所选 ' + selection.ids.value.length + ' 项整单归还及凭证？')) return
          await api('/loan-return-submissions', 'POST', { reviewerId: Number(data.get('reviewerId')) || null, loanIds: selection.ids.value, note: data.get('note'), attachments })
          selection.clear(); element.reset(); await refresh(); notice.value = '归还已提交，等待审批'
        })
      } }, [h(ReviewerSelect, { kind: 'returns', departmentId: loans.value.find(item => selection.ids.value.includes(item.id))?.department_id }), h('label', ['归还说明', h('textarea', { name: 'note', required: true, maxlength: 2000 })]),
        h('label', ['归还凭证（1～5个）', h('input', { name: 'files', type: 'file', multiple: true, required: true, accept: '.pdf,.png,.jpg,.jpeg,.gif,.webp,.docx,.xlsx,.pptx,.txt,.md,.csv,.mp3,.wav,.m4a,.mp4,.webm' })]),
        h('button', { class:'primary application-submit',disabled: busy.value }, '提交批量归还申请'), submissionFeedback(notice.value, error.value, busy.value)])
        ]),
      ]),
    ])
  },
}
