import {clubApiUrl} from '../club-scope.js'
import ReviewerSelect from '../components/reviewer-select.js'
import { previewButton } from '../components/file-preview.js'
import {hasFeature} from '../components/feature-access.js'
import { computed, h, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api, request } from '../api/index.js'
import { encodeAttachment } from '../attachment.js'
import { textAnchor } from '../components/plan-annotations.js'
import { useListControls } from '../components/list-controls.js'
import { onPageRefresh } from '../components/page-refresh.js'
import ChatMarkdown from '../components/chat-markdown.js'
import {submissionFeedback}from'../components/submission-feedback.js'

const approvalLabels = { pending: '文档待审', approved: '已入文档库', rejected: '文档已驳回' }

export default {
  props: { account: Object, mode: String },
  setup(props) {
    const reviewing = props.mode === 'activity-plan-review'
    const uploading=props.mode==='activity-plan-upload'
    const currentPage=props.mode||'activity-plan-review'
    const route = useRoute(), router = useRouter()
    const activities = ref([]), activityId = ref(Number(route.query.activityId) || null)
    const versions = ref([]), version = ref(null), selected = ref(null), focusedComment = ref(null)
    const busy = ref(false), error = ref(''), notice = ref(''), commentContent = ref(''), quoteInput = ref('')
    const reviewDetail = computed(() => reviewing && Boolean(route.query.versionId))
    const currentActivity = computed(() => activities.value.find(item => item.id === activityId.value))
    const latestId = computed(() => versions.value[0]?.id ?? null)
    const historical = computed(() => version.value && latestId.value !== version.value.id)
    const versionControls = useListControls(() => versions.value, item => ['V' + item.version_number, item.name, item.author_name, item.revision_note].join(' '))
    const aiPrompt=ref('')
    const reviewTab = ref('ai')
    let loadedVersionId = null
    async function run(action) {
      if (busy.value) return
      busy.value = true; error.value = ''; notice.value = ''
      try { await action() } catch (failure) { error.value = failure.message }
      finally { busy.value = false }
    }
    async function openVersion(id) {
      selected.value = null; focusedComment.value = null
      if (id !== loadedVersionId) { quoteInput.value = ''; aiPrompt.value = ''; commentContent.value = ''; reviewTab.value = 'ai' }
      loadedVersionId = id || null
      version.value = null
      if (id) version.value = await api('/plan-versions/' + id)
    }
    async function loadVersions(preferredId) {
      version.value = null; selected.value = null
      versions.value = activityId.value ? await api('/activities/' + activityId.value + '/plan-versions') : []
      const requested = preferredId || Number(route.query.versionId)
      const target = versions.value.find(item => item.id === requested && !item.deleted_at)
      await openVersion(reviewDetail.value ? target?.id : null)
    }
    async function load() {
      activities.value = await api('/activity-plans')
      if (!activityId.value && activities.value.length) activityId.value = activities.value[0].id
      await loadVersions(version.value?.id)
    }
    onPageRefresh(() => run(load))
    watch(() => [route.query.activityId, route.query.versionId], ([id, versionId]) => {
      const next = Number(id) || null
      if (next !== activityId.value || (Number(versionId) || null) !== (version.value?.id || null)) run(async () => {
        activityId.value = next; await loadVersions()
      })
    })
    async function chooseVersion(id) {
      await openVersion(id)
      await router.push({ name: currentPage, query: { activityId: activityId.value, versionId: id } })
    }
    function button(label, action, options = {}) {
      return h('button', { type: 'button', disabled: busy.value, onClick: () => run(action), ...options }, label)
    }
    function anchorQuote(quote) {
      if (!version.value?.can_review) return
      const text = version.value.text_content, start = text.indexOf(quote)
      if (!quote.trim() || quote.length > 5000 || start < 0 || text.indexOf(quote, start + 1) >= 0) {
        error.value = '请引用原文中唯一的一段文字（最多5000字），或直接添加整体修改意见'; return
      }
      const anchor = textAnchor(text, text.slice(0, start), quote)
      selected.value = { ...anchor, versionId: version.value.id }
      reviewTab.value = 'comments'
      quoteInput.value = quote; error.value = ''; focusedComment.value = null
    }
    function bindPreview(event) {
      try {
        const doc = event.target.contentDocument
        const capture = () => { const quote = doc?.getSelection()?.toString(); if (quote?.trim()) anchorQuote(quote) }
        doc?.addEventListener('mouseup', capture); doc?.addEventListener('keyup', capture)
      } catch { /* 原生PDF预览不开放文字选择时，可在意见区粘贴原文定位。 */ }
    }
    async function saveComment(event, parentId = null) {
      event.preventDefault()
      const element = event.currentTarget, data = new FormData(element), id = version.value.id
      await run(async () => {
        const anchor = !parentId && selected.value?.versionId === id ? selected.value : null
        const content = parentId ? data.get('content') : commentContent.value
        await api('/plan-versions/' + id + '/comments', 'POST', {
          content, parentId, ...(anchor ? { startOffset: anchor.startOffset, endOffset: anchor.endOffset, quote: anchor.quote } : {}),
          attachment: await encodeAttachment(data.get('attachment')),
        })
        element.reset(); commentContent.value = ''; selected.value = null
        await loadVersions(id)
        notice.value = parentId ? '回复已保存到此版本' : '修改意见已保存到此版本'
      })
    }
    function commentCard(comment) {
      const detail = version.value
      return h('article', { key: comment.id, id: 'plan-comment-' + comment.id, class: ['plan-comment', comment.status, { focused: focusedComment.value === comment.id }] }, [
        h('div', { class: 'plan-comment-header' }, [h('strong', comment.author_name), h('span', comment.status === 'resolved' ? '已解决' : '待处理')]),
        h('small', comment.create_time + ' UTC'),
        comment.quote ? h('blockquote', comment.quote) : h('small', '整体修改意见'),
        h('p', comment.content),
        comment.file_name ? previewButton(comment.file_name, clubApiUrl('/api/plan-comments/') + comment.id + '/content?preview=true') : null,
        comment.resolved_name ? h('small', '由 ' + comment.resolved_name + ' 标记解决') : null,
        reviewing && detail.can_review ? button(comment.status === 'resolved' ? '重新打开意见' : '标记已解决', async () => {
          await api('/plan-comments/' + comment.id + '/status', 'PUT', { status: comment.status === 'resolved' ? 'open' : 'resolved' })
          await loadVersions(detail.id)
        }) : null,
        ...detail.comments.filter(reply => reply.parent_id === comment.id).map(reply => h('div', { class: 'plan-reply', key: reply.id }, [
          h('strong', reply.author_name), h('small', reply.create_time + ' UTC'), h('p', reply.content),
          reply.file_name ? previewButton(reply.file_name, clubApiUrl('/api/plan-comments/') + reply.id + '/content?preview=true') : null,
        ])),
        hasFeature(props.account,'plans.upload',true)||hasFeature(props.account,'plans.review',true)?h('form', { onSubmit: event => saveComment(event, comment.id) }, [
          h('label', ['回复修改意见', h('textarea', { name: 'content', required: true, maxlength: 5000, disabled: busy.value })]),
          h('button', { disabled: busy.value }, '回复'),
        ]):null,
      ])
    }
    function deleteForm(item) {
      return item.can_delete ? h('details', { class: 'version-delete' }, [h('summary', '删除策划案 · V' + item.version_number),
        h('p', '此操作将隐藏原件和批注、撤出文档库及 AI 检索。保留版本号、文件和审计记录；删除已发布版后，文档库可能回退到上一已批准版。'),
        h('form', { onSubmit: event => {
          event.preventDefault()
          const data = new FormData(event.currentTarget)
          run(async () => {
            if (!window.confirm('最终确认删除 V' + item.version_number + '「' + item.name + '」？')) return
            await api('/plan-versions/' + item.id + '/deletion', 'POST', { confirmation: data.get('confirmation'), reason: data.get('reason'), expectedStatus: item.approval_status, confirmed: true })
            await router.replace({ name: currentPage, query: { activityId: activityId.value } })
            await loadVersions(); notice.value = '版本已删除，审计与历史引用保留'
          })
        } }, [h('label', ['删除原因', h('input', { name: 'reason', required: true, maxlength: 1000 })]),
          h('label', ['输入 V' + item.version_number + ' 确认', h('input', { name: 'confirmation', required: true, pattern: 'V' + item.version_number, autocomplete: 'off' })]),
          h('button', { disabled: busy.value }, '核对并删除')])]) : null
    }
    function approvalForm() {
      const detail = version.value
      return reviewing && detail.can_review && detail.approval_status === 'pending' ? h('form', { class: 'plan-decision-form', onSubmit: event => {
        event.preventDefault()
        const data = new FormData(event.currentTarget), approved = event.submitter?.value === 'approved'
        run(async () => {
          if (!window.confirm('确认' + (approved ? '批准' : '驳回') + ' V' + detail.version_number + '？')) return
          await api('/plan-versions/' + detail.id + '/decision', 'PUT', { approved, reason: data.get('reason') })
          await loadVersions(detail.id); notice.value = approved ? '此版已审核通过' : '此版已驳回'
        })
      } }, [h('h3', '负责人审核决定'), h('p', '核对原件与修改意见后再提交，AI建议不会自动改变审批结果。'), h('label', ['审核意见（驳回必填）', h('textarea', { name: 'reason', maxlength: 2000 })]),
        h('button', { value: 'approved', disabled: busy.value }, '审核通过'), h('button', { value: 'rejected', disabled: busy.value }, '驳回策划案')]) : null
    }
    function uploadForm() {
      return h('section', { class: 'plan-upload' }, [
        h('h2', latestId.value ? '上传修改后的新版本' : '上传首版策划案'),
        h('p', latestId.value ? '将追加在 V' + versions.value[0].version_number + ' 后，历史文件和批注继续保留。旧版意见不会自动标记解决，请在对应版本中确认。' : '策划案与该活动关联，每次上传自动生成版本号。'),
        h('form', { onSubmit: event => {
          event.preventDefault()
          const element = event.currentTarget, data = new FormData(element), baseId = latestId.value
          run(async () => {
            const file = data.get('file')
            if (!file?.size || file.size > 8 * 1024 * 1024) throw new Error('请选择不超过 8 MB 的策划案')
            const params = new URLSearchParams({ name: file.name, revisionNote: data.get('revisionNote') })
            if (baseId != null) params.set('baseVersionId', baseId)
            if (data.get('reviewerId')) params.set('reviewerId', data.get('reviewerId'))
            const result = await request('/activities/' + activityId.value + '/plan-versions?' + params, { method: 'POST', body: file })
            element.reset(); await loadVersions(result.id)
            notice.value = '新版本已保存，已归档为待审文档；本部门可在此协作，批准后进入文档库和 AI 检索'
          })
        } }, [
          h('label', ['策划案文件（最多 8 MB）', h('input', { name: 'file', type: 'file', required: true, accept: '.docx,.pdf,.txt,.md', disabled: busy.value })]),
          h('label', ['本次版本说明', h('textarea', { name: 'revisionNote', required: true, maxlength: 2000, placeholder: '例如：根据部长意见补充预算明细和人员安排', disabled: busy.value })]),
          h(ReviewerSelect, { kind: 'plans', activityId: activityId.value }), h('button', { disabled: busy.value }, latestId.value ? '上传为新版本' : '上传 V1'),
          submissionFeedback(notice.value,error.value,busy.value),
        ]),
        h('p', '支持 DOCX、文字 PDF、TXT / Markdown，文字不超过 20 万字；上传后可在策划案批注中选择版本审阅。'),
      ])
    }
    function aiPanel() {
      const detail = version.value, report = detail.ai_review
      return h('section', { class: 'plan-ai-review', 'aria-label': 'AI审阅建议' }, [
        h('header', { class: 'plan-panel-heading' }, [h('div', [h('h3', 'AI 辅助审阅'), h('small', '建议仅对应 V' + detail.version_number + '，最终以负责人审核为准')]),
          report ? h('span', { class: 'plan-report-badge' }, '已生成建议') : null]),
        reviewing && detail.can_review ? h('details', { class: 'plan-ai-controls', open: !report }, [h('summary', report ? '调整审阅重点 / 重新生成' : '设置审阅重点'),
          h('label', ['本次审阅要求（选填）', h('textarea', { value: aiPrompt.value, maxlength: 2000, disabled: busy.value,
            placeholder: '例如：重点核对预算明细、分工与应急安排', onInput: event => { aiPrompt.value = event.target.value } })]),
          button(report ? '重新 AI 审阅此版本' : 'AI 审阅此版本', async () => {
            if (!window.confirm('将 V' + detail.version_number + ' 策划案正文及关联活动信息发送到已配置的聊天模型进行审阅，是否继续？')) return
            await api('/plan-versions/' + detail.id + '/ai-reviews', 'POST', { prompt: aiPrompt.value })
            await loadVersions(detail.id); notice.value = 'AI 审阅已完成，请负责人核对建议'
          }, { class: 'primary' }),
        ]) : null,
        report ? [
          h('div', { class: 'plan-report-meta' }, [h('span', '模型：' + report.model_name), h('span', report.create_time + ' UTC')]),
          report.prompt ? h('details', { class: 'plan-report-requirements' }, [h('summary', '本次审阅要求'), h('p', report.prompt)]) : null,
          h('article', { class: 'plan-ai-report' }, h(ChatMarkdown, { text: report.report })),
          reviewing && detail.can_review ? h('div', { class: 'plan-report-actions' }, button('将建议填入意见草稿', async () => {
            if (commentContent.value && !window.confirm('替换当前未保存的意见草稿？')) return
            commentContent.value = ('AI审阅建议（待负责人核对）：\n' + report.report).slice(0, 5000)
            selected.value = null; reviewTab.value = 'comments'
          })) : null,
        ] : h('div', { class: 'plan-report-empty' }, [h('strong', '尚未生成审阅建议'), h('p', detail.can_review ? '填写审阅重点后点击上方按钮，AI会给出总体判断、原文依据和修改建议。' : '负责人生成后，可在这里查看此版本的审阅建议。')]),
      ])
    }
    return () => h('section', { class: ['planning-page', { 'plan-detail-page': reviewDetail.value && version.value }] }, [
      error.value ? h('p', { role: 'alert' }, error.value) : null,
      notice.value ? h('p', { role: 'status' }, notice.value) : null,
      busy.value ? h('p', { role: 'status' }, '正在处理，请稍候…') : null,
      !reviewDetail.value ? h('div', { class: 'document-actions' }, [h('label', ['选择活动', h('select', { value: activityId.value ?? '', disabled: busy.value, onChange: event => run(async () => {
        activityId.value = Number(event.target.value) || null; commentContent.value = ''
        await router.replace({ name:currentPage, query: activityId.value ? { activityId: activityId.value } : {} })
        await loadVersions()
      }) }, [h('option', { value: '' }, '请选择活动'), ...activities.value.map(item => h('option', { value: item.id }, item.title + ' · ' + (item.department_name || '全社团')))])]),
      ]) : null,
      !activities.value.length && !busy.value ? h('p', '当前没有可协作的活动，请先由管理员创建本部门活动。') : null,
      activityId.value && !currentActivity.value && !busy.value ? h('p', '该活动不存在或当前账号无权访问') : null,
      currentActivity.value ? [
        uploading&&hasFeature(props.account,'plans.upload',true)?uploadForm():null,
        reviewing && !reviewDetail.value ? h('div', { class: 'plan-versions' }, [h('h2','选择审阅版本'),
          versionControls.controls('搜索版本号、文件名、上传人或说明'),
          !versions.value.length ? h('p', '尚未上传策划案') : null,
          ...versionControls.rows.value.map(item => h('div', { class: ['plan-version-row', { active: version.value?.id === item.id }], key: item.id }, [
            button('V' + item.version_number + (item.id === latestId.value ? ' · 最新' : '') + (item.deleted_at ? ' · 文件已删除' : ''), () => chooseVersion(item.id), { disabled: busy.value || Boolean(item.deleted_at) }),
            h('span', item.author_name + ' · ' + item.create_time + ' UTC · ' + approvalLabels[item.approval_status]),
            h('p', item.revision_note), h('small', item.open_comments + ' 条未解决意见'),

          ])),
          versionControls.pagination(),
        ]):null,
        reviewDetail.value && !version.value && !busy.value ? h('p', '该版本不存在、已删除或当前账号无权访问，请返回版本选择。') : null,
        reviewDetail.value ? button('返回版本选择', async () => { await router.push({ name: currentPage, query: { activityId: activityId.value } }); version.value = null }) : null,
        reviewDetail.value && version.value ? [
          h('div', { class: 'document-actions' }, [h('h2', 'V' + version.value.version_number + ' · ' + version.value.name),
            h('a', { href: clubApiUrl('/api/plan-versions/') + version.value.id + '/content', download: '' }, '下载原文件')]),
          h('p', { class: 'plan-review-status' }, '负责人审核：' + approvalLabels[version.value.approval_status] + ' · ' + (version.value.reviewer_name || '待部长 / 社长审核') + (version.value.review_note ? ' · ' + version.value.review_note : '')),
          historical.value ? h('p', { class: 'plan-history-notice' }, '正在查看历史版本，批注和回复只保存在此版本，不会定位到新稿。') : null,
          h('div', { class: 'plan-review-workspace' }, [
            h('section', { class: 'plan-original-preview', 'aria-label': '策划案原格式预览' }, [
              h('header', { class: 'plan-original-heading' }, [h('strong', '策划案原件'), h('small', 'V' + version.value.version_number + ' · ' + (historical.value ? '历史版本' : '当前版本'))]),
              h('iframe', { key: version.value.id, src: clubApiUrl('/api/plan-versions/') + version.value.id + '/content?preview=true', title: '策划案原格式预览', class: 'document-preview-frame', onLoad: bindPreview }),
            ]),
            h('aside', { class: 'plan-review-sidebar', 'aria-label': '策划案审阅与修改意见' }, [
              h('nav', { class: 'plan-review-tabs', 'aria-label': '审阅内容' }, [
                ['ai', 'AI建议'], ['comments', '批注（' + version.value.comments.filter(item => item.parent_id == null).length + '）'], ['decision', '人工审核'],
              ].map(([key, label]) => h('button', { type: 'button', 'aria-pressed': reviewTab.value === key,
                onClick: () => { reviewTab.value = key } }, label))),
              h('div', { class: 'plan-review-tab-body', hidden: reviewTab.value !== 'ai' }, aiPanel()),
              h('div', { class: 'plan-review-tab-body', hidden: reviewTab.value !== 'decision' }, [
                h('div', { class: 'plan-decision-status' }, [h('strong', '当前状态：' + approvalLabels[version.value.approval_status]),
                  h('p', version.value.reviewer_name || '由有权限的负责人审核'),
                  version.value.review_note ? h('p', '审核意见：' + version.value.review_note) : null]),
                approvalForm(), deleteForm(versions.value.find(item => item.id === version.value.id) || {}),
              ]),
              h('div', { class: 'plan-review-tab-body', hidden: reviewTab.value !== 'comments' }, [
              h('h3', '评论与批注 · V' + version.value.version_number),
              ...version.value.comments.filter(item => item.parent_id == null).map(commentCard),
              !version.value.comments.length ? h('p', '此版本暂无修改意见') : null,
              reviewing && version.value.can_review ? h('form', { class: 'plan-new-comment', onSubmit: saveComment }, [
                h('h3', selected.value ? '为引用原文添加批注' : '添加整体修改意见'),
                h('details', [h('summary', '引用原文定位（选填）'), h('p', '可直接在原格式预览中选中文字；PDF等无法选中时，在此粘贴唯一原文。'), h('label', ['原文片段', h('textarea', { value: quoteInput.value, maxlength: 5000, onInput: event => { quoteInput.value = event.target.value } })]), button('定位这段原文', () => anchorQuote(quoteInput.value))]),
                selected.value ? [h('blockquote', selected.value.quote), button('取消文字定位', () => { selected.value = null; quoteInput.value = '' })] : null,
                h('label', ['修改意见', h('textarea', { name: 'content', required: true, maxlength: 5000, value: commentContent.value, onInput: event => { commentContent.value = event.target.value }, disabled: busy.value })]),
                h('label', ['修改意见附件（可选，最多 3 MB）', h('input', { name: 'attachment', type: 'file', accept: '.pdf,.docx,.txt,.png,.jpg,.jpeg,.xlsx', disabled: busy.value })]),
                h('button', { disabled: busy.value }, '保存修改意见'),
              ]) : null,
              ]),
            ]),
          ]),
        ] : null,

      ] : null,
    ])
  },
}
