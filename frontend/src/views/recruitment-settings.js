import {clubApiUrl,clubPageUrl} from '../club-scope.js'
import { h, ref, cloneVNode, onMounted, onUnmounted } from 'vue'
import { api } from '../api/index.js'
import { encodeAttachment } from '../attachment.js'
import { onPageRefresh } from '../components/page-refresh.js'

const departmentStyles = [['inherit','沿用整体样式'],['cards','彩色卡片'],['editorial','杂志分栏'],['spotlight','聚焦介绍']]
const photoStyles = [['inherit','沿用整体样式'],['carousel','轮播故事'],['masonry','照片拼贴'],['filmstrip','横向胶片']]

export default {
  setup() {
    const data = ref(null), error = ref(''), notice = ref(''), busy = ref(false), albumKind = ref('team')
    const previewDraft=ref(null), previewFrame=ref(null), previewVisible=ref(false), activeSection=ref('appearance')
    const publicUrl=clubPageUrl(import.meta.env?.VITE_PUBLIC_WEB_URL || (typeof window==='undefined'?'http://127.0.0.1:5174/':window.location.protocol+'//'+window.location.hostname+':5174/'))
    const publicOrigin=new URL(publicUrl).origin
    const formDrafts=ref({}),previewPatches=new Map()
    const clone=value=>JSON.parse(JSON.stringify(value))
    function sendPreview(){previewFrame.value?.contentWindow?.postMessage({type:'stackclub-recruitment-preview',page:previewDraft.value?clone(previewDraft.value):null},publicOrigin)}
    const ready=event=>{if(event.source===previewFrame.value?.contentWindow&&event.origin===publicOrigin&&event.data?.type==='stackclub-recruitment-preview-ready')sendPreview()}
    onMounted(()=>window.addEventListener('message',ready));onUnmounted(()=>window.removeEventListener('message',ready))
    async function refresh() { data.value = await api('/recruitment-site-settings');previewDraft.value=clone(data.value);for(const patch of previewPatches.values())patch.apply(patch.values);sendPreview() }
    async function run(action) {
      if (busy.value) return
      busy.value = true; error.value = notice.value = ''
      try { await action(); await refresh() } catch (failure) { error.value = failure.message }
      finally { busy.value = false }
    }
    onPageRefresh(() => run(refresh))
    const field = (label, name, value = '', type = 'text') => h('label', [label,
      type === 'textarea' ? h('textarea', { name, value, maxlength: name === 'caption' ? 300 : name === 'subtitle' ? 1000 : 3000 })
        : h('input', { name, type, value, required: true, maxlength: name === 'highlights' ? 500 : 100 })])
    const select = (label, name, value, options) => h('label', [label, h('select', { name, value },
      options.map(([key,text]) => h('option', { value:key }, text)))])
    // 每份配置独立保留草稿；分类切换和其他配置保存不覆盖当前输入。
    function form(fields, label, action, previewApply, formKey=label) {
      function bindDraft(node) {
        if (!node || typeof node !== 'object') return node
        const name=node.props?.name, draft=formDrafts.value[formKey]
        const next=cloneVNode(node)
        if (name && node.props.type !== 'file') {
          const checkbox=node.props.type==='checkbox'
          const patch={disabled:busy.value}
          if (draft && Object.hasOwn(draft,name)) patch[checkbox?'checked':'value']=draft[name]
          patch[checkbox||node.type==='select'?'onChange':'onInput']=event=>{
            if(!formDrafts.value[formKey])formDrafts.value[formKey]={}
            formDrafts.value[formKey][name]=checkbox?event.target.checked:event.target.value
          }
          next.props={...next.props,...patch}
        }
        if(Array.isArray(node.children))next.children=node.children.map(bindDraft)
        return next
      }
      function updatePreview(event) {
        if(previewApply){
          const values=new FormData(event.currentTarget)
          previewPatches.set(formKey,{apply:previewApply,values});previewApply(values);sendPreview()
        }
      }
      return h('form', {onInput:updatePreview,onChange:updatePreview,onSubmit:event=>{
        event.preventDefault();const element=event.currentTarget,values=new FormData(element)
        run(async()=>{
          await action(values);delete formDrafts.value[formKey];previewPatches.delete(formKey)
          if(values.has('photo')||label==='创建相册')element.reset()
          notice.value='设置已保存'
        })
      }},[...fields.map(bindDraft),h('button',{disabled:busy.value},label)])
    }
    function albumValues(values, kind) {
      return { kind, title:values.get('title'), description:values.get('description'), style:values.get('style'),
        activityId:kind === 'activity' ? Number(values.get('activityId')) || null : null, published:values.has('published') }
    }
    function activities(value) {
      return select('关联活动', 'activityId', value || '', [['','请选择已批准活动'],
        ...data.value.activities.map(item => [item.id,item.title])])
    }
    return () => h('section', { class: 'compact-dashboard recruitment-settings-workspace' }, [
      h('div', { class: 'recruitment-settings-toolbar' }, [
        h('nav', { class: 'approval-tabs', 'aria-label': '招新页面配置分类' }, [['appearance','整体样式'],['departments','部门介绍'],['albums','照片相册']].map(([value,label]) => h('button', { type:'button', 'aria-pressed':activeSection.value===value, onClick:()=>{activeSection.value=value} },label))),
        h('div', { class: 'document-actions' }, [
          h('button',{type:'button','aria-pressed':previewVisible.value,onClick:()=>{previewVisible.value=!previewVisible.value}},previewVisible.value?'收起样式预览':'展开样式预览'),
        ]),
      ]),
      error.value ? h('p',{role:'alert'},error.value) : null,
      notice.value ? h('p',{role:'status'},notice.value) : null,
      !data.value ? h('p','正在加载…') : h('div',{class:['recruitment-settings-layout','compact-details',{'preview-visible':previewVisible.value}]},[
        h('div',{class:'recruitment-settings-editor'},[
        h('section',{class:'recruitment-settings-group',style:activeSection.value==='appearance'?null:{display:'none'}},[
        h('h2','整体样式'),
        form([
          field('首页标题','headline',data.value.settings.headline),field('首页介绍','subtitle',data.value.settings.subtitle,'textarea'),
          select('主题配色','theme',data.value.settings.theme,[['violet','紫色灵感'],['forest','森林绿'],['sunset','日落橙']]),
          select('部门默认样式','departmentStyle',data.value.settings.departmentStyle,departmentStyles.filter(([key])=>key!=='inherit')),
          select('团建默认样式','teamStyle',data.value.settings.teamStyle,photoStyles.filter(([key])=>key!=='inherit')),
          select('活动展示样式','activityStyle',data.value.settings.activityStyle,[['cards','活动卡片'],['timeline','活动时间线'],['feature','大图故事']]),
        ],'保存整体样式',values=>api('/recruitment-site-settings','PUT',Object.fromEntries(values)),values=>{previewDraft.value.settings=Object.fromEntries(values)}),
        ]),
        h('section',{class:'recruitment-settings-group',style:activeSection.value==='departments'?null:{display:'none'}},[
        h('h2','部门介绍'),
        ...data.value.departments.map(item=>h('details',{class:'recruitment-editor',key:item.id},[
          h('summary',item.name+' · '+(item.published?'已公开':'待发布')),
          form([field('部门介绍','introduction',item.introduction,'textarea'),field('部门亮点（用顿号分隔）','highlights',item.highlights),
            select('部门样式','style',item.style,departmentStyles),
            h('label',[h('input',{name:'published',type:'checkbox',checked:item.published}),'公开发布部门介绍']),
          ],'保存部门介绍',values=>api('/recruitment-departments/'+item.id,'PUT',{
            introduction:values.get('introduction'),highlights:values.get('highlights'),style:values.get('style'),published:values.has('published'),
          }),values=>{const next=previewDraft.value.departments.find(dept=>dept.id===item.id);Object.assign(next,{introduction:values.get('introduction'),highlights:values.get('highlights'),style:values.get('style')})},'department-'+item.id),
        ])),
        !data.value.departments.length?h('p',{class:'empty-state'},'暂无可配置的部门'):null,
        ]),
        h('section',{class:'recruitment-settings-group',style:activeSection.value==='albums'?null:{display:'none'}},[
        h('details',{class:'recruitment-editor'},[h('summary','创建相册'),
        h('label',['相册类型',h('select',{value:albumKind.value,onChange:event=>{albumKind.value=event.target.value}},[
          h('option',{value:'team'},'团建照片'),h('option',{value:'activity'},'活动照片与介绍'),
        ])]),
        form([field('相册标题','title'),field('公开介绍','description','','textarea'),
          albumKind.value==='activity'?activities():null,
          select('相册样式','style','inherit',photoStyles),
          h('label',[h('input',{name:'published',type:'checkbox'}),'公开发布（也可上传照片后再发布）']),
        ],'创建相册',values=>api('/recruitment-albums','POST',albumValues(values,albumKind.value))),
        ]),
        h('h2','已有相册 · '+data.value.albums.length),
        ...data.value.albums.map(album=>h('details',{class:'recruitment-editor',key:'album'+album.id},[
          h('summary',album.title+' · '+(album.published?'已公开':'草稿')+' · '+album.photos.filter(item=>!item.hidden).length+' 张照片'),
          form([field('相册标题','title',album.title),field('公开介绍','description',album.description,'textarea'),
            album.kind==='activity'?activities(album.activity_id):null,select('相册样式','style',album.style,photoStyles),
            h('label',[h('input',{name:'published',type:'checkbox',checked:album.published}),'公开发布此相册']),
          ],'保存相册',values=>api('/recruitment-albums/'+album.id,'PUT',albumValues(values,album.kind)),values=>{Object.assign(previewDraft.value.albums.find(item=>item.id===album.id),{title:values.get('title'),description:values.get('description'),style:values.get('style')})},'album-'+album.id),
          form([h('label',['照片（PNG/JPG/GIF/WebP，单张3 MB以内，最多30张）',h('input',{type:'file',name:'photo',required:true,accept:'.png,.jpg,.jpeg,.gif,.webp'})]),
            field('照片说明','caption','','textarea'),
          ],'上传照片',async values=>api('/recruitment-albums/'+album.id+'/photos','POST',{
            attachment:await encodeAttachment(values.get('photo')),caption:values.get('caption'),
          }),null,'photo-'+album.id),
          h('div',{class:'recruitment-photo-editor'},album.photos.map(photo=>h('article',{key:photo.id},[
            h('img',{src:clubApiUrl('/api/recruitment-photos/')+photo.id+'/content',alt:photo.caption||photo.name,loading:'lazy'}),
            h('p',photo.caption||photo.name),h('button',{disabled:busy.value,onClick:()=>run(()=>api('/recruitment-photos/'+photo.id,'PUT',{hidden:!photo.hidden}))},photo.hidden?'恢复展示':'隐藏照片'),
          ]))),
        ])),
        ]),
        ]),
        previewVisible.value?h('section',{class:'recruitment-live-preview'},[h('h2','保存前预览'),
          h('iframe',{ref:previewFrame,src:(()=>{const url=new URL(publicUrl);url.searchParams.set('preview','1');return url.href})(),title:'招新样式实时预览',onLoad:sendPreview})]):null,
      ]),
    ])
  },
}
