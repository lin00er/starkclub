import {h,ref} from 'vue'
import {api} from '../api/index.js'
import {onPageRefresh} from '../components/page-refresh.js'
import ResumeScreening from '../components/resume-screening.js'
import ResumeRequirements from '../components/resume-requirements.js'

export default{
  props:{account:Object},
  setup(props){
    const applications=ref([]),configured=ref(false),busy=ref(false),error=ref('')
    const view=ref('screening'),requirementsRevision=ref(0)
    async function refresh(){
      if(busy.value)return
      busy.value=true;error.value=''
      try{
        const [rows,settings]=await Promise.all([api('/applications'),api('/recruitment-reviews/current')])
        applications.value=rows;configured.value=settings.configured;requirementsRevision.value++
      }catch(failure){error.value=failure.message}finally{busy.value=false}
    }
    onPageRefresh(refresh)
    return()=>h('section',{class:'resume-review-workspace compact-dashboard'},[
      h('nav',{class:'resume-review-tabs','aria-label':'简历审阅流程'},[['requirements','审阅要求'],['screening','AI审阅'],['human','人工审阅']].map(([value,label])=>h('button',{type:'button','aria-pressed':view.value===value,onClick:()=>{view.value=value}},label))),
      h(ResumeRequirements,{account:props.account,active:view.value==='requirements',revision:requirementsRevision.value,onSaved:refresh}),
      h(ResumeScreening,{applications:applications.value,configured:configured.value,mode:'grouping',style:view.value==='screening'?null:{display:'none'},onUpdated:refresh}),
      h(ResumeScreening,{applications:applications.value,configured:configured.value,mode:'human',style:view.value==='human'?null:{display:'none'},onUpdated:refresh}),
      error.value?h('p',{role:'alert'},error.value):null,
      !configured.value&&view.value==='screening'?h('p',{role:'status'},'请先保存聊天模型配置，再按部门要求分析简历。'):null,
    ])
  },
}
