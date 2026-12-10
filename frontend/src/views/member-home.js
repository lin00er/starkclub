import {h,ref} from 'vue'
import {api} from '../api/index.js'
import {clubApiUrl} from '../club-scope.js'
import {onPageRefresh} from '../components/page-refresh.js'
import {encodeAttachment} from '../attachment.js'
import {previewButton} from '../components/file-preview.js'
import ReviewerSelect from '../components/reviewer-select.js'

const taskLabels={pending:'待接收',doing:'进行中',review:'待验收',done:'已完成',rejected:'需补交'}
const approvalLabels={pending:'待审核',approved:'已批准',rejected:'已退回',paid:'已付款',returned:'已归还'}
const tabs=[['tasks','本人任务'],['activities','活动与签到'],['documents','共享资料'],['loans','物资借还'],['expenses','报销申请']]
const time=value=>new Date(value*1000).toLocaleString('zh-CN')

export default {
  props:{account:Object},
  setup(props){
    const tab=ref('tasks'),busy=ref(false),error=ref(''),notice=ref('')
    const records=ref({tasks:[],activities:[],documents:[],inventory:[],loans:[],returns:[],expenses:[]})
    const inventoryQuery=ref(''),documentQuery=ref(''),taskFilter=ref('active')
    const datasets={tasks:'/tasks',activities:'/activities',documents:'/documents',inventory:'/inventory',loans:'/loans',returns:'/loan-returns',expenses:'/reimbursements'}
    async function refresh(){
      const entries=Object.entries(datasets),results=await Promise.allSettled(entries.map(([,path])=>api(path)))
      const failed=[]
      results.forEach((result,index)=>{const key=entries[index][0];if(result.status==='fulfilled')records.value[key]=result.value;else failed.push(result.reason.message)})
      if(failed.length)error.value=[...new Set(failed)].join('；')
    }
    async function run(action){if(busy.value)return;busy.value=true;error.value=notice.value='';try{await action()}catch(failure){error.value=failure.message}finally{busy.value=false}}
    onPageRefresh(()=>run(refresh))
    async function files(values,name='attachments',required=false){
      const chosen=values.getAll(name).filter(file=>file?.size)
      if(required&&!chosen.length)throw new Error('请选择凭证文件')
      if(chosen.length>5||chosen.some(file=>file.size>3*1024*1024)||chosen.reduce((sum,file)=>sum+file.size,0)>10*1024*1024)throw new Error('附件最多5个，每个3 MB，总计10 MB')
      return Promise.all(chosen.map(encodeAttachment))
    }
    function submit(event,action){event.preventDefault();const form=event.currentTarget,values=new FormData(form);run(async()=>{await action(values);form.reset();notice.value='提交成功';await refresh()})}
    const input=(label,name,type='text',extra={})=>h('label',[label,h('input',{name,type,required:true,...extra})])
    const attachment=(label='凭证附件（选填，最多5个）',required=false)=>input(label,'attachments','file',{required,multiple:true,accept:'.pdf,.png,.jpg,.jpeg,.txt,.docx,.xlsx'})
    const empty=text=>h('p',{class:'member-empty'},text)
    const fileLinks=(items,path)=>(items||[]).map(file=>h('span',{key:file.id},[previewButton(file.name,clubApiUrl('/api/'+path+'/'+file.id+'?preview=true')),h('a',{href:clubApiUrl('/api/'+path+'/'+file.id),download:''},'下载')]))
    const table=(headers,rows)=>h('div',{class:'member-table-scroll'},h('table',[h('thead',h('tr',headers.map(label=>h('th',label)))),h('tbody',rows)]))
    return()=>h('section',{class:'member-home'},[
      h('div',{class:'member-welcome'},[h('div',[h('h2','你好，'+(props.account?.displayName||'同学')),h('p','在这里处理本人的任务、申请和日常协作。')]),h('span',{class:'member-identity'},'普通成员')]),
      h('nav',{class:'member-home-tabs','aria-label':'成员基础事务'},tabs.map(([key,label])=>h('button',{type:'button','aria-pressed':tab.value===key,onClick:()=>{tab.value=key}},label))),
      error.value?h('p',{role:'alert'},error.value):null,notice.value?h('p',{role:'status'},notice.value):null,
      h('div',{class:'member-home-body'},[
        h('section',{hidden:tab.value!=='tasks','aria-label':'本人任务'},[
          h('div',{class:'member-filter'},[h('h3','我的任务'),h('select',{'aria-label':'任务范围',value:taskFilter.value,onChange:event=>{taskFilter.value=event.target.value}},[h('option',{value:'active'},'待处理任务'),h('option',{value:'all'},'全部任务')])]),
          ...records.value.tasks.filter(task=>taskFilter.value==='all'||['pending','doing','rejected'].includes(task.status)).map(task=>h('article',{key:task.id,class:'member-item'},[
            h('header',[h('h3',task.title),h('span',taskLabels[task.status]||task.status)]),h('p',task.requirements),h('small','截止：'+time(task.deadline)),
            task.submission?h('p','交付说明：'+task.submission):null,task.review_note?h('p','验收意见：'+task.review_note):null,
            task.attachment_id?previewButton('任务附件',clubApiUrl('/api/attachments/'+task.attachment_id+'?preview=true')):null,
            task.status==='pending'?h('button',{class:'primary',disabled:busy.value,onClick:()=>run(async()=>{await api('/tasks/'+task.id+'/status','PUT',{status:'doing'});notice.value='已接收任务';await refresh()})},'接收任务'):null,
            ['doing','rejected'].includes(task.status)?h('form',{onSubmit:event=>submit(event,async values=>{const chosen=await files(values);if(chosen.length>1)throw new Error('任务附件限1个');await api('/tasks/'+task.id+'/status','PUT',{status:'review',text:values.get('text'),attachment:chosen[0]||null})})},[
              h('label',['交付说明',h('textarea',{name:'text',required:true,maxlength:5000,rows:3})]),attachment('任务附件（选填，限1个）'),h('button',{disabled:busy.value},'提交验收'),
            ]):null,
          ])),
          !records.value.tasks.some(task=>taskFilter.value==='all'||['pending','doing','rejected'].includes(task.status))?empty('当前没有符合条件的任务。'):null,
        ]),
        h('section',{hidden:tab.value!=='activities','aria-label':'活动与签到'},[
          h('h3','可参加的活动'),
          ...records.value.activities.map(activity=>h('article',{key:activity.id,class:'member-item'},[
            h('header',[h('h3',activity.title),h('span',activity.location)]),h('p',time(activity.start_at)+' — '+time(activity.end_at)),
            activity.plan?h('p',activity.plan):null,
          ])),!records.value.activities.length?empty('暂无已批准且对你开放的活动。'):null,
          h('article',{class:'functional-panel'},[h('h3','活动签到'),h('p','输入负责人提供的签到码，提交时将请求当前位置。'),h('form',{onSubmit:event=>submit(event,async values=>{
            if(!navigator.geolocation)throw new Error('当前浏览器不支持定位，请使用支持定位的浏览器')
            const position=await new Promise((resolve,reject)=>navigator.geolocation.getCurrentPosition(resolve,()=>reject(new Error('未能获取位置，请允许定位后重试')),{enableHighAccuracy:true,timeout:15000,maximumAge:0}))
            await api('/activities/check-ins','POST',{code:values.get('code'),latitude:position.coords.latitude,longitude:position.coords.longitude,accuracy:position.coords.accuracy})
          })},[input('签到码','code','text',{maxlength:120}),h('button',{disabled:busy.value},'定位并签到')])]),
        ]),
        h('section',{hidden:tab.value!=='documents','aria-label':'共享资料'},[
          h('div',{class:'member-filter'},[h('h3','已批准的共享资料'),h('input',{type:'search','aria-label':'搜索共享资料',placeholder:'搜索文件名或分类',value:documentQuery.value,onInput:event=>{documentQuery.value=event.target.value}})]),
          table(['文件','分类','操作'],records.value.documents.filter(item=>(item.name+' '+item.category).toLowerCase().includes(documentQuery.value.toLowerCase())).map(item=>h('tr',{key:item.id},[
            h('td',item.name),h('td',item.category),h('td',[previewButton(item.name,clubApiUrl('/api/documents/'+item.id+'/preview')),h('a',{href:clubApiUrl('/api/documents/'+item.id+'/content'),download:''},'下载')]),
          ]))),!records.value.documents.length?empty('暂无可查看的已批准公共或本部门资料。'):null,
        ]),
        h('section',{hidden:tab.value!=='loans','aria-label':'物资借还'},[
          h('article',{class:'functional-panel'},[h('h3','物资借用申请'),h('label',['搜索可用物资',h('input',{type:'search',value:inventoryQuery.value,onInput:event=>{inventoryQuery.value=event.target.value},placeholder:'按名称或存放地点搜索'})]),
            h('form',{onSubmit:event=>submit(event,async values=>{await api('/loans','POST',{resourceId:Number(values.get('resourceId')),quantity:Number(values.get('quantity')),purpose:values.get('purpose'),returnDeadline:Math.floor(new Date(values.get('returnDeadline')).getTime()/1000),reviewerId:Number(values.get('reviewerId')),attachments:await files(values)})})},[
              h('label',['物资',h('select',{name:'resourceId',required:true},[h('option',{value:''},'请选择可用物资'),...records.value.inventory.filter(item=>item.available>0&&(item.name+' '+item.location).toLowerCase().includes(inventoryQuery.value.toLowerCase())).map(item=>h('option',{value:item.id},item.name+' · 可用'+item.available+' · '+(item.location||'未填写地点')))])]),
              input('借用数量','quantity','number',{min:1,max:100000,step:1}),input('借用用途','purpose','text',{maxlength:1000}),input('预计归还时间','returnDeadline','datetime-local'),attachment(),h(ReviewerSelect,{kind:'loans'}),h('button',{disabled:busy.value},'提交借用申请'),
            ]),
          ]),
          h('h3','本人的借用记录'),
          ...records.value.loans.map(loan=>h('article',{key:loan.id,class:'member-item'},[
            h('header',[h('h3',loan.resource_name+' × '+loan.quantity),h('span',approvalLabels[loan.status]||loan.status)]),h('p',loan.purpose),...fileLinks(loan.files,'loan-files'),
            loan.return_pending?h('p','归还申请正在审核中'):null,
            loan.can_return?h('details',[h('summary','提交归还申请'),h('form',{onSubmit:event=>submit(event,async values=>{await api('/loan-return-submissions','POST',{loanIds:[loan.id],note:values.get('note'),reviewerId:Number(values.get('reviewerId')),attachments:await files(values,'attachments',true)})})},[
              h('label',['归还说明',h('textarea',{name:'note',required:true,maxlength:2000})]),attachment('归还凭证（必填）',true),h(ReviewerSelect,{kind:'returns',departmentId:loan.department_id}),h('button',{disabled:busy.value},'提交归还申请'),
            ])]):null,
          ])),!records.value.loans.length?empty('暂无本人借用记录。'):null,
          h('h3','本人的归还记录'),...records.value.returns.map(item=>h('article',{key:item.id,class:'member-item'},[h('header',[h('h3',item.resource_name),h('span',approvalLabels[item.status]||item.status)]),h('p',item.note),item.review_note?h('p','审核意见：'+item.review_note):null,...fileLinks(item.files,'loan-return-files')])),
        ]),
        h('section',{hidden:tab.value!=='expenses','aria-label':'报销申请'},[
          h('article',{class:'functional-panel'},[h('h3','提交报销申请'),h('form',{onSubmit:event=>submit(event,async values=>{
            const amount=Number(values.get('amount')),amountCents=Math.round(amount*100)
            if(!Number.isFinite(amount)||amountCents<=0)throw new Error('请填写有效报销金额')
            await api('/reimbursements','POST',{purpose:values.get('purpose'),amountCents,activityId:values.get('activityId')?Number(values.get('activityId')):null,expenseStartDate:values.get('expenseStartDate'),expenseEndDate:values.get('expenseEndDate'),reviewerId:Number(values.get('reviewerId')),attachments:await files(values,'attachments',true)})
          })},[
            input('报销事由','purpose','text',{maxlength:1000}),input('金额（元）','amount','number',{min:.01,max:1000000,step:.01}),
            input('事务开始日期','expenseStartDate','date'),input('事务结束日期','expenseEndDate','date'),
            h('label',['关联活动（选填）',h('select',{name:'activityId'},[h('option',{value:''},'不关联活动'),...records.value.activities.map(activity=>h('option',{value:activity.id},activity.title))])]),
            attachment('报销凭证（必填）',true),h(ReviewerSelect,{kind:'expenses'}),h('button',{disabled:busy.value},'提交报销申请'),
          ])]),
          h('h3','本人的报销记录'),
          ...records.value.expenses.map(item=>h('article',{key:item.id,class:'member-item'},[h('header',[h('h3',item.purpose),h('span',approvalLabels[item.status]||item.status)]),h('p',(item.amount_cents/100).toFixed(2)+' 元 · '+(item.reference_no||'历史单号 '+item.id)),item.review_note?h('p','审核意见：'+item.review_note):null,...fileLinks(item.files,'reimbursement-files'),item.attachment_id?previewButton('报销凭证',clubApiUrl('/api/attachments/'+item.attachment_id+'?preview=true')):null])),
          !records.value.expenses.length?empty('暂无本人报销记录。'):null,
        ]),
      ]),
    ])
  },
}
