import {clubApiUrl} from '../club-scope.js'
import PageFilterReset from '../components/page-filter-reset.js'
import ReviewerSelect from '../components/reviewer-select.js'
import { submissionFeedback } from '../components/submission-feedback.js'
import {hasFeature} from '../components/feature-access.js'
import { useBulkSelection, memberCards } from '../components/bulk-selection.js'
import { previewButton } from '../components/file-preview.js'
import { h, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { api } from '../api/index.js'
import { encodeAttachment } from '../attachment.js'
import { exportTables } from '../export.js'
import { useListControls } from '../components/list-controls.js'
import { onPageRefresh } from '../components/page-refresh.js'
import { ElDialog } from 'element-plus'

const labels = { pending: '待审核', approved: '审核通过', rejected: '审核驳回', paid: '已登记付款' }
export default {
  props: { mode: String, account: Object },
  setup(props) {
    const route = useRoute()
    const entries = ref([]), activities = ref([]), reviewers = ref([]), permission = ref({}), departments = ref([])
    const error = ref(''), notice = ref(''), busy = ref(false)
    const activeSubmission = ref('')
    const selectedExpense = ref(null)
    const reviewerSelection = useBulkSelection()
    const reviewerControls = useListControls(() => reviewers.value.filter(item => item.role !== 'president'), item => item.display_name + ' ' + item.department_name, [
      { key: 'department', label: '部门', value: item => item.department_id, options: () => [...new Map(reviewers.value.filter(item => item.department_id != null).map(item => [String(item.department_id), item.department_name])).entries()] },
      { key: 'permission', label: '审核权限', value: item => item.enabled ? 'yes' : 'no', options: () => [['yes','已授权'],['no','未授权']] },
    ])
    const controls = useListControls(() => entries.value.filter(item =>
      (props.mode !== 'reimbursement-review' || item.status === 'pending') &&
      (props.mode !== 'reimbursement-payment' || ['approved','paid'].includes(item.status)) && (!route.query.id || String(item.id) === String(route.query.id))),
      item => [item.reference_no, item.purpose, item.display_name, item.department_name, item.review_note].join(' '), [
        { key: 'department', label: '部门', value: item => item.department_id ?? 'none', options: () => [...new Map(entries.value.map(item => [String(item.department_id ?? 'none'), item.department_name || '未分配部门'])).entries()] },
        { key: 'activity', label: '活动', value: item => item.activity_id ?? 'none', options: () => [...new Map(entries.value.map(item => [String(item.activity_id ?? 'none'), item.activity_title || '未关联活动'])).entries()] },
        ...(['reimbursement-review','reimbursement-payment'].includes(props.mode) ? [] : [{ key: 'status', label: '审核状态', value: item => item.status, options: () => Object.entries(labels) }]),
      ])
    async function refresh() {
      permission.value = await api('/reimbursement-permissions/current')
      entries.value = hasFeature(props.account,'expenses.read',true)?await api('/reimbursements'):[]
      if (props.mode === 'reimbursement-request' && !props.account.specialty) activities.value = await api('/activities')
      if (props.mode === 'reimbursement-request' && props.account.role === 'president') departments.value = await api('/departments')
      if (props.mode === 'reimbursement-permissions') {
        reviewers.value = await api('/reimbursement-reviewers')
        reviewerSelection.prune(reviewers.value.filter(item => item.role !== 'president'))
      }
    }
    async function run(action) {
      if (busy.value) return
      busy.value = true; error.value = notice.value = ''
      try { await action() } catch (failure) { error.value = failure.message }
      finally { busy.value = false }
    }
    onPageRefresh(() => run(refresh))
    function form(children, label, action) {
      return h('form', { onSubmit: event => {
        event.preventDefault()
        activeSubmission.value = label
        const element = event.currentTarget, values = new FormData(element)
        run(async () => { await action(values); element.reset(); await refresh() })
      } }, [...children, h('button', { disabled: busy.value }, label), activeSubmission.value === label ? submissionFeedback(notice.value || '申请已保存', error.value, busy.value) : null])
    }
    function requestView() {
      return [
        form([
          h('label', ['报销事由', h('textarea', { name: 'purpose', required: true, maxlength: 1000 })]),
          h('label', ['事务开始日期', h('input', { name: 'expenseStartDate', type: 'date', required: true })]),
          h('label', ['事务结束日期', h('input', { name: 'expenseEndDate', type: 'date', required: true })]),
          h('label', ['报销金额（元）', h('input', { name: 'amount', type: 'number', required: true, min: '0.01', max: '1000000', step: '0.01' })]),
          props.account.role === 'president' ? h('label', ['报销归属部门（由其他授权人审核）', h('select', { name: 'departmentId', required: true }, [
            h('option', { value: '' }, '请选择'), ...departments.value.map(item => h('option', { value: item.id }, item.name)),
          ])]) : null,
          h('label', ['关联活动（选填）', h('select', { name: 'activityId' }, [h('option', { value: '' }, '不关联'),
            ...activities.value.filter(item => item.status === 'approved').map(item => h('option', { value: item.id }, item.title))])]),
          h(ReviewerSelect, { kind: 'expenses' }), h('label', ['凭证附件（最多 5 个，每个 3 MB，总计 10 MB）', h('input', { type: 'file', name: 'files', multiple: true,
            accept: '.pdf,.png,.jpg,.jpeg,.txt,.docx,.xlsx' })]),
        ], '提交报销申请', async values => {
          const files = values.getAll('files').filter(file => file.size)
          if (files.length > 5 || files.reduce((sum, file) => sum + file.size, 0) > 10 * 1024 * 1024) throw new Error('每单最多 5 个附件、总计 10 MB')
          const attachments = await Promise.all(files.map(encodeAttachment))
          await api('/reimbursements', 'POST', { reviewerId: Number(values.get('reviewerId')) || null, purpose: values.get('purpose'), amountCents: Math.round(Number(values.get('amount')) * 100),
            expenseStartDate: values.get('expenseStartDate'), expenseEndDate: values.get('expenseEndDate'),
            activityId: Number(values.get('activityId')) || null, departmentId: Number(values.get('departmentId')) || null, attachments })
          notice.value = '报销单已提交，可在历史报销单查看审核进度'
        }),
      ]
    }
    function expenseDetails(item) {
      return [
        h('div', { class: 'expense-detail-summary' }, [h('strong', { class: 'expense-amount' }, '¥ ' + (item.amount_cents / 100).toFixed(2)), h('span', { class: ['approval-chip', item.status] }, labels[item.status])]),
        h('h3', item.purpose),
        h('dl', { class: 'expense-facts' }, [
          ['申请人', item.display_name], ['归属部门', item.department_name || '未分配'], ['单号', item.reference_no || '#' + item.id],
          ['事务日期', item.expense_start_date ? item.expense_start_date + ' 至 ' + item.expense_end_date : '历史记录未填写'],
          ['申请时间', item.create_time], ['关联活动', item.activity_title || '未关联'], ['指定审核人', item.assigned_reviewer_name || '历史申请未指定'], ['实际审核人', item.reviewer_name || '待审核'], ['付款登记时间', item.paid_at || '未登记'],
        ].map(([title, value]) => h('div', [h('dt', title), h('dd', value)]))),
        item.review_note ? h('p', { class: item.status === 'rejected' ? 'rejection-note' : '' }, '审核说明：' + item.review_note) : null,
        item.over_budget ? h('p', { class: 'rejection-note' }, '该活动累计申请金额超出预算，请核对凭据和预算。') : null,
        h('div', { class: 'expense-attachments' }, [
          item.attachment_id ? previewButton(item.attachment_name || '历史凭证附件', clubApiUrl('/api/attachments/') + item.attachment_id + '?preview=true') : null,
          ...(item.files || []).map(file => h('div', { key: file.id }, [previewButton(file.name, clubApiUrl('/api/reimbursement-files/') + file.id + '?preview=true'), h('a', { href: clubApiUrl('/api/reimbursement-files/') + file.id, download: '' }, '下载')])),
          !item.attachment_id && !item.files?.length ? h('p', { class: 'empty' }, '未上传凭证') : null,
        ]),
      ]
    }
    function registerPayment(item) {
      return run(async () => {
        if (!window.confirm('确认报销单「' + (item.reference_no || item.id) + '」的 ¥' + (item.amount_cents / 100).toFixed(2) + ' 已在线下付款？此操作仅登记，不执行转账。')) return
        await api('/reimbursements/' + item.id + '/payment', 'POST', { confirmed: true })
        await refresh(); notice.value = '已登记付款'
      })
    }
    function unavailableReason(item) {
      if (Number(item.member_id) === Number(props.account.id)) return '本人申请不能自审，请由其他获授权审核人处理。'
      return item.reviewer_id ? '仅指定审核人或社长可在授权范围内处理此单。' : '当前账号无权处理此单，请联系获授权审核人。'
    }
    function historyView() {
      const reviewing = props.mode === 'reimbursement-review', paying = props.mode === 'reimbursement-payment'
      if ((reviewing || paying) && !permission.value.canReview) return [h('p', '你尚未获得报销审核权限，请由社长在“权限分配”页面授予报销审核权限。')]
      const detail = entries.value.find(item => item.id === selectedExpense.value)
      return [
        route.query.id ? h(PageFilterReset,{label:'返回全部报销单'}) : null,
        controls.controls('搜索事由、单号、申请人、部门、驳回理由'),
        h('div', { class: 'expense-list-actions' }, [h('span', '共 ' + controls.filtered.value.length + ' 单'), h('button', { onClick: () => exportTables('报销记录', { 报销: controls.filtered.value.map(({ files, ...item }) => item) }) }, '导出筛选结果')]),
        !controls.rows.value.length ? h('p', { class: 'empty' }, '暂无符合条件的报销单') : null,
        h('div', { class: 'table-scroll expense-history-table compact-details' }, h('table', [
          h('thead', h('tr', ['单号 / 事务日期', '报销事由', '申请人 / 部门', '金额', '状态', '操作'].map(title => h('th', { scope: 'col' }, title)))),
          h('tbody', controls.rows.value.map(item => h('tr', { key: item.id }, [
            h('td', [h('span', item.reference_no || '#' + item.id), h('small', item.expense_start_date || item.create_time)]),
            h('td', h('button', { class: 'expense-row-title', type: 'button', title: item.purpose, onClick: () => { selectedExpense.value = item.id } }, item.purpose)),
            h('td', [h('span', item.display_name), h('small', item.department_name || '未分配')]), h('td', { class: 'expense-row-amount' }, '¥ ' + (item.amount_cents / 100).toFixed(2)),
            h('td', h('span', { class: ['approval-chip', item.status] }, labels[item.status])),
            h('td', [h('button', { type: 'button', onClick: () => { selectedExpense.value = item.id } }, reviewing && item.can_review ? '查看 / 审核' : '查看详情'), reviewing && !item.can_review ? h('small', unavailableReason(item)) : null, paying && item.status === 'approved' ? item.can_pay ? h('button', { disabled: busy.value, onClick: () => registerPayment(item) }, '登记已付款') : h('small', unavailableReason(item)) : null]),
          ]))),
        ])), controls.pagination(),
        detail ? h(ElDialog, { modelValue: true, 'onUpdate:modelValue': value => { if (!value) selectedExpense.value = null }, title: '报销单详情', width: 'min(720px,94vw)', top: '6vh', class: 'expense-detail-dialog', zIndex: 1100, showClose: false }, {
          header: ({ titleId }) => h('div', { class: 'expense-dialog-heading' }, [h('h2', { id: titleId }, '报销单详情'), h('button', { type: 'button', onClick: () => { selectedExpense.value = null } }, '关闭详情')]),
          default: () => [
            ...expenseDetails(detail),
            reviewing && detail.status === 'pending' ? detail.can_review ? form([
              h('label', ['审核结果', h('select', { name: 'status' }, [h('option', { value: 'approved' }, '通过'), h('option', { value: 'rejected' }, '驳回')])]),
              h('label', ['审核说明（驳回必填）', h('textarea', { name: 'reason', maxlength: 2000 })]),
            ], '提交审核结果', async values => {
              if (values.get('status') === 'rejected' && !String(values.get('reason') || '').trim()) throw new Error('驳回必须填写审核说明')
              await api('/reimbursements/' + detail.id + '/status', 'PUT', Object.fromEntries(values)); selectedExpense.value = null; notice.value = '审核结果已保存'
            }) : h('p', { class: 'expense-page-hint' }, unavailableReason(detail)) : null,
          ],
        }) : null,
      ]
    }
    function permissionsView() {
      return [h('p', '筛选并勾选审核人后批量授予或撤销权限；审核仍仅限本部门且不能自审。'),
        reviewerControls.controls('搜索姓名或部门'), reviewerSelection.toolbar(reviewerControls.rows.value),
        memberCards(reviewerControls.rows.value, reviewerSelection), reviewerControls.pagination(),
        h('div', { class: 'bulk-actions' }, [true,false].map(enabled => h('button', {
          disabled: busy.value || !reviewerSelection.ids.value.length || reviewerSelection.ids.value.length > 100,
          onClick: () => {
            if (!window.confirm('确认' + (enabled ? '授予' : '撤销') + '所选 ' + reviewerSelection.ids.value.length + ' 位成员的本部门报销审核权限？')) return
            run(async () => {
              const result = await api('/reimbursement-reviewer-batches', 'POST', { memberIds: reviewerSelection.ids.value, enabled })
              reviewerSelection.clear(); await refresh(); notice.value = '已更新 ' + result.count + ' 位成员的审核权限'
            })
          },
        }, enabled ? '批量授予审核权限' : '批量撤销审核权限'))),
      ]
    }
    return () => h('section', { class: { 'compact-dashboard': ['reimbursement-review','reimbursement-payment','reimbursement-history','reimbursement-request'].includes(props.mode), 'expense-request-page': props.mode === 'reimbursement-request' } }, [
      error.value ? h('p', { role: 'alert' }, error.value) : null, notice.value ? h('p', { role: 'status' }, notice.value) : null,

      ...(props.mode === 'reimbursement-request' ? requestView() : props.mode === 'reimbursement-permissions' ? permissionsView() : historyView()),
    ])
  },
}
