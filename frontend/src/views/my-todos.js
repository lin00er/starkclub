import{h,ref}from'vue'
import{hasFeature}from'../components/feature-access.js'
import{api}from'../api/index.js'
import{onPageRefresh}from'../components/page-refresh.js'
import{statusBadge}from'../components/status-badge.js'
import{useListControls}from'../components/list-controls.js'
import{previewButton}from'../components/file-preview.js'

const labels={pending:'待处理',approved:'已通过',rejected:'已退回',returned:'已归还',paid:'已登记付款',doing:'进行中',review:'待验收',done:'已完成'}
export default{
  props:{account:Object},
  setup(props){
    const data=ref(null),error=ref(''),busy=ref(false),tab=ref('tasks')
    const sections=[['tasks','我接受的任务'],['activities','我相关的活动'],['loans','我的借用申请'],['returns','我的归还申请'],['disposals','我的废弃申请'],['documents','我的文档'],['expenses','我的报销'],['reviewHistory','我的审核记录']]
    const controls=useListControls(()=>data.value?.[tab.value]||[],item=>[item.title,item.review_note,item.reference_no].join(' '),[
      {key:'status',label:'状态',value:item=>item.status,options:()=>Object.entries(labels)}
    ])
    async function refresh(){if(busy.value)return;busy.value=true;error.value='';try{data.value=await api('/my-todos')}catch(failure){error.value=failure.message}finally{busy.value=false}}
    onPageRefresh(refresh)
    return()=>h('section',{class:'compact-dashboard compact-todos'},[
      h('div',{class:'section-heading'},[h('div',[h('h2','我的待办'),null,]),null]),
      error.value?h('p',{role:'alert'},error.value):null,
      data.value?[
        h('dl',{class:'metrics'},[['待处理审核',data.value.pendingReviews.length],['未完成任务',data.value.tasks.filter(item=>item.status!=='done').length],['待审申请',data.value.loans.concat(data.value.returns,data.value.disposals,data.value.expenses,data.value.documents).filter(item=>item.status==='pending').length],['相关活动',data.value.activities.length]].map(([label,count])=>h('div',{class:'metric'},[h('dt',label),h('dd',count)]))),
        h('section',{class:'todo-pending-panel'},[h('h2','需要我审核'),data.value.pendingReviews.length?h('div',{class:'table-scroll'},h('table',[
          h('thead',h('tr',['类型','事项','操作'].map(title=>h('th',{scope:'col'},title)))),h('tbody',data.value.pendingReviews.map(item=>h('tr',{key:item.kind+item.id},[h('td',item.kind),h('td',{class:'todo-row-title',title:item.title},item.title),h('td',h('a',{href:'#'+item.path},'前往处理'))]))),
        ])):h('p','当前没有需要你审核的记录。')]),
        h('nav',{class:'approval-tabs'},sections.map(([key,label])=>h('button',{'aria-pressed':tab.value===key,onClick:()=>{tab.value=key;controls.reset()}},label+'（'+data.value[key].length+'）'))),
        controls.controls('搜索标题、申请事由、单号或审核意见'),
        h('div',{class:'table-scroll todo-table compact-details'},h('table',[
          h('thead',h('tr',['事项','状态','时间 / 数量 / 金额','单号 / 审核意见','操作'].map(title=>h('th',{scope:'col'},title)))),
          h('tbody',controls.rows.value.map(item=>h('tr',{key:(item.kind||'')+item.id},[
            h('td',{class:'todo-row-title',title:item.title},[item.title,item.deleted_at?h('small','已删除，历史记录保留'):null]),
            h('td',statusBadge(item.status,labels[item.status]||item.status)),
            h('td',item.deadline?new Date(item.deadline*1000).toLocaleString():item.start_at?new Date(item.start_at*1000).toLocaleString()+' · '+item.location:item.amount_cents?'¥'+(item.amount_cents/100).toFixed(2):item.quantity?'数量 '+item.quantity:'—'),
            h('td',{class:'todo-row-title',title:item.review_note},[item.reference_no||'—',item.review_note?h('small',item.review_note):null]),
            h('td',[
              tab.value==='documents'&&!item.deleted_at&&hasFeature(props.account,'documents.read',true)?previewButton(item.title,'/api/documents/'+item.id+'/preview'):null,
              tab.value==='tasks'?h('a',{href:'#/tasks?id='+item.id},'查看任务'):null,
              tab.value==='activities'?h('a',{href:'#/activities/details?id='+item.id},'查看活动'):null,
              tab.value==='expenses'?h('a',{href:'#/reimbursements/history?id='+item.id},'查看报销'):null,
            ]),
          ]))),
        ])),controls.pagination(),!controls.rows.value.length?h('p',{class:'empty'},'暂无符合条件的记录'):null,
      ]:h('p','正在加载…'),
    ])
  }
}
