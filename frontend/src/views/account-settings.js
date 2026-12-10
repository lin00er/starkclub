import {h,ref,onMounted,onBeforeUnmount,onDeactivated} from 'vue'
import {useRouter} from 'vue-router'
import {api} from '../api/index.js'
import {useSession} from '../store/session.js'
import {onPageRefresh} from '../components/page-refresh.js'
import {protectCredentialBatch,confirmCredentialLoss} from '../store/credentials.js'
import {submissionFeedback} from '../components/submission-feedback.js'

export default{
  props:{account:Object},
  setup(props){
    const router=useRouter(),session=useSession(),info=ref({}),targets=ref([]),department=ref(''),reset=ref(null),saved=ref(false),busy=ref(false),error=ref(''),notice=ref(''),action=ref('')
    let release,root
    function beforeUnload(event){if(busy.value||reset.value&&!saved.value){event.preventDefault();event.returnValue=''}}
    onDeactivated(()=>root?.querySelectorAll('input[type=password]').forEach(input=>{input.value=''}))
    onMounted(()=>{window.addEventListener('beforeunload',beforeUnload);release=protectCredentialBatch({pageName:'account-settings',pending:()=>Boolean(reset.value&&!saved.value),busy:()=>busy.value,warning:'此一次性重置码尚未确认保存，关闭页面后无法再次查看。确认继续？'})})
    onBeforeUnmount(()=>{release?.();window.removeEventListener('beforeunload',beforeUnload)})
    async function run(fn){if(busy.value)return;busy.value=true;error.value=notice.value='';try{await fn()}catch(failure){error.value=failure.message}finally{busy.value=false}}
    async function refresh(){info.value=await api('/account-settings');if(props.account.role==='president')targets.value=await api('/account-reset-targets')}
    onPageRefresh(()=>run(refresh))
    const input=(label,name,type='text',extra={})=>h('label',[label,h('input',{name,type,required:true,autocomplete:type==='password'?'new-password':'off',...extra})])
    return()=>h('section',{class:'account-settings',ref:element=>{root=element}},[
      h('h2','账号设置'),h('p','当前账号：'+(info.value.username||'尚未开通密码账号')+' · '+(info.value.platformAccount?'平台个人账号，修改会影响你加入的所有社团':info.value.wechatBound?'已绑定微信，可在小程序找回':'未绑定微信，忘记密码请联系社长核验重置')),
      h('div',{class:'account-settings-grid'},[
        h('article',{class:'functional-panel'},[h('h3','修改账号名'),h('p','支持3～80位字母、数字、下划线、横线和点。修改后需重新登录。'),h('form',{onSubmit:event=>{
          event.preventDefault();const form=event.currentTarget,values=Object.fromEntries(new FormData(form));if(!confirmCredentialLoss())return
          action.value='username';run(async()=>{await api('/account-settings','PUT',values);form.reset();session.expire();session.error='账号设置已更新，请使用新凭据重新登录';await router.replace({name:'login'})})
        }},[input('新账号名','username','text',{minlength:3,maxlength:80}),input('当前密码','currentPassword','password',{autocomplete:'current-password',maxlength:256}),h('button',{class:'primary',disabled:busy.value||!info.value.username},'保存账号名'),action.value==='username'?submissionFeedback(notice.value,error.value,busy.value):null])]),
        h('article',{class:'functional-panel'},[h('h3','修改密码'),h('p','新密码8～128位。保存后所有设备需重新登录。'),h('form',{onSubmit:event=>{
          event.preventDefault();const form=event.currentTarget,values=Object.fromEntries(new FormData(form));if(values.newPassword!==values.confirmPassword){action.value='password';error.value='两次新密码不一致';return}if(!confirmCredentialLoss())return
          action.value='password';run(async()=>{await api('/account-settings','PUT',values);form.reset();session.expire();session.error='账号设置已更新，请使用新凭据重新登录';await router.replace({name:'login'})})
        }},[input('当前密码','currentPassword','password',{autocomplete:'current-password',maxlength:256}),input('新密码','newPassword','password',{minlength:8,maxlength:128}),input('再次输入新密码','confirmPassword','password',{minlength:8,maxlength:128}),h('button',{class:'primary',disabled:busy.value||!info.value.username},'保存新密码'),action.value==='password'?submissionFeedback(notice.value,error.value,busy.value):null])]),
      ]),
      props.account.role==='president'?h('article',{class:'functional-panel'},[h('h3','为成员签发找回码'),h('p','核验成员身份后签发15分钟有效的一次性重置码；旧会话立即失效。社长本人可通过已绑定微信找回。'),
        h('form',{onSubmit:event=>{event.preventDefault();const form=event.currentTarget,values=Object.fromEntries(new FormData(form));if(reset.value&&!saved.value){error.value='请先保存当前重置码';return}const target=targets.value.find(item=>item.id===Number(values.memberId));if(!window.confirm('确认已核验「'+target.display_name+'」身份，并撤销其所有设备会话以签发重置码？'))return;action.value='reset';run(async()=>{reset.value=await api('/account-reset-codes','POST',{...values,memberId:Number(values.memberId),confirmed:true});saved.value=false;form.reset();notice.value=reset.value.message})}},[
          h('label',['按部门查找',h('select',{value:department.value,onChange:event=>{department.value=event.target.value}},[h('option',{value:''},'全部部门'),...[...new Map(targets.value.map(item=>[String(item.department_id??'none'),item.department_name||'未分配部门'])).entries()].map(([id,name])=>h('option',{value:id},name))])]),
          h('label',['成员',h('select',{name:'memberId',required:true},[h('option',{value:''},'请选择成员'),...targets.value.filter(item=>!department.value||String(item.department_id??'none')===department.value).map(item=>h('option',{value:item.id},item.display_name+' · '+(item.department_name||'未分配部门')))])]),
          input('重置原因','reason','text',{maxlength:1000}),input('社长当前密码','currentPassword','password',{autocomplete:'current-password',maxlength:256}),h('button',{class:'primary',disabled:busy.value||Boolean(reset.value&&!saved.value)},'核验后签发重置码'),action.value==='reset'?submissionFeedback(notice.value,error.value,busy.value):null,
        ]),reset.value?h('div',{class:'reset-code-result',role:'status'},[h('strong','一次性重置码'),h('code',reset.value.code),h('p','到期时间：'+new Date(reset.value.expiresAt*1000).toLocaleString()),h('label',[h('input',{type:'checkbox',checked:saved.value,onChange:event=>{saved.value=event.target.checked}}),'我已保存并将交给成员本人'])]):null,
      ]):null,
      !action.value?submissionFeedback(notice.value,error.value,busy.value):null,
    ])
  }
}
