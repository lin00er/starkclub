import {h,ref} from 'vue'
import {api} from '../api/index.js'

const labels={qualified:'合格',pending:'待判',unqualified:'不合格'}
const events={ai:'AI审阅',human:'人工复核',legacy:'旧记录快照'}
export const reviewReasons={confirmed:'核对后维持建议',supplement:'补充作品或经历',citation:'引用或提取错误',interpretation:'要求理解有误',insufficient:'证据不足，继续核实',other:'其他复核说明'}

export default{
  props:{item:Object},
  setup(props){
    const records=ref([]),cursor=ref(0),loaded=ref(false),busy=ref(false),error=ref('')
    async function load(more=false){
      if(busy.value)return
      busy.value=true;error.value=''
      try{
        const item=props.item
        const result=await api('/recruitment-screenings/'+item.applicationId+'/departments/'+item.departmentId+'/history?before='+(more?cursor.value:0))
        records.value=more?[...records.value,...result.rows]:result.rows;cursor.value=result.nextCursor;loaded.value=true
      }catch(failure){error.value=failure.message}finally{busy.value=false}
    }
    return()=>h('details',{class:'screening-history',onToggle:event=>{if(event.target.open&&!loaded.value)load()}},[
      h('summary','审阅历史'),
      h('p','历史记录仅供追溯，最终结论以当前有效人工复核为准。'),
      error.value?h('p',{role:'alert'},[error.value,h('button',{type:'button',onClick:()=>load()},'重试历史读取')]):null,
      loaded.value&&!records.value.length?h('p','暂无留存历史；旧记录将在下次审阅时保留快照。'):null,
      ...records.value.map(record=>{const saved=record.snapshot;return h('details',{key:record.id},[
        h('summary','第'+record.revision+'版 · '+events[record.type]+' · '+(record.actor||'历史操作人未留存')+' · '+record.createdAt),
        h('p',saved.material_hash===props.item.materialHash?'与当前材料及规则指纹一致':'历史材料、要求或规则版本，与当前不同'),
        saved.warning?h('p',saved.warning):null,
        h('p','AI建议：'+(labels[saved.ai_status]||'未分析')+'；人工记录：'+(labels[saved.human_status]||'未复核')),
        saved.model?h('p','模型：'+saved.model+' · 规则：'+saved.policy):null,
        h('p',{class:'preserve-lines'},'当时要求：\n'+(saved.requirements||'未留存或当时未设置')),
        saved.human_status?h('p','复核依据：'+saved.human_note+'；原因：'+(reviewReasons[saved.review_reason]||'旧记录未分类')):null,
        ...(saved.evidence||[]).map(check=>h('article',[
          h('strong',check.requirementText||check.requirement),h('p','判断理由：'+check.reason),
          check.quote?h('blockquote',check.quote+'（'+check.source+'）'):h('p','未留存可回溯引文'),
        ])),
        saved.material?h('details',[h('summary','当次发送给模型的材料及范围'),h('p',saved.material.warning||'无提取警告'),
          ...(saved.material.omitted||[]).map(part=>h('p',part.source+'：发送'+part.keptCharacters+' / 原'+part.originalCharacters+'字')),
          ...(saved.material.segments||[]).map(part=>h('article',[h('strong',part.source),h('p',{class:'preserve-lines'},part.text)])),
        ]):null,
      ])}),
      cursor.value?h('button',{type:'button',disabled:busy.value,onClick:()=>load(true)},'加载更早记录'):null,
      busy.value?h('p',{role:'status'},'正在读取历史…'):null,
    ])
  },
}
