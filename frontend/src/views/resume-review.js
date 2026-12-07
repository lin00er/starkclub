import {h,ref,computed,nextTick} from 'vue'
import {api} from '../api/index.js'
import {onPageRefresh} from '../components/page-refresh.js'
import {useListControls} from '../components/list-controls.js'
import {previewButton} from '../components/file-preview.js'
import{assistantGreeting,suggestedQuestions}from'../components/assistant-prompts.js'
import ChatMarkdown from '../components/chat-markdown.js'
import{chatEnter}from'../components/assistant-chat.js'
import {ElDialog} from 'element-plus'
import ResumeScreening from '../components/resume-screening.js'
import ResumeRequirements from '../components/resume-requirements.js'

export default{
  props:{account:Object},
  setup(props){
    const applications=ref([]),sessions=ref([]),selected=ref([]),session=ref(null),question=ref(''),busy=ref(false),error=ref(''),configured=ref(false),chat=ref(null)
    const extracted=ref(null),extracting=ref(false),extractionError=ref('')
    const view=ref('screening'),requirementsRevision=ref(0)
    async function readResume(item){
      if(extracting.value)return
      extracting.value=true;extractionError.value=''
      try{extracted.value={...(await api('/applications/'+item.id+'/resume-extraction')),displayName:item.display_name}}
      catch(failure){extractionError.value=failure.message}
      finally{extracting.value=false}
    }
    const controls=useListControls(()=>applications.value,item=>item.display_name+' '+(item.department_name||'')+' '+item.introduction,[
      {key:'department',label:'报名部门',value:item=>(item.department_ids?.length?item.department_ids:[item.department_id??'none']).map(String),options:()=>[...new Map(applications.value.flatMap(item=>(item.department_ids?.length?item.department_ids:[item.department_id??'none']).map((id,index)=>[String(id),item.department_names?.[index]||item.department_name||'未分配']))).entries()]},
      {key:'status',label:'面试状态',value:item=>item.status,options:()=>Object.entries({applied:'待面试',interviewed:'已面试',accepted:'已录取',rejected:'未录取'})},
    ])
    controls.pageSize.value=10
    function candidateControls(){
      const fields=controls.controls('搜索姓名、部门或介绍').children
      const count=Object.values(controls.selected.value).filter(Boolean).length
      return h('div',{class:'resume-candidate-controls'},[
        fields[0],h('details',{class:'resume-extra-filters'},[h('summary','部门 / 状态筛选'+(count?' · '+count+' 项':'')),h('div',{class:'list-controls'},fields.slice(1))]),
      ])
    }
    const names=computed(()=>session.value?.candidates.map(item=>item.display_name).join('、')||'')
    async function refresh(){
      const [rows,history,settings]=await Promise.all([api('/applications'),api('/recruitment-review-sessions'),api('/recruitment-reviews/current')])
      applications.value=rows;sessions.value=history;configured.value=settings.configured
      selected.value=selected.value.filter(id=>rows.some(item=>item.id===id))
      if(session.value)session.value=await api('/recruitment-review-sessions/'+session.value.id)
      requirementsRevision.value++
    }
    async function run(action){if(busy.value)return;busy.value=true;error.value='';try{await action()}catch(failure){error.value=failure.message}finally{busy.value=false}}
    onPageRefresh(()=>run(refresh))
    function toggle(id,checked){if(checked&&selected.value.length>=10){error.value='每次最多选择10位面试者';return}selected.value=checked?[...new Set([...selected.value,id])]:selected.value.filter(value=>value!==id)}
    async function scrollChat(){await nextTick();chat.value?.scrollTo({top:chat.value.scrollHeight,behavior:'smooth'})}
    async function send(){
      if(!question.value.trim()||!session.value)return
      const text=question.value.trim()
      await run(async()=>{
        session.value=await api('/recruitment-review-sessions/'+session.value.id+'/messages','POST',{question:text,revision:session.value.revision})
        question.value='';await scrollChat()
      })
    }
    return()=>h('section',{class:'resume-review-workspace compact-dashboard'},[
      h('nav',{class:'resume-review-tabs','aria-label':'简历审阅流程'},[['requirements','审阅要求'],['screening','简历分组与人工审查'],['chat','对话审阅']].map(([value,label])=>h('button',{type:'button','aria-pressed':view.value===value,onClick:()=>{view.value=value}},label))),
      h(ResumeRequirements,{account:props.account,active:view.value==='requirements',revision:requirementsRevision.value,onSaved:()=>{extracted.value=null;run(refresh)}}),
      h(ResumeScreening,{applications:applications.value,configured:configured.value,style:view.value==='screening'?null:{display:'none'},onUpdated:()=>run(refresh),onConfigure:()=>{view.value='requirements'}}),
      error.value?h('p',{role:'alert'},error.value):null,
      extractionError.value?h('p',{role:'alert'},extractionError.value):null,
      extracting.value?h('p',{role:'status'},'正在提取简历文字，扫描件正在本地识别…'):null,
      !configured.value&&view.value!=='requirements'?h('p',{role:'status'},'请先在设置→模型API配置中保存聊天模型。简历仍可预览。'):null,
      h('div',{class:'resume-review-layout compact-details',style:view.value==='chat'?null:{display:'none'}},[
        h('aside',{class:'functional-panel resume-candidates'},[
          h('header',{class:'resume-panel-heading'},[h('h3','候选人'),h('span',applications.value.length+' 人')]),candidateControls(),
          h('div',{class:'document-actions'},[h('span','已选 '+selected.value.length+' / 10 人'),h('button',{type:'button',disabled:busy.value,onClick:()=>{selected.value=[]}},'清空选择')]),
          h('div',{class:'resume-candidate-list'},controls.rows.value.map(item=>h('article',{class:['resume-candidate',{selected:selected.value.includes(item.id)}],key:item.id},[
            h('label',[h('input',{type:'checkbox',checked:selected.value.includes(item.id),disabled:busy.value,onChange:event=>toggle(item.id,event.target.checked)}),h('span',{class:'resume-person-heading'},[h('strong',{title:item.display_name},item.display_name),h('span',{class:'resume-department'},item.department_names?.join('、')||item.department_name||'未选部门')])]),
            h('div',{class:'resume-candidate-actions'},[item.attachment_id?previewButton('预览简历','/api/attachments/'+item.attachment_id+'?preview=true'):h('small','未上传附件'),
            h('button',{type:'button',disabled:busy.value||extracting.value,onClick:()=>readResume(item)},'文字与部门要求')]),
          ]))),h('nav',{class:'resume-candidate-pagination','aria-label':'候选人分页'},[
            h('span','共 '+controls.filtered.value.length+' 人 · '+Math.min(controls.page.value,Math.max(1,Math.ceil(controls.filtered.value.length/10)))+' / '+Math.max(1,Math.ceil(controls.filtered.value.length/10))+' 页'),
            h('button',{type:'button',disabled:controls.page.value<=1,onClick:()=>{controls.page.value--}},'上一页'),
            h('button',{type:'button',disabled:controls.page.value>=Math.ceil(controls.filtered.value.length/10),onClick:()=>{controls.page.value++}},'下一页'),
          ]),
          h('button',{class:'primary',disabled:busy.value||!selected.value.length||!configured.value,onClick:()=>run(async()=>{
            if(question.value.trim()&&!window.confirm('开始新对话会保留当前历史，但不保留未发送的草稿，是否继续？'))return
            session.value=await api('/recruitment-review-sessions','POST',{applicationIds:selected.value});question.value='';sessions.value=await api('/recruitment-review-sessions')
          })},'用所选简历开始新对话'),
          h('details',[h('summary','历史对话 · 最近30组'),...sessions.value.map(item=>h('button',{type:'button',disabled:busy.value,onClick:()=>run(async()=>{if(question.value.trim()&&!window.confirm('切换对话将清除未发送草稿，是否继续？'))return;session.value=await api('/recruitment-review-sessions/'+item.id);question.value=''})},'#'+item.id+' · '+item.candidates.map(person=>person.display_name).join('、')))]),
        ]),
        h('section',{class:'functional-panel resume-chat'},[
          h('header',[h('div',{class:'resume-panel-heading'},[h('h3','AI 对话审阅'),session.value?h('span',session.value.candidates.length+' 人 · 第 '+session.value.revision+' 轮'):null]),session.value?h('details',{class:'resume-current-candidates'},[h('summary',{title:names.value},'本组候选人：'+names.value),h('div',{class:'resume-selected-cards'},session.value.candidates.map(item=>h('article',[h('strong',{title:item.display_name},item.display_name),h('span',{class:'resume-department'},item.department_names?.join('、')||item.department_name||'未选部门'),item.attachment_id?previewButton('预览简历','/api/attachments/'+item.attachment_id+'?preview=true'):null])))]):null]),
          session.value?h('button',{class:'resume-match-action',type:'button',disabled:busy.value||!configured.value,onClick:()=>{
            if(question.value.trim()&&!window.confirm('将用部门要求匹配问题替换当前未发送草稿，是否继续？'))return
            question.value='请逐人对照各报名部门最新的独立招新要求，区分必备项和优先项，按部门汇总为合格、待判、不合格三类，列出要求、简历原文证据及页码/来源、完全匹配或部分匹配或待核实及理由；必备项完全匹配且证据可回溯才合格，优先项不一票否决；要求未设置或文字不足时待判，不评分排名、不决定录取，后续须人工确认。';send()
          }},'按部门要求分析简历'):null,
          session.value?.memory?.summary?h('details',{class:'resume-context-summary'},[h('summary','较早对话已压缩 · 查看摘要'),h('p',session.value.memory.summary)]):null,
          h('div',{class:'resume-chat-messages',ref:chat,'aria-live':'polite'},[
            h('article',{class:'resume-chat-message assistant'},[h('span',{class:'chat-avatar','aria-hidden':true},'AI'),h('div',[h(ChatMarkdown,{text:assistantGreeting}),h('p','先在左侧选好面试者，就可以一起审阅简历。')])]),
            ...(session.value?.messages||[]).map(item=>h('article',{key:item.id,class:['resume-chat-message',item.role]},[h('span',{class:'chat-avatar','aria-hidden':true},item.role==='user'?'我':'AI'),h('div',item.role==='assistant'?[h(ChatMarkdown,{text:item.content})]:[h('p',item.content)])])),
            busy.value?h('p',{role:'status'},'正在处理，请稍候…'):null,
          ]),
          session.value?h('div',{class:'chat-suggestions'},suggestedQuestions(session.value.messages,{kind:'resume',candidates:session.value.candidates}).map(text=>h('button',{type:'button',disabled:busy.value,onClick:()=>{question.value=text;send()}},text))):null,
          h('form',{class:'resume-chat-composer',onSubmit:event=>{event.preventDefault();send()}},[
            h('textarea',{value:question.value,required:true,maxlength:3000,disabled:!session.value||busy.value,placeholder:session.value?'继续追问，Enter发送，Shift+Enter换行':'先选择面试者并开始对话',onInput:event=>{question.value=event.target.value},onKeydown:event=>chatEnter(event,send)}),
            h('button',{class:'primary',disabled:busy.value||!session.value||!question.value.trim()||!configured.value},'发送'),
          ]),
        ]),
      ]),
      h(ElDialog,{modelValue:Boolean(extracted.value),'onUpdate:modelValue':value=>{if(!value)extracted.value=null},title:extracted.value?.displayName+' · 文字与部门要求',width:'min(920px,94vw)',top:'5vh',class:'resume-extraction-dialog'},{default:()=>extracted.value?[
        extracted.value.warning?h('p',{role:'status',class:'compact-warning'},extracted.value.warning):null,
        h('div',{class:'resume-extraction-columns'},[
          h('section',[h('h3','提取文字'),...(extracted.value.segments||[]).map((part,index)=>h('article',{key:index},[h('strong',part.source+(part.method==='ocr'?' · OCR识别':'')),h('pre',part.text||'本页未识别到文字')]))]),
          h('section',[h('h3','独立招新要求'),...(extracted.value.requirements||[]).map(department=>h('article',{key:department.id},[h('strong',department.name),h('p',department.requirements||'尚未设置招新要求')])),!extracted.value.requirements?.length?h('p','未选择意向部门'):null]),
        ]),
      ]:[]}),
    ])
  }
}
