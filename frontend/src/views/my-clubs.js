import {h,ref,onMounted} from 'vue'
import {useRouter} from 'vue-router'
import {platformApi} from '../api/index.js'
import {clubPageUrl} from '../club-scope.js'
import {useSession} from '../store/session.js'

export default {
  setup() {
    const session=useSession(),router=useRouter(),clubs=ref([]),busy=ref(false),loading=ref(true),error=ref(''),tab=ref('join')
    const roles={president:'社长',department_admin:'部长',member:'成员'}
    async function refresh(){clubs.value=await platformApi('/clubs')}
    onMounted(async()=>{try{await refresh()}catch(failure){error.value=failure.message}finally{loading.value=false}})
    async function run(action){if(busy.value)return;busy.value=true;error.value='';try{await action()}catch(failure){error.value=failure.message}finally{busy.value=false}}
    async function enter(code){await platformApi('/clubs/'+encodeURIComponent(code)+'/sessions','POST');window.location.assign(clubPageUrl('/',code,'/'))}
    function submit(event,kind){event.preventDefault();const form=event.currentTarget,values=Object.fromEntries(new FormData(form));run(async()=>{
      const club=await platformApi(kind==='create'?'/clubs':'/club-memberships','POST',values)
      form.reset();await refresh();await enter(club.code)
    })}
    return()=>h('main',{class:'club-hub'},[
      h('header',{class:'club-hub-header'},[
        h('img',{src:'/brand/stackclub-logo.svg',width:184,height:50,alt:'StackClub 社栈'}),
        h('div',[h('span','你好，'+(session.account?.displayName||session.account?.username||'同学')),h('button',{disabled:busy.value,onClick:()=>run(async()=>{await session.logout();await router.replace({name:'login'})})},'退出登录')]),
      ]),
      h('section',{class:'club-hub-welcome'},[h('p',{class:'auth-kicker'},'YOUR CLUBS, YOUR STORIES'),h('h1','我的社团'),h('p','加入熟悉的伙伴，或者从零开始创建一个属于你们的社团。')]),
      error.value?h('p',{role:'alert',class:'auth-feedback'},error.value):null,
      h('section',{class:'club-hub-grid'},[
        h('div',{class:'club-memberships'},[
          h('div',{class:'club-list-heading'},[h('h2','已加入的社团'),h('button',{disabled:busy.value||loading.value,onClick:()=>run(refresh)},'刷新')]),
          loading.value?h('p',{role:'status'},'正在加载社团…'):!clubs.value.length?h('div',{class:'club-empty'},[h('span',{'aria-hidden':'true'},'✦'),h('h3','你的下一段故事，从这里开始'),h('p','输入社长发来的邀请码加入社团，也可以创建自己的社团。')]):clubs.value.map(club=>h('article',{class:'club-card',key:club.code},[
            h('span',{class:'club-card-mark','aria-hidden':'true'},club.name.slice(0,1)),h('div',[h('h3',club.name),h('p',roles[club.role]||'成员'),h('small','社团标识：'+club.code),h('a',{class:'club-public-link',href:clubPageUrl(import.meta.env?.VITE_PUBLIC_WEB_URL||(typeof window==='undefined'?'http://localhost:5174/':window.location.protocol+'//'+window.location.hostname+':5174/'),club.code),target:'_blank',rel:'noopener noreferrer'},'公开主页 ↗')]),
            h('button',{class:'primary',disabled:busy.value,onClick:()=>run(()=>enter(club.code))},'进入社团 →'),
          ])),
        ]),
        h('aside',{class:'club-actions functional-panel'},[
          h('div',{class:'auth-tabs',role:'tablist','aria-label':'社团操作'},['join','create'].map(kind=>h('button',{role:'tab',id:'club-tab-'+kind,'aria-selected':tab.value===kind,'aria-controls':'club-form-'+kind,type:'button',disabled:busy.value,onClick:()=>{tab.value=kind;error.value=''}},kind==='join'?'邀请码加入':'创建社团'))),
          // 表单始终保留，切换操作不会清空尚未提交的内容。
          h('form',{id:'club-form-join',role:'tabpanel','aria-labelledby':'club-tab-join',hidden:tab.value!=='join',onSubmit:event=>submit(event,'join')},[
            h('h2','和伙伴会合'),h('p','向社长获取一次性入社邀请码，加入后以普通成员身份参与协作。'),
            h('label',['入社邀请码',h('input',{name:'invitation',required:true,maxlength:128,autocomplete:'off',placeholder:'粘贴社长发来的邀请码'})]),
            h('button',{class:'primary',disabled:busy.value},busy.value?'正在处理…':'加入社团 →'),
          ]),
          h('form',{id:'club-form-create',role:'tabpanel','aria-labelledby':'club-tab-create',hidden:tab.value!=='create',onSubmit:event=>submit(event,'create')},[
            h('h2','让热爱有个名字'),h('p','创建后你将成为首任社长，可以建立部门、邀请成员并管理社团事务。'),
            h('label',['社团名称',h('input',{name:'name',required:true,maxlength:80,placeholder:'例如：校园摄影社'})]),
            h('label',['社团标识',h('input',{name:'code',required:true,minlength:3,maxlength:40,pattern:'[a-z][a-z0-9\\-]{2,39}',placeholder:'例如：campus-photo'})]),
            h('small','3～40位小写字母、数字或横线，以字母开头，用于社团专属链接。'),
            h('label',['社团介绍（选填）',h('textarea',{name:'description',maxlength:2000,rows:3,placeholder:'简单介绍你们想一起做的事'})]),
            h('button',{class:'primary',disabled:busy.value},busy.value?'正在创建…':'创建社团 →'),
          ]),
        ]),
      ]),
    ])
  },
}
