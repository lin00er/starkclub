import {clubApiUrl} from '../club-scope.js'
import ReviewerSelect from '../components/reviewer-select.js'
import { submissionFeedback } from '../components/submission-feedback.js'
import {hasFeature} from '../components/feature-access.js'
import { previewButton,openFilePreview } from '../components/file-preview.js'
import {standaloneDocument} from '../router/file-previews.js'
import { computed, h, nextTick, onMounted, ref, watch } from 'vue'
import { api, request } from '../api/index.js'
import { categoryName, folderTrail, presetCategories, templateCategories } from '../components/document-library.js'
import { onPageRefresh } from '../components/page-refresh.js'
import { useListControls } from '../components/list-controls.js'
import { useBulkSelection } from '../components/bulk-selection.js'
import {ElDialog} from 'element-plus'
import {filePicker} from '../components/upload-file.js'

export default {
  props: { account: { type: Object, required: true }, mode: String },
  setup(props) {
    const documents = ref([]), folders = ref([]), categories = ref([]), activities = ref([])
    const category = ref(''), folderId = ref(null), selectedId = ref(null), templates = ref(false), search = ref('')
    const uploadChoice = ref('会议记录'), customCategory = ref(''), uploadTemplate = ref(false), destination = ref('')
    const error = ref(''), notice = ref(''), busy = ref(false)
    const submissions = ref([]), departments = ref([])
    const deletion = useBulkSelection(), submissionCategory = ref(''), submissionFolder = ref('all'), includeChildren = ref(true)
    const previewElement = ref(null), folderEditorOpen = ref(false)
    const folderNameInput = ref(null)
    const folderDraft = ref({ name: '', category: '会议记录', parentId: '' }), folderSource = ref('library')
    const canCreateFolder = computed(() => hasFeature(props.account, 'documents.upload', ['president', 'department_admin'].includes(props.account.role)))
    const uploadName=ref(''),approvalId=ref(null),approvalDecision=ref('approved'),approvalReason=ref('')
    const approval=computed(()=>submissions.value.find(item=>item.id===approvalId.value&&item.can_review&&item.approval_status==='pending'))
    const selected = computed(() => documents.value.find(item => item.id === selectedId.value))
    const trail = computed(() => folderTrail(folders.value, folderId.value))
    const childFolders = computed(() => folders.value.filter(item => item.category === category.value && item.parent_id === folderId.value
      && (!search.value.trim() || item.name.toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase()))))
    const rows = computed(() => documents.value.filter(item => item.category === category.value
      && item.folder_id === folderId.value && Boolean(item.is_template) === templates.value
      && (!search.value.trim() || item.name.toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase()))))
    const fileControls = useListControls(() => rows.value, item => item.name)
    const submissionControls = useListControls(() => submissions.value.filter(item => folderMatches(item) && (props.mode === 'document-delete' ? item.can_delete
      : props.mode === 'document-approvals' ? item.can_review && !item.is_plan_version && item.approval_status === 'pending' : item.owner_id === props.account.id)),
    item => item.name + ' ' + item.category)
    function folderMatches(item) {
      if (submissionCategory.value && item.category !== submissionCategory.value) return false
      if (submissionFolder.value === 'all') return true
      if (submissionFolder.value === 'root') return item.folder_id == null
      return item.folder_id === Number(submissionFolder.value) || (includeChildren.value && folderTrail(folders.value, item.folder_id).some(folder => folder.id === Number(submissionFolder.value)))
    }
    watch(() => submissionControls.filtered.value, rows => deletion.prune(rows.filter(item => !item.is_plan_version)), { flush: 'sync' })
    const uploadCategory = computed(() => uploadChoice.value === '其他' ? customCategory.value.trim() : uploadChoice.value)

    async function refresh() {
      const values = await Promise.all([api('/documents'), api('/document-folders'), api('/document-categories'), api('/activities'),
        ['document-uploads','document-approvals','document-delete'].includes(props.mode) ? api('/document-submissions') : [], api('/departments')])
      ;[documents.value, folders.value, categories.value] = values
      submissions.value = values[4]; departments.value = values[5]
      activities.value = values[3].filter(item => props.account.role === 'president' || item.organizer_id === props.account.id)
      if (selectedId.value && !selected.value) selectedId.value = null
    }
    async function run(action) {
      if (busy.value) return
      busy.value = true
      error.value = notice.value = ''
      try { await action() } catch (failure) { error.value = failure.message }
      finally { busy.value = false }
    }
    onPageRefresh(() => run(refresh))
    function button(label, action, props = {}) {
      return h('button', { type: 'button', disabled: busy.value, onClick: action, ...props }, label)
    }
    function openDocument(id) {
      selectedId.value = id
      const item=selected.value
      if(item&&standaloneDocument(item.name,item.content_type))return openFilePreview(clubApiUrl('/api/documents/')+item.id+'/preview',item.name,clubApiUrl('/api/documents/')+item.id+'/content')
      nextTick(() => previewElement.value?.focus?.({ preventScroll: true }))
    }
    function openFolder(nextCategory, id = null) {
      fileControls.reset()
      category.value = nextCategory
      folderId.value = id
      selectedId.value = null
      search.value = ''
      if (!templateCategories.includes(nextCategory)) templates.value = false
      uploadChoice.value = presetCategories.includes(nextCategory) ? nextCategory : '其他'
      customCategory.value = uploadChoice.value === '其他' ? nextCategory : ''
      destination.value = id == null ? '' : String(id)
      uploadTemplate.value = templates.value
    }
    function folderOptions(nextCategory) {
      return folders.value.filter(item => item.category === nextCategory && item.can_write).map(item =>
        h('option', { key: item.id, value: String(item.id) }, folderTrail(folders.value, item.id).map(item => item.name).join(' / ')))
    }
    function categoryField() {
      return h('div', [
        h('label', ['文件类别', h('select', { value: uploadChoice.value, required: true, onChange: event => {
          uploadChoice.value = event.target.value
          destination.value = ''; uploadTemplate.value = false
        } }, [...presetCategories, '其他'].map(name => h('option', { value: name }, name)))]),
        uploadChoice.value === '其他' ? h('label', ['自定义类别', h('input', { required: true, maxlength: 80,
          value: customCategory.value, placeholder: '例如：培训资料、活动应急方案', onInput: event => {
            customCategory.value = event.target.value; destination.value = ''; uploadTemplate.value = false
          } })]) : null,
      ])
    }
    function folderTree(parentId, nextCategory, depth = 0) {
      if (depth >= 10) return null
      const children = folders.value.filter(item => item.parent_id === parentId && item.category === nextCategory)
      return children.length ? h('ul', children.map(item => h('li', { key: item.id }, [
        button('▱ ' + item.name, () => openFolder(nextCategory, item.id), {
          class: folderId.value === item.id ? 'active' : '', title: item.name,
        }), folderTree(item.id, nextCategory, depth + 1),
      ]))) : null
    }
    function directory() {
      return h('aside', { class: 'document-directory', 'aria-label': '文档文件夹' }, [
        button('▦ 全部文档库', () => { category.value = ''; folderId.value = selectedId.value = null }),
        h('ul', categories.value.map(item => h('li', { key: item.name }, [
          button('▱ ' + item.name + '（' + item.files + '）', () => openFolder(item.name), {
            class: category.value === item.name && folderId.value == null ? 'active' : '',
          }), folderTree(null, item.name),
        ]))),
      ])
    }
    function metadataEditor(item) {
      if (!hasFeature(props.account,'documents.upload',true) || props.account.role !== 'president' && item.owner_id !== props.account.id) return null
      return h('details', [h('summary', '调整位置与可见范围'), h('form', { onSubmit: event => {
        event.preventDefault()
        const values = new FormData(event.currentTarget)
        run(async () => {
          const nextCategory = categoryName('其他', values.get('category'))
          const nextFolder = nextCategory === item.category ? Number(values.get('folderId')) || null : null
          await api('/documents/' + item.id, 'PUT', { category: nextCategory, access: values.get('access'),
            folderId: nextFolder, isTemplate: values.has('isTemplate') })
          await refresh()
          notice.value = '文件设置已保存，重新进入待审批'
        })
      } }, [
        h('label', ['文件类别（修改后移入新类别根目录）', h('input', { name: 'category', required: true,
          maxlength: 80, value: item.category, list: 'document-category-options' })]),
        h('datalist', { id: 'document-category-options' }, categories.value.map(category => h('option', { value: category.name }))),
        h('label', ['所在文件夹', h('select', { name: 'folderId', value: item.folder_id ?? '' }, [
          h('option', { value: '' }, '类别根目录'), ...folderOptions(item.category),
        ])]),
        h('label', ['可见范围', h('select', { name: 'access', value: item.access }, [
          h('option', { value: 'members' }, '范围内成员'), h('option', { value: 'admins' }, '范围内管理员'),
        ])]),
        templateCategories.includes(item.category) ? h('label', [h('input', { type: 'checkbox', name: 'isTemplate', checked: Boolean(item.is_template) }), '作为模板']) : null,
        h('button', { disabled: busy.value }, '保存文件设置'),
      ])])
    }
    function preview() {
      const item = selected.value
      return h('section', { class: 'document-preview', ref: previewElement, tabindex: -1, 'aria-label': '文档预览框' }, [
        h('header', { class: 'document-preview-header' }, [h('h2', item ? item.name : '文档预览'),
          item ? button('关闭预览', () => { selectedId.value = null }) : null]),
        item ? [
          h('p', item.category + (item.is_template ? ' · 模板' : '') + ' · ' + Math.ceil(item.size / 1024) + ' KB'),
          standaloneDocument(item.name,item.content_type)?h('div',{class:'document-preview-empty'},[h('span',/\.pdf$/i.test(item.name)?'PDF':'Word'),h('p','在独立文件标签中查看原件')]):item.content_type.startsWith('image/')
            ? h('div', { class: 'document-image-stage' }, [h('img', { src: clubApiUrl('/api/documents/') + item.id + '/preview', alt: item.name })])
            : h('iframe', { key: item.id, class: 'document-preview-frame', src: clubApiUrl('/api/documents/') + item.id + '/preview', title: '预览 ' + item.name }),
          h('div', { class: 'document-actions' }, [
            previewButton(item.name, clubApiUrl('/api/documents/') + item.id + '/preview', clubApiUrl('/api/documents/') + item.id + '/content'),
            h('a', { href: clubApiUrl('/api/documents/') + item.id + '/content' }, item.is_template ? '下载模板' : '下载原文件'),
          ]), metadataEditor(item),
        ] : h('div', { class: 'document-preview-empty' }, [h('span', { 'aria-hidden': 'true' }, '▤'),
          h('p', '点击文件查看；PDF和Word在独立标签中预览')]),
      ])
    }
    function fileBrowser() {
      return h('section', { class: 'document-browser', 'aria-label': '文档库内容' }, [
        h('header', { class: 'document-browser-heading' }, [h('strong', folderId.value == null ? category.value || '全部文档库' : trail.value.at(-1)?.name),
          h('small', category.value ? childFolders.value.length + ' 个文件夹 · ' + rows.value.length + (templates.value ? ' 个模板' : ' 个文件') : categories.value.length + ' 个分类')]),
        h('nav', { class: 'document-breadcrumbs', 'aria-label': '文件夹路径' }, [
          button('全部文档库', () => { category.value = ''; folderId.value = selectedId.value = null }),
          category.value ? button(category.value, () => openFolder(category.value)) : null,
          ...trail.value.map(item => button(item.name, () => openFolder(item.category, item.id))),
        ]),
        h('div', { class: 'document-actions document-folder-toolbar' }, [
          button('↑ 上一级', () => trail.value.length ? openFolder(category.value, trail.value.at(-1).parent_id) : openFolder(''), { disabled: busy.value || !category.value }),
          canCreateFolder.value ? button('新建文件夹', () => openFolderEditor(category.value || '社团文档', folderId.value), {
            class: 'primary', disabled: busy.value || folderId.value != null && !folders.value.find(item => item.id === folderId.value)?.can_write,
          }) : null,
          props.account.role === 'president' && folderId.value != null ? button('删除当前空目录', deleteCurrentFolder) : null,
        ]),
        !category.value ? h('div', { class: 'document-explorer-list' }, h('table', { class: 'document-explorer-table' }, [
          h('thead', h('tr', [h('th', '名称'), h('th', '内容')])),
          h('tbody', categories.value.map(item => h('tr', { key: item.name }, [
            h('td', button([h('span', { class: 'explorer-icon folder', 'aria-hidden': true }, '▰'), h('span', item.name)], () => openFolder(item.name), { class: 'explorer-open', title: '打开 ' + item.name })),
            h('td', item.files + ' 个文件' + (item.templates ? ' · ' + item.templates + ' 个模板' : '')),
          ]))),
        ])) : [
          h('div', { class: 'document-browser-filters' }, [h('div', { class: 'document-view-tabs' }, [
            button('文件', () => { templates.value = uploadTemplate.value = false; selectedId.value = null }, { 'aria-pressed': !templates.value }),
            templateCategories.includes(category.value) ? button('模板', () => { templates.value = uploadTemplate.value = true; selectedId.value = null },
              { 'aria-pressed': templates.value }) : null,
          ]), h('input', { type: 'search', 'aria-label': '搜索当前文件夹', placeholder: '搜索名称', value: search.value, onInput: event => { search.value = event.target.value } })]),
          h('div', { class: 'document-explorer-list' }, h('table', { class: 'document-explorer-table' }, [
            h('thead', h('tr', ['名称', '类型', '大小'].map(name => h('th', name)))),
            h('tbody', [
              ...childFolders.value.map(item => h('tr', { key: 'folder-' + item.id }, [
                h('td', button([h('span', { class: 'explorer-icon folder', 'aria-hidden': true }, '▰'), h('span', item.name)], () => openFolder(item.category, item.id), { class: 'explorer-open', key: 'folder-' + item.id, title: '打开 ' + item.name })),
                h('td', '文件夹'), h('td', '—'),
              ])),
              ...fileControls.rows.value.map(item => h('tr', { key: item.id, class: selectedId.value === item.id ? 'selected' : '' }, [
                h('td', button([h('span', { class: 'explorer-icon', 'aria-hidden': true }, item.is_template ? '▧' : '▤'), h('span', item.name)], () => openDocument(item.id), { class: 'explorer-open', title: '预览 ' + item.name })),
                h('td', item.is_template ? '模板' : item.name.split('.').pop().toUpperCase()), h('td', Math.max(1, Math.ceil((item.size || 0) / 1024)) + ' KB'),
              ])),
            ]),
          ])),
          fileControls.pagination(),
          !rows.value.length && !childFolders.value.length ? h('p', { class: 'document-browser-empty' }, search.value ? '没有找到匹配的文件或文件夹' : templates.value ? '当前文件夹暂无模板' : '此文件夹为空') : null,
        ],
      ])
    }
    function uploadSection() {
      return h('section', { class: 'document-upload' }, [
        h('form', { class:'document-upload-form',onSubmit: event => {
          event.preventDefault()
          const element = event.currentTarget, data = new FormData(element), file = data.get('file')
          run(async () => {
            const nextCategory = categoryName(uploadChoice.value, customCategory.value)
            if (!file?.size || file.size > 8 * 1024 * 1024) throw new Error('请选择不超过 8 MB 的非空文件')
            const query = new URLSearchParams({ name: file.name, category: nextCategory, access: data.get('access'), isTemplate: String(uploadTemplate.value) })
            if (destination.value) query.set('folderId', destination.value)
            if (data.get('activityId')) query.set('activityId', data.get('activityId'))
            if (data.get('departmentId')) query.set('departmentId', data.get('departmentId'))
            if (data.get('reviewerId')) query.set('reviewerId', data.get('reviewerId'))
            const result = await request('/documents?' + query, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file })
            const nextFolder = Number(destination.value) || null, wasTemplate = uploadTemplate.value
            element.reset(); uploadName.value='';await refresh(); openFolder(nextCategory, nextFolder)
            templates.value = uploadTemplate.value = wasTemplate
            selectedId.value = null
            notice.value = '文件已提交审批，批准后进入文档库和 AI 检索'
          })
        } }, [
          h('section',{class:'document-upload-file'},[
            h('h3','选择上传文件'),
            filePicker({title:'选择文件',label:'文件（最多 8 MB）',accept:'.pdf,.txt,.md,.png,.jpg,.jpeg,.docx,.xlsx',limit:'PDF、Word、Excel、图片或文本 · 最多 8 MB',disabled:busy.value,onChange:event=>{uploadName.value=event.target.files?.[0]?.name||''}}),
            h('p',{class:'upload-file-name'},uploadName.value||'尚未选择文件'),
            templateCategories.includes(uploadCategory.value) ? h('label',{class:'document-template-choice'},[h('input', { type: 'checkbox', checked: uploadTemplate.value,
              onChange: event => { uploadTemplate.value = event.target.checked } }), '上传为模板（审核通过后支持 AI 检索）']) : null,
          ]),
          h('section',{class:'document-upload-properties'},[
          h('h3','文件属性与审批'),
          h('div',{class:'document-property-fields'},[
          categoryField(),
          h('label', ['存放文件夹', h('select', { value: destination.value, onChange: event => { destination.value = event.target.value } }, [
            h('option', { value: '' }, '类别根目录'), ...folderOptions(uploadCategory.value),
          ]), canCreateFolder.value ? button('新建文件夹', () => openFolderEditor(uploadCategory.value, Number(destination.value) || null, 'upload'), { class: 'document-folder-create' }) : null]),
          h('label', ['可见范围', h('select', { name: 'access' }, [h('option', { value: 'members' }, '范围内成员'), h('option', { value: 'admins' }, '范围内管理员')])]),
          props.account.role === 'president' ? h('label', ['归属部门（不关联活动时生效）', h('select', { name: 'departmentId' }, [
            h('option', { value: '' }, '全社团'), ...departments.value.map(item => h('option', { value: item.id }, item.name)),
          ])]) : null,
          h('label', ['归档活动（可选）', h('select', { name: 'activityId' }, [h('option', { value: '' }, '不关联活动'),
            ...activities.value.map(item => h('option', { value: item.id }, item.title))])]),
          ]),h(ReviewerSelect, { kind: 'documents' }),
          ]),
          h('footer',{class:'document-upload-submit'},[h('button', { disabled: busy.value }, uploadTemplate.value ? '上传模板' : '上传文件'), submissionFeedback(notice.value, error.value, busy.value)]),
        ]),
      ])
    }
    function approvalList(list){
      const current=approval.value
      return h('section',{class:'submission-panel document-approval-panel compact-dashboard'},[
        h('div',{class:'document-approval-toolbar'},[h('strong','待审批 '+submissionControls.filtered.value.length+' 份'),submissionControls.controls('搜索文件名或类别')]),
        h('details',{class:'document-approval-filters'},[h('summary','类别与目录筛选'),directoryFilters()]),
        h('div',{class:'table-scroll compact-details document-approval-table'},h('table',[
          h('thead',h('tr',['文件','提交人','归属范围','提交时间','操作'].map(label=>h('th',label)))),
          h('tbody',list.map(item=>h('tr',{key:item.id},[
            h('td',[h('strong',{title:item.name,class:'document-approval-name'},item.name),h('small',item.category+(item.is_template?' · 模板':''))]),
            h('td',item.owner_name||'成员 #'+item.owner_id),
            h('td',[item.department_name||(item.scope_department?'部门 #'+item.scope_department:'全社团'),h('small',item.access==='admins'?'范围内管理员':'范围内成员')]),
            h('td',item.create_time),
            h('td',[previewButton(item.name,clubApiUrl('/api/documents/')+item.id+'/preview',clubApiUrl('/api/documents/')+item.id+'/content'),
              h('button',{type:'button',class:'primary',disabled:busy.value,onClick:()=>{approvalId.value=item.id;approvalDecision.value='approved';approvalReason.value=''}},'审核'),
            ]),
          ]))),
        ])),
        !list.length?h('p',{class:'empty'},'暂无待审批文件'):null,submissionControls.pagination(),
        h(ElDialog,{modelValue:Boolean(current),'onUpdate:modelValue':value=>{if(!value&&!busy.value)approvalId.value=null},title:'文件审核',width:'min(640px,94vw)',class:'document-approval-dialog',closeOnClickModal:false},{default:()=>current?[
          h('div',{class:'document-approval-summary'},[h('h3',current.name),h('dl',[
            ['提交人',current.owner_name||'成员 #'+current.owner_id],['类别',current.category],['部门',current.department_name||(current.scope_department?'部门 #'+current.scope_department:'全社团')],['可见范围',current.access==='admins'?'范围内管理员':'范围内成员'],
          ].map(([label,value])=>h('div',[h('dt',label),h('dd',value)]))),
            previewButton(current.name,clubApiUrl('/api/documents/')+current.id+'/preview',clubApiUrl('/api/documents/')+current.id+'/content'),
          ]),
          h('form',{onSubmit:event=>{event.preventDefault();if(approvalDecision.value==='rejected'&&!approvalReason.value.trim()){error.value='请填写驳回理由';return}run(async()=>{
            await api('/documents/'+current.id+'/decision','PUT',{approved:approvalDecision.value==='approved',reason:approvalReason.value});approvalId.value=null;await refresh();notice.value='审批结果已保存'
          })}},[
            h('label',['审批结果',h('select',{value:approvalDecision.value,disabled:busy.value,onChange:event=>{approvalDecision.value=event.target.value}},[h('option',{value:'approved'},'批准'),h('option',{value:'rejected'},'驳回')])]),
            h('label',['审核说明（驳回必填）',h('textarea',{value:approvalReason.value,required:approvalDecision.value==='rejected',maxlength:2000,disabled:busy.value,onInput:event=>{approvalReason.value=event.target.value}})]),
            error.value?h('p',{role:'alert'},error.value):null,h('button',{class:'primary',disabled:busy.value},'提交文档审批'),
          ]),
        ]:[]}),
      ])
    }
    function directoryFilters(){
      return h('div', { class: 'directory-filter functional-panel' }, [
        h('label', ['类别', h('select', { value: submissionCategory.value, onChange: event => { submissionCategory.value = event.target.value; submissionFolder.value = 'all'; submissionControls.reset() } },
          [h('option', { value: '' }, '全部类别'), ...[...new Set([...categories.value.map(item => item.name), ...submissions.value.map(item => item.category)])].map(name => h('option', { value: name }, name))])]),
        h('label', ['目录', h('select', { value: submissionFolder.value, onChange: event => { submissionFolder.value = event.target.value; submissionControls.reset() } }, [
          h('option', { value: 'all' }, '全部目录'), h('option', { value: 'root' }, '类别根目录'),
          ...folders.value.filter(item => !submissionCategory.value || item.category === submissionCategory.value).map(item => h('option', { value: item.id }, item.category + ' / ' + folderTrail(folders.value, item.id).map(item => item.name).join(' / '))),
        ])]),
        h('label', [h('input', { type: 'checkbox', checked: includeChildren.value, onChange: event => { includeChildren.value = event.target.checked; submissionControls.reset() } }), '包含子目录文件']),
      ])
    }
    function submissionList() {
      const deleting = props.mode === 'document-delete'
      const reviewing = props.mode === 'document-approvals'
      const list = submissionControls.rows.value
      const labels = { pending: '待审批', approved: '已批准', rejected: '已驳回' }
      if(reviewing)return approvalList(list)
      return h('section', { class: 'submission-panel compact-dashboard' }, [
        h('h2', deleting ? '文件删除' : reviewing ? '待审批文件' : '我的上传记录'),
        directoryFilters(),
        submissionControls.controls('搜索文件名或类别'),
        deleting ? h('div', { class: 'document-delete-actions' }, [deletion.toolbar(list.filter(item => !item.is_plan_version)),
          button('勾选当前目录筛选结果', () => {
            submissionControls.filtered.value.filter(item => !item.is_plan_version).forEach(item => deletion.toggle(item.id, true))
          }, { disabled: busy.value || !submissionControls.filtered.value.some(item => !item.is_plan_version) || submissionControls.filtered.value.filter(item => !item.is_plan_version).length > 100 }),
          button('批量删除所选文件（' + deletion.ids.value.length + '）', () => {
            const ids = [...deletion.ids.value]
            const names = submissions.value.filter(item => ids.includes(item.id)).map(item => item.name).join('、')
            if (!window.confirm('确认删除所选 ' + ids.length + ' 个文件：' + names + '？文件将退出文档库和 AI 检索。')) return
            run(async () => { const result = await api('/document-deletion-batches', 'POST', { documentIds: ids, confirmed: true }); deletion.clear(); await refresh(); notice.value = '已删除 ' + result.count + ' 个文件' })
          }, { disabled: busy.value || !deletion.ids.value.length || deletion.ids.value.length > 100 })]) : null,
        deleting ? h('p', '删除后停止预览、下载与AI检索，保留记录。') : null,
        !list.length ? h('p', { class: 'empty' }, '暂无符合条件的文件') : null,
        h('div', { class: 'table-scroll compact-details document-record-table' }, h('table', [
          h('thead', h('tr', [...(deleting ? ['选择'] : []),'文件','类别 / 目录','状态','时间','操作'].map(label => h('th', label)))),
          h('tbody', list.map(item => h('tr', { key: item.id }, [
            deleting ? h('td', h('input', { type: 'checkbox', 'aria-label': '选择文件：' + item.name, disabled: busy.value || item.is_plan_version, checked: deletion.ids.value.includes(item.id), onChange: event => deletion.toggle(item.id, event.target.checked) })) : null,
            h('td', { title: item.name }, [h('strong',item.name), item.review_note ? h('small',item.review_note) : null]),
            h('td', [item.category, h('small', folderTrail(folders.value,item.folder_id).map(folder=>folder.name).join(' / ') || '根目录')]),
            h('td', labels[item.approval_status]), h('td', item.create_time),
            h('td', [previewButton(item.name, clubApiUrl('/api/documents/') + item.id + '/preview', clubApiUrl('/api/documents/') + item.id + '/content'), h('a', { href:clubApiUrl('/api/documents/') + item.id + '/content' }, '下载'),
              deleting && !item.is_plan_version ? button('删除文件', () => {
                if (!window.confirm('确认删除「' + item.name + '」？文件将退出文档库和 AI 检索。')) return
                run(async () => { await api('/documents/' + item.id, 'DELETE'); await refresh(); notice.value='文件已删除并撤出知识库' })
              }) : item.is_plan_version ? h('small','策划案版本需单独删除') : null]),
          ]))),
        ])),
        submissionControls.pagination(),
      ])
    }
    function openFolderEditor(currentCategory, currentFolder = null, source = 'library') {
      if (!canCreateFolder.value) return
      folderDraft.value = { name: '', category: currentCategory || '社团文档', parentId: currentFolder == null ? '' : String(currentFolder) }
      folderSource.value = source
      error.value = notice.value = ''
      folderEditorOpen.value = true
    }
    function deleteCurrentFolder() {
      const folder = folders.value.find(item => item.id === folderId.value)
      if (!folder || props.account.role !== 'president') return
      const name = window.prompt('请输入目录名称「' + folder.name + '」确认删除。仅可删除空目录。')
      if (name === null) return
      if (name !== folder.name) { error.value = '目录名称不一致，未执行删除'; return }
      if (!window.confirm('再次确认删除空目录「' + folder.name + '」？此操作不会删除任何文件。')) return
      run(async () => {
        await api('/document-folders/' + folder.id + '/deletion', 'POST', { name, confirmed: true })
        openFolder(folder.category, folder.parent_id)
        await refresh(); notice.value = '空目录已删除'
      })
    }
    function folderDialog() {
      return h(ElDialog, { modelValue: folderEditorOpen.value, title: '新建文件夹', width: '480px',
        onOpened: () => folderNameInput.value?.focus(),
        closeOnClickModal: false, closeOnPressEscape: !busy.value, showClose: !busy.value,
        'onUpdate:modelValue': value => { if (!busy.value) folderEditorOpen.value = value },
      }, { default: () => h('form', { class: 'document-folder-form', onSubmit: event => {
        event.preventDefault()
        return run(async () => {
          const nextCategory = categoryName('其他', folderDraft.value.category), name = folderDraft.value.name.trim()
          if (!name || /[/\\\x00-\x1f]/.test(name)) throw new Error('请填写有效的文件夹名称，不能包含斜杠或控制字符')
          const result = await api('/document-folders', 'POST', { name, category: nextCategory, parentId: Number(folderDraft.value.parentId) || null })
          await refresh()
          if (folderSource.value === 'upload') {
            uploadChoice.value = presetCategories.includes(nextCategory) ? nextCategory : '其他'
            customCategory.value = uploadChoice.value === '其他' ? nextCategory : ''
            destination.value = String(result.id)
          } else openFolder(nextCategory, result.id)
          folderEditorOpen.value = false; notice.value = '文件夹已创建'
        })
      } }, [
        h('p', { class: 'document-folder-location' }, '创建位置：' + folderDraft.value.category + (folderDraft.value.parentId ? ' / ' + folderTrail(folders.value, Number(folderDraft.value.parentId)).map(item => item.name).join(' / ') : '')),
        h('label', ['文件夹名称', h('input', { name: 'folderName', ref: folderNameInput, value: folderDraft.value.name, required: true, maxlength: 80,
          placeholder: '例如：本学期会议记录', disabled: busy.value, onInput: event => { folderDraft.value.name = event.target.value } })]),
        submissionFeedback(notice.value, error.value, busy.value),
        h('div', { class: 'document-actions' }, [button('取消', () => { folderEditorOpen.value = false }), h('button', { type: 'submit', class: 'primary', disabled: busy.value }, '创建文件夹')]),
      ]) })
    }
    return () => h('section', { class: ['document-library', 'compact-dashboard', { 'document-upload-page': props.mode === 'document-upload', 'document-browser-page': props.mode === 'documents' }] }, [
      error.value ? h('p', { role: 'alert' }, error.value) : null,
      notice.value ? h('p', { role: 'status' }, notice.value) : null,
      busy.value ? h('p', { role: 'status' }, '正在处理…') : null,

      props.mode === 'documents' ? h('div', { class: 'document-library-top compact-details' }, [directory(), h('div', { class: 'document-library-main' }, [preview(), fileBrowser()])]) : null,
      props.mode === 'document-upload' ? uploadSection() : null,
      ['document-uploads','document-approvals','document-delete'].includes(props.mode) ? submissionList() : null,
      folderEditorOpen.value ? folderDialog() : null,
    ])
  },
}
