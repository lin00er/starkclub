import{h,ref}from'vue'
import{api}from'../api/index.js'
import{onPageRefresh}from'../components/page-refresh.js'
import{submissionFeedback}from'../components/submission-feedback.js'
export default{
  setup(){
    const data=ref(null),error=ref(''),notice=ref(''),busy=ref(false)
    onPageRefresh(async()=>{try{data.value=await api('/map-settings')}catch(failure){error.value=failure.message}})
    return()=>h('section',[
      h('h2','高德地图配置（仅社长）'),h('p','在高德控制台为同一应用创建两个Key：Web端(JS API) Key及其安全密钥、Web服务Key。JS Key需配置站点域名白名单；Web服务Key用于服务器地址查询。'),
      data.value?h('form',{onSubmit:async event=>{
        event.preventDefault();if(busy.value)return
        const element=event.currentTarget,values=new FormData(element);busy.value=true;error.value=notice.value=''
        try{await api('/map-settings','PUT',Object.fromEntries(values));element.querySelectorAll('input[type=password]').forEach(input=>{input.value=''});notice.value='地图配置已保存，重新打开签到管理加载地图';data.value=await api('/map-settings')}catch(failure){error.value=failure.message}finally{busy.value=false}
      }},[
        h('label',['Web端(JS API) Key',h('input',{name:'webKey',required:true,value:data.value.webKey,autocomplete:'off'})]),
        h('label',['JS API安全密钥（securityJsCode，留空保留）',h('input',{name:'securityCode',type:'password',placeholder:data.value.hasSecurityCode?'已保存':'首次必填',autocomplete:'new-password'})]),
        h('label',['Web服务Key（服务端，留空保留）',h('input',{name:'serviceKey',type:'password',placeholder:data.value.hasServiceKey?'已保存':'首次必填',autocomplete:'new-password'})]),
        h('button',{disabled:busy.value},'保存高德配置'),submissionFeedback(notice.value,error.value,busy.value),
      ]):h('p',error.value||'正在加载…'),
    ])
  }
}
