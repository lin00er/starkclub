import {h,ref,computed,watch,nextTick} from 'vue'
import {ElDialog} from 'element-plus'
import {api} from '../api/index.js'
import {previewButton} from './file-preview.js'
import {useListControls} from './list-controls.js'

const labels={qualified:'合格',pending:'待判',unqualified:'不合格'}
const outcomes={supported:'完全匹配',partial:'部分匹配',uncertain:'待核实',contradicted:'明确不符合'}
const traceLabels={verified:'原文可回溯',missing:'缺少原文证据',invalid:'引用无法回溯'}

export default {
  props:{applications:Array,configured:Boolean},emits:['updated','configure'],
  setup(props,{emit}){
    const rows=ref([]),department=ref(''),group=ref('pending'),selected=ref([]),busy=ref(false),error=ref('')
    const current=ref(null),extraction=ref(null),decision=ref('pending'),note=ref(''),dialogError=ref('')
    const highlight=ref(null),sourceNodes=[]
    const availableDepartments=ref([]),legacyApplication=ref(''),legacyDepartment=ref('')
    const unassigned=computed(()=>(props.applications||[]).filter(item=>!item.department_ids?.length&&item.department_id==null&&['applied','interviewed'].includes(item.status)))
    const departments=computed(()=>[...new Map((props.applications||[]).flatMap(item=>(item.department_ids?.length?item.department_ids:[item.department_id]).filter(id=>id!=null).map((id,index)=>[String(id),item.department_names?.[index]||item.department_name||'未命名部门']))).entries()])
    const departmentRows=computed(()=>rows.value.filter(item=>String(item.departmentId)===department.value))
    const effective=item=>item.stale?'pending':item.humanStatus||item.aiStatus||'pending'
    const visible=computed(()=>departmentRows.value.filter(item=>effective(item)===group.value))
    const controls=useListControls(()=>visible.value,item=>item.name)
    const requirements=computed(()=>departmentRows.value[0]?.requirements||'')
    async function load(){
      try{
        const [records,activeDepartments]=await Promise.all([api('/recruitment-screenings'),api('/departments')])
        rows.value=records;availableDepartments.value=activeDepartments
        if(!departments.value.some(([id])=>id===department.value))department.value=departments.value[0]?.[0]||''
        legacyApplication.value=unassigned.value[0]?String(unassigned.value[0].id):'';legacyDepartment.value=activeDepartments[0]?String(activeDepartments[0].id):''
      }
      catch(failure){error.value=failure.message}
    }
    watch(()=>props.applications,load,{immediate:true})
    watch(department,()=>{selected.value=[];controls.reset()})
    watch(group,()=>{controls.page.value=1})
    async function open(item){
      if(busy.value)return
      current.value=item;extraction.value=null;highlight.value=null;sourceNodes.length=0;decision.value=item.humanStatus||'pending';note.value=item.humanNote||'';dialogError.value='';busy.value=true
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
    async function generate(){
      if(busy.value||!selected.value.length)return
      busy.value=true;error.value=''
      const requestedDepartment=department.value
      try{
        await api('/recruitment-screening-batches','POST',{departmentId:Number(requestedDepartment),applicationIds:selected.value})
        await load();selected.value=[];emit('updated')
      }catch(failure){error.value=failure.message}
      finally{busy.value=false}
    }
    async function confirm(){
      const item=current.value
      if(busy.value||!item||!extraction.value||!note.value.trim())return
      if(!window.confirm('确认人工审查为“'+labels[decision.value]+'”？'+(decision.value==='qualified'?'该候选人将可进入人员录用。':'该结果不会进入人员录用。')))return
      busy.value=true;dialogError.value=''
      try{
        await api('/recruitment-screenings/'+item.applicationId+'/departments/'+item.departmentId,'PUT',{
          status:decision.value,note:note.value,revision:item.revision,materialHash:item.materialHash,confirmed:true,
        })
        current.value=null;await load();emit('updated')
      }catch(failure){dialogError.value=failure.message}
      finally{busy.value=false}
    }
    async function assignLegacy(){
      if(busy.value||!legacyApplication.value||!legacyDepartment.value)return
      if(!window.confirm('确认补充这份历史报名的意向部门？已有意向部门不能在此修改。'))return
      busy.value=true;error.value=''
      try{await api('/applications/'+legacyApplication.value+'/departments','PUT',{departmentId:Number(legacyDepartment.value),confirmed:true});emit('updated')}
      catch(failure){error.value=failure.message}
      finally{busy.value=false}
    }
    return()=>h('section',{class:'resume-screening-workspace compact-dashboard'},[
      error.value?h('p',{role:'alert'},error.value):null,
      unassigned.value.length?h('details',{class:'screening-legacy'},[h('summary','历史未选部门 · '+unassigned.value.length+' 人'),
        h('form',{class:'screening-toolbar',onSubmit:event=>{event.preventDefault();assignLegacy()}},[
          h('label',['候选人',h('select',{value:legacyApplication.value,disabled:busy.value,onChange:event=>{legacyApplication.value=event.target.value}},unassigned.value.map(item=>h('option',{value:String(item.id)},item.display_name)))]),
          h('label',['补充意向部门',h('select',{value:legacyDepartment.value,disabled:busy.value,onChange:event=>{legacyDepartment.value=event.target.value}},availableDepartments.value.map(item=>h('option',{value:String(item.id)},item.name)))]),
          h('button',{disabled:busy.value||!legacyDepartment.value},'确认补充部门'),
        ]),
      ]):null,
      h('div',{class:'screening-toolbar'},[
        h('label',['报名部门',h('select',{value:department.value,disabled:busy.value,onChange:event=>{department.value=event.target.value}},departments.value.map(([id,name])=>h('option',{value:id},name)))]),
        h('button',{type:'button',onClick:()=>emit('configure')},'查看 / 配置审阅要求'),
        h('a',{href:'#/recruitment/interviews'},'人员录用 →'),
      ]),
      h('details',{class:'screening-requirements-summary'},[h('summary',requirements.value?'当前部门审阅要求':'当前部门尚未配置审阅要求'),h('p',{class:'preserve-lines'},requirements.value||'暂无要求')]),
      h('div',{class:'screening-list-toolbar'},[
      h('div',{class:'screening-groups',role:'group','aria-label':'简历分组'},Object.entries(labels).map(([value,label])=>h('button',{type:'button','aria-pressed':group.value===value,onClick:()=>{group.value=value}},label+' · '+departmentRows.value.filter(item=>effective(item)===value).length))),
        controls.controls('搜索候选人姓名'),
      ]),
      h('div',{class:'screening-batch-actions'},[
        h('span','已选 '+selected.value.length+' / 10 人'),
        h('button',{type:'button',disabled:busy.value||!selected.value.length,onClick:()=>{selected.value=[]}},'清空选择'),
        h('button',{type:'button',class:'primary',disabled:busy.value||!selected.value.length||!props.configured,onClick:generate},busy.value?'正在处理…':'AI生成三类建议'),
      ]),
      h('div',{class:'compact-details compact-table-panel screening-records'},[
        h('table',[h('thead',h('tr',['选择','候选人','AI建议与依据','人工审查','操作'].map(label=>h('th',label)))),
          h('tbody',controls.rows.value.map(item=>h('tr',{key:item.applicationId},[
            h('td',h('input',{type:'checkbox','aria-label':'选择 '+item.name,disabled:busy.value||!['applied','interviewed'].includes(item.status),checked:selected.value.includes(item.applicationId),onChange:event=>{
              if(event.target.checked&&selected.value.length>=10){error.value='每次最多选择10人';return}
              selected.value=event.target.checked?[...new Set([...selected.value,item.applicationId])]:selected.value.filter(id=>id!==item.applicationId)
            }})),h('td',item.name),
            h('td',[h('span',{class:['screening-status',item.stale?'pending':item.aiStatus||'pending']},item.stale?'需重新对照':labels[item.aiStatus]||'尚未生成'),assessmentView(item)]),
            h('td',[h('strong',labels[item.humanStatus]||'未确认'),h('small',item.humanStatus?' · '+(item.reviewerName||'审核人'):'')]),
            h('td',h('button',{type:'button',disabled:busy.value,onClick:()=>open(item)},['applied','interviewed'].includes(item.status)?'证据与人工审查':'查看证据')),
          ]))),
        ]),!controls.filtered.value.length?h('p',{class:'empty-state'},'暂无符合筛选的'+labels[group.value]+'简历'):null,
      ]),
      controls.pagination(),
      !departments.value.length?h('p',{role:'status'},'暂无已选择报名部门的候选人'):null,
      h(ElDialog,{modelValue:Boolean(current.value),'onUpdate:modelValue':value=>{if(!value&&!busy.value)current.value=null},title:current.value?.name+' · '+current.value?.departmentName,
        width:'min(1100px,96vw)',top:'4vh',class:'screening-detail-dialog',closeOnClickModal:false,closeOnPressEscape:!busy.value,showClose:!busy.value},{default:()=>current.value?[
        dialogError.value?h('p',{role:'alert'},dialogError.value):null,
        h('div',{class:'screening-review-columns'},[
          h('section',{class:'screening-materials'},[
            h('h3','简历原文与当前要求'),extraction.value?.warning?h('p',{role:'status'},extraction.value.warning):null,
            h('h4','部门要求'),h('p',{class:'preserve-lines'},extraction.value?.requirements?.find(item=>item.id===current.value.departmentId)?.requirements||'尚未设置'),
            h('h4','原文与报名资料'),...materialParts().map((part,index)=>h('article',{key:index,ref:element=>{sourceNodes[index]=element}},[h('strong',part.source),h('p',{class:'preserve-lines'},highlightedText(part,index))])),
            !extraction.value?h('p','正在读取原文…'):null,
            props.applications?.find(item=>item.id===current.value.applicationId)?.attachment_id?previewButton('简历原件','/api/attachments/'+props.applications.find(item=>item.id===current.value.applicationId).attachment_id+'?preview=true'):null,
          ]),
          h('section',{class:'screening-evidence'},[
            h('h3','AI建议：'+(labels[current.value.aiStatus]||'尚未生成')),assessmentView(current.value),current.value.stale?h('p',{role:'alert'},'规则或材料已变化，以下AI证据已过期，请重新核实'):null,
            h('p',current.value.aiNote||'可先查看原件，填写人工核实依据。'),
            ...current.value.evidence.map(check=>h('article',[
              h('span',{class:['screening-requirement-kind',check.kind||'required']},check.kind==='preferred'?'优先项':'必备项'),h('strong',check.requirementText||check.requirement),
              h('span',{class:'screening-evidence-outcome'},outcomes[check.outcome]+' · '+(traceLabels[check.traceStatus]||'历史证据待重新核实')),
              check.quote?h('blockquote',[h('p',check.quote),h('small',check.source+(check.location?.method==='ocr'?' · OCR，须核对原件':''))]):h('p','未见可核对的原文证据'),h('p',check.reason),
              check.traceStatus==='verified'?h('button',{type:'button',disabled:current.value.stale||!extraction.value,onClick:()=>locateEvidence(check)},'回溯原文'):null,
            ])),
          ]),
        ]),
      ]:[],footer:()=>current.value&&['applied','interviewed'].includes(current.value.status)?h('form',{class:'screening-human-form',onSubmit:event=>{event.preventDefault();confirm()}},[
        h('label',['人工结论',h('select',{value:decision.value,disabled:busy.value,onChange:event=>{decision.value=event.target.value}},Object.entries(labels).map(([value,label])=>h('option',{value},label)))]),
        h('label',['人工审查依据',h('textarea',{required:true,maxlength:3000,value:note.value,disabled:busy.value,onInput:event=>{note.value=event.target.value},placeholder:'填写核对的经历、作品或面试补充证据'})]),
        h('button',{class:'primary',disabled:busy.value||!extraction.value||!note.value.trim()},decision.value==='qualified'?'确认人工合格并放行':'保存人工'+labels[decision.value]),
      ]):null}),
    ])
  },
}
