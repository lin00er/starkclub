import {clubApiUrl} from '../club-scope.js'
import {h,ref,computed,watch,nextTick,onBeforeUnmount} from 'vue'
import {ElDialog} from 'element-plus'
import {api} from '../api/index.js'
import {previewButton} from './file-preview.js'
import {useListControls} from './list-controls.js'
import ResumeReviewHistory,{reviewReasons} from './resume-review-history.js'
import {runResumeQueue} from './resume-review-queue.js'

const labels={qualified:'合格',pending:'待判',unqualified:'不合格'}
const outcomes={supported:'完全匹配',partial:'部分匹配',uncertain:'待核实',contradicted:'明确不符合'}
const traceLabels={verified:'原文可回溯',missing:'缺少原文证据',invalid:'引用无法回溯'}

export default {
  props:{applications:Array,configured:Boolean,mode:{type:String,default:'grouping'}},emits:['updated','configure'],
  setup(props,{emit}){
    const rows=ref([]),department=ref(''),group=ref('pending'),selected=ref([]),busy=ref(false),error=ref('')
    const current=ref(null),extraction=ref(null),decision=ref('pending'),note=ref(''),dialogError=ref(''),reason=ref('other')
    const processing=ref([]),stopRequested=ref(false),aiFilter=ref('')
    onBeforeUnmount(()=>{stopRequested.value=true})
    const reviewDrafts=new Map()
    const draftKey=item=>[item.applicationId,item.departmentId,item.materialHash,item.revision].join(':')
    function rememberDraft(){if(current.value&&human.value)reviewDrafts.set(draftKey(current.value),{decision:decision.value,note:note.value,reason:reason.value})}
    const highlight=ref(null),sourceNodes=[]
    const departments=computed(()=>[...new Map((props.applications||[]).flatMap(item=>(item.department_ids?.length?item.department_ids:[item.department_id]).filter(id=>id!=null).map((id,index)=>[String(id),item.department_names?.[index]||item.department_name||'未命名部门']))).entries()])
    const departmentRows=computed(()=>rows.value.filter(item=>String(item.departmentId)===department.value))
    const human=computed(()=>props.mode==='human')
    const effective=item=>item.stale?'pending':(human.value?item.humanStatus:item.aiStatus)||'pending'
    const visible=computed(()=>departmentRows.value.filter(item=>effective(item)===group.value&&(human.value||!aiFilter.value||(item.stale?'stale':item.aiStatus?'reviewed':'unreviewed')===aiFilter.value)))
    const controls=useListControls(()=>visible.value,item=>item.name)
    const requirements=computed(()=>departmentRows.value[0]?.requirements||'')
    async function load(){
      try{
        rows.value=await api('/recruitment-screenings')
        if(!departments.value.some(([id])=>id===department.value))department.value=departments.value[0]?.[0]||''
      }
      catch(failure){error.value=failure.message}
    }
    watch(()=>props.applications,load,{immediate:true})
    watch(department,()=>{selected.value=[];controls.reset()})
    watch(group,()=>{controls.page.value=1})
    async function open(item){
      if(busy.value)return
      const draft=reviewDrafts.get(draftKey(item))
      current.value=item;extraction.value=null;highlight.value=null;sourceNodes.length=0;decision.value=draft?.decision||item.humanStatus||'pending';note.value=draft?.note??item.humanNote??'';dialogError.value='';busy.value=true
      reason.value=draft?.reason||item.reviewReason||'other'
      try{extraction.value=await api('/applications/'+item.applicationId+'/resume-extraction')}
      catch(failure){dialogError.value=failure.message}
      finally{busy.value=false}
    }
    function materialParts(){
      const application=props.applications?.find(item=>item.id===current.value?.applicationId)
      let answers={}
      try{answers=JSON.parse(application?.answers_json||'{}')}catch{}
      return [{source:'自我介绍',text:application?.introduction||''},...(extraction.value?.segments||[]),
        ...Object.entries(answers).map(([key,text])=>({source:'报名问题：'+key,text:String(text)}))].filter(part=>part.text?.trim())
    }
    async function locateEvidence(check){
      if(current.value?.stale||check.traceStatus!=='verified')return
      const index=materialParts().findIndex(part=>part.source===check.source&&part.text.includes(check.quote))
      if(index<0){dialogError.value='当前原文中无法回溯这条引用，请重新分析或核对原件';return}
      highlight.value={index,quote:check.quote};await nextTick()
      const element=sourceNodes[index],pane=element?.closest?.('.screening-materials')
      if(pane)pane.scrollTo({top:pane.scrollTop+element.getBoundingClientRect().top-pane.getBoundingClientRect().top-8,behavior:'smooth'})
    }
    function highlightedText(part,index){
      if(highlight.value?.index!==index)return part.text
      const quote=highlight.value.quote,start=part.text.indexOf(quote)
      return start<0?part.text:[part.text.slice(0,start),h('mark',{class:'screening-source-highlight'},quote),part.text.slice(start+quote.length)]
    }
    function assessmentView(item){
      if(!item.assessment)return null
      if(item.stale)return h('span',{class:'screening-assessment-stale'},'规则或材料已变化，需重新对照')
      const required=item.assessment.required,preferred=item.assessment.preferred
      return h('div',{class:'screening-assessment'},[
        h('span','必备匹配 '+required.matched+' / '+required.total),h('span','必备证据可回溯 '+required.traceable+' / '+required.total),
        h('span','优先匹配 '+preferred.matched+' / '+preferred.total),
      ])
    }
    function finalView(item){
      const status=item.stale?null:item.humanStatus
      return h('div',{class:'screening-final-result'},[
        h('strong',status?'最终结论：'+labels[status]:item.stale?'待重新人工复核':'待人工复核'),
        status?h('small','复核人：'+(item.reviewerName||'审核人')+' · '+(item.reviewedAt||'')):null,
        status?h('p',{class:'screening-summary-note'},'人工依据：'+item.humanNote):null,
        status&&item.reviewReason?h('small','复核原因：'+(reviewReasons[item.reviewReason]||'其他复核说明')):null,
        status&&item.aiStatus&&status!==item.aiStatus?h('small','人工已调整AI建议，以人工复核结果为准'):null,
      ])
    }
    async function generate(ids=selected.value){
      if(busy.value||!ids.length)return
      busy.value=true;error.value='';stopRequested.value=false
      const requestedDepartment=department.value
      try{
        const results=await runResumeQueue(ids.map(id=>({id,name:rows.value.find(item=>item.applicationId===id)?.name||'候选人'})),{
          review:id=>api('/recruitment-screening-batches','POST',{departmentId:Number(requestedDepartment),applicationIds:[id]}),
          stopped:()=>stopRequested.value,onChange:items=>{processing.value=items},
        })
        selected.value=results.filter(item=>item.state!=='saved').map(item=>item.id)
        const failures=results.filter(item=>item.state==='failed')
        if(failures.length)error.value=failures.length===1?failures[0].error:failures.length+'份审阅失败，可单独重试；'+failures[0].error
        await load();if(results.some(item=>item.state==='saved'))emit('updated')
      }catch(failure){error.value=failure.message}
      finally{busy.value=false}
    }
    async function confirm(){
      const item=current.value
      if(!human.value||busy.value||!item||!extraction.value||!note.value.trim())return
      if(!item.stale&&item.aiStatus&&item.aiStatus!==decision.value&&reason.value==='confirmed'){dialogError.value='结论不同，请选择实际调整原因';return}
      if(!window.confirm('确认人工审查为“'+labels[decision.value]+'”？'+(decision.value==='qualified'?'该候选人将可进入人员录用。':'该结果不会进入人员录用。')))return
      busy.value=true;dialogError.value=''
      try{
        await api('/recruitment-screenings/'+item.applicationId+'/departments/'+item.departmentId,'PUT',{
          status:decision.value,note:note.value,reason:reason.value,revision:item.revision,materialHash:item.materialHash,confirmed:true,
        })
        reviewDrafts.delete(draftKey(item));current.value=null;await load();emit('updated')
      }catch(failure){dialogError.value=failure.message}
      finally{busy.value=false}
    }
    return()=>h('section',{class:'resume-screening-workspace compact-dashboard'},[
      error.value?h('p',{role:'alert'},error.value):null,
      h('div',{class:'screening-toolbar'},[
        h('label',['报名部门',h('select',{value:department.value,disabled:busy.value,onChange:event=>{department.value=event.target.value}},departments.value.map(([id,name])=>h('option',{value:id},name)))]),
      ]),
      h('details',{class:'screening-requirements-summary'},[h('summary',requirements.value?'当前部门审阅要求':'当前部门尚未配置审阅要求'),h('p',{class:'preserve-lines'},requirements.value||'暂无要求')]),
      h('div',{class:'screening-list-toolbar'},[
      h('div',{class:'screening-groups',role:'group','aria-label':human.value?'人工审阅分组':'AI审阅分组'},Object.entries(labels).map(([value,label])=>h('button',{type:'button',disabled:busy.value,'aria-pressed':group.value===value,onClick:()=>{group.value=value}},(human.value&&value==='pending'?'待审 / 待判':label)+' · '+departmentRows.value.filter(item=>effective(item)===value).length))),
        !human.value?h('label',['AI处理状态',h('select',{value:aiFilter.value,disabled:busy.value,onChange:event=>{aiFilter.value=event.target.value;controls.page.value=1}},[['','全部'],['unreviewed','尚未分析'],['reviewed','已完成AI分析'],['stale','需重新分析']].map(([value,label])=>h('option',{value},label)))]):null,
        controls.controls('搜索候选人姓名'),
      ]),
      !human.value?h('div',{class:'screening-batch-actions'},[
        h('span','已选 '+selected.value.length+' / 10 人'),
        h('button',{type:'button',disabled:busy.value||!selected.value.length,onClick:()=>{selected.value=[]}},'清空选择'),
        h('button',{type:'button',class:'primary',disabled:busy.value||!selected.value.length||!props.configured,onClick:()=>generate()},busy.value?'正在逐份审阅…':'按部门要求分析所选简历'),
        busy.value?h('button',{type:'button',disabled:stopRequested.value,onClick:()=>{stopRequested.value=true}},'停止后续审阅'):null,
      ]):null,
      !human.value&&processing.value.length?h('details',{class:'screening-processing',open:true},[
        h('summary',{role:'status'},'本批已处理 '+processing.value.filter(item=>['saved','failed'].includes(item.state)).length+' / '+processing.value.length+' 份，已保存 '+processing.value.filter(item=>item.state==='saved').length+' 份'),
        stopRequested.value?h('p','已停止后续人选；当前请求仍会完成并保存。'):null,
        ...processing.value.map(item=>h('p',{key:item.id},item.name+'：'+({queued:'排队中',running:'正在读取材料并调用模型',saved:'已保存',failed:'失败',stopped:'未开始'}[item.state])+(item.elapsedMs?' · '+(item.elapsedMs/1000).toFixed(1)+'秒':'')+(item.error?' · '+item.error:''))),
        !busy.value&&processing.value.some(item=>item.state==='failed')?h('button',{type:'button',onClick:()=>generate(processing.value.filter(item=>item.state==='failed').map(item=>item.id))},'仅重试失败简历'):null,
      ]):null,
      h('div',{class:'compact-details compact-table-panel screening-records'},[
        h('table',[h('thead',h('tr',[(human.value?null:'选择'),'候选人','AI建议与依据','最终结论（人工复核）','操作'].filter(Boolean).map(label=>h('th',label)))),
          h('tbody',controls.rows.value.map(item=>h('tr',{key:item.applicationId},[
            !human.value?h('td',h('input',{type:'checkbox','aria-label':'选择 '+item.name,disabled:busy.value||!['applied','interviewed'].includes(item.status),checked:selected.value.includes(item.applicationId),onChange:event=>{
              if(event.target.checked&&selected.value.length>=10){error.value='每次最多选择10人';return}
              selected.value=event.target.checked?[...new Set([...selected.value,item.applicationId])]:selected.value.filter(id=>id!==item.applicationId)
            }})):null,h('td',item.name),
            h('td',[h('span',{class:['screening-status',item.stale?'pending':item.aiStatus||'pending']},item.stale?'需重新对照':labels[item.aiStatus]||'尚未生成'),assessmentView(item),h('small',{class:'screening-summary-note'},item.stale?'材料或要求已变化，请重新核对':item.aiNote||'尚未分析，选择简历后按部门要求分析。')]),
            h('td',finalView(item)),
            h('td',h('button',{type:'button',disabled:busy.value,onClick:()=>open(item)},human.value&&['applied','interviewed'].includes(item.status)?'人工审阅':'查看分组依据')),
          ]))),
        ]),!controls.filtered.value.length?h('p',{class:'empty-state'},'暂无符合筛选的'+labels[group.value]+'简历'):null,
      ]),
      controls.pagination(),
      !departments.value.length?h('p',{role:'status'},'暂无已选择报名部门的候选人'):null,
      h(ElDialog,{modelValue:Boolean(current.value),'onUpdate:modelValue':value=>{if(!value&&!busy.value)current.value=null},title:current.value?.name+' · '+current.value?.departmentName,
        width:'min(1100px,96vw)',top:'4vh',class:'screening-detail-dialog',closeOnClickModal:false,closeOnPressEscape:!busy.value,showClose:!busy.value},{default:()=>current.value?[
        dialogError.value?h('p',{role:'alert'},dialogError.value):null,
        finalView(current.value),
        h('div',{class:'screening-review-columns'},[
          h('section',{class:'screening-materials'},[
            h('h3','简历原文与当前要求'),extraction.value?.warning?h('p',{role:'status'},extraction.value.warning):null,
            extraction.value?.quality?.issues?.length?h('details',{class:'screening-quality'},[h('summary','提取范围与疑点（'+extraction.value.quality.issues.length+'项）'),...extraction.value.quality.issues.map(issue=>h('p',issue.source+'：'+issue.message))]):null,
            h('h4','部门要求'),h('p',{class:'preserve-lines'},extraction.value?.requirements?.find(item=>item.id===current.value.departmentId)?.requirements||'尚未设置'),
            h('h4','原文与报名资料'),...materialParts().map((part,index)=>h('article',{key:index,ref:element=>{sourceNodes[index]=element}},[h('strong',part.source),h('p',{class:'preserve-lines'},highlightedText(part,index))])),
            !extraction.value?h('p','正在读取原文…'):null,
            props.applications?.find(item=>item.id===current.value.applicationId)?.attachment_id?previewButton('简历原件',clubApiUrl('/api/attachments/')+props.applications.find(item=>item.id===current.value.applicationId).attachment_id+'?preview=true'):null,
          ]),
          h('section',{class:'screening-evidence'},[
            h('h3','AI建议：'+(labels[current.value.aiStatus]||'尚未生成')),assessmentView(current.value),current.value.stale?h('p',{role:'alert'},'规则或材料已变化，以下AI证据已过期，请重新核实'):null,
            h('h4','判断理由'),h('p',current.value.aiNote||'尚未生成AI建议，可先核对原件。'),
            h('h4','逐项要求与原文依据'),
            ...current.value.evidence.map(check=>h('article',[
              h('span',{class:['screening-requirement-kind',check.kind||'required']},check.kind==='preferred'?'优先项':'必备项'),h('strong',check.requirementText||check.requirement),
              h('span',{class:'screening-evidence-outcome'},outcomes[check.outcome]+' · '+(traceLabels[check.traceStatus]||'历史证据待重新核实')),
              check.quote?h('blockquote',[h('p',check.quote),h('small',(check.source||'来源待核对')+(check.location?.method==='ocr'?' · OCR，须核对原件':''))]):h('p','未见可核对的原文证据'),h('p',{class:'screening-criterion-reason'},'判断理由：'+(check.reason?.split('；模型原说明：')[0]||'原文依据不足，需要人工核实')),
              check.reason?.includes('；模型原说明：')?h('details',[h('summary','模型原说明（已被证据校验调整）'),h('p',check.reason.split('；模型原说明：').slice(1).join('；模型原说明：'))]):null,
              check.followUp?h('p',{class:'screening-followup'},'待核实：'+check.followUp):null,
              check.traceStatus==='verified'?h('button',{type:'button',disabled:current.value.stale||!extraction.value,onClick:()=>locateEvidence(check)},'回溯原文'):null,
            ])),
            h(ResumeReviewHistory,{key:draftKey(current.value),item:current.value}),
          ]),
        ]),
      ]:[],footer:()=>human.value&&current.value&&['applied','interviewed'].includes(current.value.status)?h('form',{class:'screening-human-form',onSubmit:event=>{event.preventDefault();confirm()}},[
        h('label',['人工结论',h('select',{value:decision.value,disabled:busy.value,onChange:event=>{decision.value=event.target.value;rememberDraft()}},Object.entries(labels).map(([value,label])=>h('option',{value},label)))]),
        current.value.aiStatus&&decision.value!==current.value.aiStatus&&!current.value.stale?h('p',{class:'screening-human-disagreement',role:'status'},'人工结论与AI建议不同，请记录调整原因和核对依据。'):null,
        h('label',['复核原因',h('select',{'aria-label':'复核原因',value:reason.value,disabled:busy.value,onChange:event=>{reason.value=event.target.value;rememberDraft()}},Object.entries(reviewReasons).map(([value,label])=>h('option',{value},label)))]),
        h('label',['人工审查依据',h('textarea',{required:true,maxlength:3000,value:note.value,disabled:busy.value,onInput:event=>{note.value=event.target.value;rememberDraft()},placeholder:'填写核对的经历、作品或面试补充证据'})]),
        h('button',{class:'primary',disabled:busy.value||!extraction.value||!note.value.trim()},decision.value==='qualified'?'确认人工合格并放行':'保存人工'+labels[decision.value]),
      ]):null}),
    ])
  },
}
