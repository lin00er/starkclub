import ReviewerSelect from '../components/reviewer-select.js'
import{h,ref}from'vue'
import{api}from'../api/index.js'
import{onPageRefresh}from'../components/page-refresh.js'
import{useListControls}from'../components/list-controls.js'
import{useBulkSelection}from'../components/bulk-selection.js'
import{statusBadge}from'../components/status-badge.js'
import{submissionFeedback}from'../components/submission-feedback.js'
import{useInventoryChoices}from'../components/inventory-choices.js'

const labels={pending:'待审批',approved:'已批准废弃',rejected:'已退回'}
export default{
  props:{reviewing:Boolean,account:Object},
  setup(props){
    const stock=ref([]),records=ref([]),busy=ref(false),error=ref(''),notice=ref(''),departments=ref([])
    const selection=useBulkSelection()
    const resource=ref(''),choices=useInventoryChoices(()=>stock.value,{searchable:false})
    const controls=useListControls(()=>records.value,item=>[item.resource_name,item.display_name,item.department_name,item.reason].join(' '),[
      {key:'status',label:'状态',value:item=>item.status,options:()=>Object.entries(labels)}
    ])
    if(props.reviewing)controls.selected.value.status='pending'
    async function refresh(){[stock.value,records.value]=await Promise.all([api('/inventory'),api('/inventory-disposal-requests')]);selection.prune(records.value.filter(item=>item.can_review))}
    async function run(action){if(busy.value)return;busy.value=true;error.value=notice.value='';try{await action()}catch(failure){error.value=failure.message}finally{busy.value=false}}
    onPageRefresh(()=>run(refresh))
    async function review(status){
      if(!selection.ids.value.length)throw new Error('请先勾选申请')
      const reason=status==='rejected'?window.prompt('请填写退回理由'):''
      if(reason===null)return
      if(!window.confirm('确认'+(status==='approved'?'批准废弃并扣减库存':'退回')+'所选 '+selection.ids.value.length+' 项申请？'))return
      const result=await api('/inventory-disposal-review-batches','POST',{ids:selection.ids.value,status,reason})
      selection.clear();await refresh();notice.value='已处理 '+result.count+' 项申请'
    }
    return()=>h('section',{class:['compact-dashboard',{'disposal-request-page':!props.reviewing}]},[
      props.reviewing ? h('h2','物资废弃审批') : null,
      error.value ? h('p',{role:'alert'},error.value) : null,
      notice.value ? h('p',{role:'status'},notice.value) : null,
      h('div', {class:props.reviewing?'compact-dashboard':'disposal-request-layout compact-details'}, [
        !props.reviewing ? h('section',{class:'disposal-editor','aria-label':'废弃申请详情'},[
h('form',{onSubmit:event=>{event.preventDefault();const element=event.currentTarget,values=new FormData(element);run(async()=>{
        await api('/inventory-disposal-requests','POST',{reviewerId:Number(values.get('reviewerId'))||null,resourceId:Number(values.get('resourceId')),quantity:Number(values.get('quantity')),reason:values.get('reason')})
        resource.value='';element.reset();await refresh();notice.value='废弃申请已提交，待审批通过后扣减库存'
      })}},[
        choices.controls('搜索待废弃物资名称或存放地点'),
        h('p',{class:'inventory-choice-count',role:'status'},'匹配 '+choices.filtered.value.length+' 种物资；已选物资保留'),
        h('label',['申请物资',h('select',{name:'resourceId',required:true,value:resource.value,onChange:event=>{resource.value=event.target.value}},[h('option',{value:''},'请选择'),...choices.options(resource.value).map(item=>h('option',{value:item.id},item.name+' · 可用 '+item.available+(item.location?' · '+item.location:'')))])]),
        h('label',['废弃数量',h('input',{name:'quantity',type:'number',required:true,min:1,max:100000,step:1})]),
        h(ReviewerSelect,{kind:'disposals'}), h('label',['损坏或废弃原因',h('textarea',{name:'reason',required:true,maxlength:1000})]),
        h('button',{class:'primary',disabled:busy.value},'提交废弃申请'),submissionFeedback(notice.value,error.value,busy.value),
      ])
        ]) : null,
        h('section',{class:'compact-dashboard disposal-records'},[
      controls.controls('搜索物资、部门、申请人、原因'),
      props.reviewing?[selection.toolbar(controls.rows.value.filter(item=>item.can_review)),
        h('div',{class:'document-actions'},[['approved','批量通过'],['rejected','批量退回']].map(([status,label])=>h('button',{disabled:busy.value||!selection.ids.value.length,onClick:()=>run(()=>review(status))},label)))]:null,
      h('div',{class:'table-scroll compact-details'},h('table',[h('thead',h('tr',(props.reviewing?['选择']:[]).concat(['物资','数量','部门/申请人','原因','状态','审核意见']).map(text=>h('th',text)))),
        h('tbody',controls.rows.value.map(item=>h('tr',{key:item.id},[
          props.reviewing?h('td',h('input',{type:'checkbox',checked:selection.ids.value.includes(item.id),disabled:!item.can_review||busy.value,onChange:event=>selection.toggle(item.id,event.target.checked)})):null,
          h('td',item.resource_name),h('td',item.quantity),h('td',(item.department_name||'未分配')+' · '+item.display_name),h('td',{class:'table-wrap'},item.reason),h('td',statusBadge(item.status,labels[item.status])),h('td',{class:'table-wrap'},item.review_note||'—'),
        ])))])),controls.pagination(),props.reviewing?submissionFeedback(notice.value,error.value,busy.value):null,
        ]),
      ]),
    ])
  }
}
