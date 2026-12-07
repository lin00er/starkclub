import { h,ref } from 'vue'
import { api } from '../api/index.js'
import { onPageRefresh } from '../components/page-refresh.js'
import { submissionFeedback } from '../components/submission-feedback.js'

export default {
  setup(){
    const data=ref(null),error=ref(''),notice=ref(''),busy=ref(false)
    async function refresh(){data.value=await api('/wechat-notification-settings')}
    async function run(action){if(busy.value)return;busy.value=true;error.value=notice.value='';try{await action()}catch(failure){error.value=failure.message}finally{busy.value=false}}
    onPageRefresh(()=>run(refresh))
    return ()=>h('section',[
      h('h2','微信订阅提醒'),h('p','使用已认证小程序的订阅消息模板。成员须先绑定微信并主动点击小程序“订阅事务提醒”；一次授权通常只能发送一次，额度耗尽需重新订阅。站内通知持续保留。'),
      h('p','任务发布/催办/截止、审核结果、活动临近、策划批注均进入同一提醒队列。模板关键词必须与微信公众平台已选模板一致，以下字段示例不代表模板已获批。'),
      data.value?h('form',{onSubmit:event=>{event.preventDefault();const values=new FormData(event.currentTarget);run(async()=>{
        let fields
        try{fields=JSON.parse(values.get('fields'))}catch{throw new Error('模板字段映射须为有效JSON')}
        await api('/wechat-notification-settings','PUT',{appId:values.get('appId'),appSecret:values.get('appSecret'),templateId:values.get('templateId'),fields,enabled:values.has('enabled')})
        event.target.querySelector('[name=appSecret]').value='';await refresh();notice.value='微信提醒配置已保存'
      })}},[
        h('label',['小程序AppID',h('input',{name:'appId',value:data.value.appId,required:true,maxlength:80})]),
        h('label',['AppSecret（留空保留，密钥加密保存）',h('input',{name:'appSecret',type:'password',autocomplete:'new-password',placeholder:data.value.hasSecret?'已保存，留空保留':'首次请填写'})]),
        h('label',['事务提醒模板ID',h('input',{name:'templateId',value:data.value.templateId,required:true,maxlength:150})]),
        h('label',['模板关键词映射（title=标题、detail=内容、time=时间、status=状态）',h('textarea',{name:'fields',required:true,value:JSON.stringify(data.value.fields,null,2),rows:6})]),
        h('label',[h('input',{name:'enabled',type:'checkbox',checked:data.value.enabled}),'启用微信发送']),
        h('button',{disabled:busy.value},'保存微信配置'),submissionFeedback(notice.value,error.value,busy.value),
      ]):error.value?h('p',{role:'alert'},error.value):h('p','正在加载…'),
      data.value?h('section',{class:'functional-panel'},[h('h2','最近发送情况（最多100条）'),null,
        ...data.value.jobs.map(item=>h('p',{key:item.id},'#'+item.id+' · 成员'+item.member_id+' · '+({pending:'等待发送',sending:'发送中',sent:'微信已接受',skipped:'未发送',failed:'发送失败',unknown:'结果待核实'}[item.status]||item.status)+' · '+item.result_note)),
        !data.value.jobs.length?h('p','暂无发送记录。启用后新通知才会入队，不补发历史消息。'):null,
      ]):null,
    ])
  },
}
