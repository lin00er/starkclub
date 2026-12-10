import {h,ref} from 'vue'
import {api} from '../api/index.js'
import {onPageRefresh} from '../components/page-refresh.js'
import {protectCredentialBatch} from '../store/credentials.js'
import {onMounted,onBeforeUnmount} from 'vue'

export default {
  setup(){
    const departments=ref([]),invitations=ref([]),issued=ref(null),saved=ref(false),busy=ref(false),error=ref('')
    let release
    function beforeUnload(event){if(busy.value||issued.value&&!saved.value){event.preventDefault();event.returnValue=''}}
    onMounted(()=>{window.addEventListener('beforeunload',beforeUnload);release=protectCredentialBatch({pageName:'club-invitations',pending:()=>Boolean(issued.value&&!saved.value),busy:()=>busy.value,warning:'入社邀请码仅显示一次，请先保存后再离开。确认继续？'})})
    onBeforeUnmount(()=>{release?.();window.removeEventListener('beforeunload',beforeUnload)})
    async function run(action){if(busy.value)return;busy.value=true;error.value='';try{await action()}catch(failure){error.value=failure.message}finally{busy.value=false}}
    async function refresh(){[departments.value,invitations.value]=await Promise.all([api('/departments'),api('/club-invitations')])}
    onPageRefresh(()=>run(refresh))
    return()=>h('section',{class:'club-invitations compact-dashboard'},[
      h('article',{class:'functional-panel'},[
        h('h2','邀请成员加入'),h('p','对方先注册个人账号，再在“我的社团”输入邀请码。每个邀请码只可使用一次，加入身份为普通成员。'),
        h('form',{class:'club-invitation-form',onSubmit:event=>{event.preventDefault();if(issued.value&&!saved.value){error.value='请先保存当前邀请码';return}const values=new FormData(event.currentTarget);run(async()=>{issued.value=await api('/club-invitations','POST',{departmentId:values.get('departmentId')?Number(values.get('departmentId')):null,validHours:Number(values.get('validHours'))});saved.value=false;await refresh()})}},[
          h('label',['加入部门',h('select',{name:'departmentId'},[h('option',{value:''},'暂不分配部门'),...departments.value.map(item=>h('option',{value:item.id},item.name))])]),
          h('label',['有效期',h('select',{name:'validHours'},[h('option',{value:24},'24小时'),h('option',{value:72},'3天'),h('option',{value:168},'7天')])]),
          h('button',{class:'primary',disabled:busy.value||Boolean(issued.value&&!saved.value)},'生成一次性邀请码'),
        ]),
        issued.value?h('div',{class:'reset-code-result',role:'status'},[h('strong','请保存并私下发给受邀同学'),h('code',issued.value.code),h('p','有效至 '+new Date(issued.value.expiresAt*1000).toLocaleString('zh-CN')),h('label',[h('input',{type:'checkbox',checked:saved.value,onChange:event=>{saved.value=event.target.checked}}),'我已保存邀请码'])]):null,
      ]),
      error.value?h('p',{role:'alert'},error.value):null,
      h('article',{class:'functional-panel compact-detail-region'},[h('h2','最近的邀请'),h('table',[h('thead',h('tr',['编号','部门','到期时间','状态','操作'].map(label=>h('th',label)))),h('tbody',invitations.value.map(item=>h('tr',{key:item.id},[
        h('td',item.id),h('td',departments.value.find(department=>department.id===item.department_id)?.name||'未分配部门'),h('td',new Date(item.expires_at*1000).toLocaleString('zh-CN')),
        h('td',item.used?'已使用':item.revoked?'已撤销':item.expires_at*1000<Date.now()?'已过期':'待使用'),
        h('td',!item.used&&!item.revoked&&item.expires_at*1000>Date.now()?h('button',{disabled:busy.value,onClick:()=>run(async()=>{await api('/club-invitations/'+item.id,'DELETE');if(issued.value?.id===item.id){issued.value=null;saved.value=true}await refresh()})},'撤销'): '—'),
      ])))])]),
    ])
  },
}
