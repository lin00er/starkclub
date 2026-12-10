import {h,ref} from 'vue'
import {RouterLink,useRoute,useRouter} from 'vue-router'
import {api} from '../api/index.js'
import {useSession} from '../store/session.js'
import {currentClubCode,clubPageUrl} from '../club-scope.js'
import {authIntro} from '../components/auth-intro.js'

export default {
  setup(){
    const session=useSession(),route=useRoute(),router=useRouter()
    const username=ref(''),password=ref(''),showPassword=ref(false)
    const recovery=ref(false),recoveryError=ref(''),recoveryNotice=ref(''),recovering=ref(false)
    async function submit(event){
      event.preventDefault()
      if(await session.login(username.value,password.value)){
        password.value=''
        if(session.account?.platformOnly&&currentClubCode()){window.location.assign(clubPageUrl('/','','/clubs'));return}
        const next=route.query.next
        await router.replace(session.account?.platformOnly?{name:'my-clubs'}:typeof next==='string'&&/^\/(?!\/)/.test(next)?next:'/')
      }
    }
    return()=>h('main',{class:'login-layout'},[
      authIntro(),
      h('section',{class:'login-panel'},[
        h('div',{class:'auth-panel-heading'},[h('span',{class:'auth-kicker'},'GOOD TO SEE YOU AGAIN'),h('h2','登录'),h('p',{class:'auth-subtitle'},'欢迎回来，继续你们的社团故事。')]),
        currentClubCode()?h('div',{class:'auth-club-hint'},['当前社团 · ',h('strong',currentClubCode())]):null,
        !recovery.value?h('form',{onSubmit:submit},[
          h('label',['账号',h('input',{required:true,autocomplete:'username',maxlength:80,value:username.value,placeholder:'输入你的账号',onInput:event=>{username.value=event.target.value}})]),
          h('label',['密码',h('div',{class:'auth-password'},[
            h('input',{type:showPassword.value?'text':'password',required:true,autocomplete:'current-password',maxlength:256,value:password.value,placeholder:'输入你的密码',onInput:event=>{password.value=event.target.value}}),
            h('button',{type:'button',class:'password-reveal','aria-label':showPassword.value?'隐藏密码':'显示密码','aria-pressed':showPassword.value,onClick:()=>{showPassword.value=!showPassword.value}},[
              h('svg',{viewBox:'0 0 24 24',width:19,height:19,fill:'none',stroke:'currentColor','stroke-width':1.6,'aria-hidden':'true'},[h('path',{d:'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z'}),h('circle',{cx:12,cy:12,r:3}),showPassword.value?h('path',{d:'m3 3 18 18'}):null]),
            ]),
          ])]),
          h('div',{class:'auth-form-options'},[h('span','热爱与协作，都在这里'),h('button',{type:'button',disabled:session.busy,onClick:()=>{recovery.value=true;password.value=''}},'忘记密码？')]),
          h('button',{type:'submit',class:'primary auth-submit',disabled:session.busy},[session.busy?'正在登录…':'登录',h('span',{'aria-hidden':'true'},'↗')]),
          session.error?h('p',{role:'alert',class:'auth-feedback'},session.error):null,
          !session.ready?h('button',{type:'button',disabled:session.busy,onClick:async()=>{await session.restore();if(session.account)await router.replace('/')}},'重试连接'):null,
        ]):h('form',{onSubmit:async event=>{
          event.preventDefault();if(recovering.value)return
          const form=event.currentTarget,values=Object.fromEntries(new FormData(form));recoveryError.value=recoveryNotice.value='';recovering.value=true
          try{const result=await api('/account-recoveries/reset-code','POST',values);recoveryNotice.value=result.message+'，账号：'+result.username;form.reset()}catch(error){recoveryError.value=error.message}finally{recovering.value=false}
        }},[
          h('h3','找回密码'),h('p',{class:'auth-recovery-note'},'已绑定微信的社团账号：打开小程序，使用“微信验证并找回密码”。未绑定的社团账号：联系社长核验身份，获取一次性重置码。新注册的个人账号暂不支持自助找回。'),
          h('label',['一次性重置码',h('input',{name:'resetCode',required:true,maxlength:128,autocomplete:'off'})]),
          h('label',['新密码（8～128位）',h('input',{name:'newPassword',type:'password',required:true,minlength:8,maxlength:128,autocomplete:'new-password'})]),
          h('label',['再次输入新密码',h('input',{name:'confirmPassword',type:'password',required:true,minlength:8,maxlength:128,autocomplete:'new-password'})]),
          h('button',{class:'primary auth-submit',disabled:recovering.value},'重设密码'),
          recoveryError.value?h('p',{role:'alert'},recoveryError.value):null,recoveryNotice.value?h('p',{role:'status'},recoveryNotice.value):null,
          h('button',{type:'button',class:'auth-back',disabled:recovering.value,onClick:()=>{recovery.value=false;password.value=''}},'← 返回登录'),
        ]),
        h('div',{class:'auth-divider'},h('span','下一段故事，从相遇开始')),
        h('p',{class:'auth-switch'},['还没有账号？',h(RouterLink,{to:'/register'},()=> '注册账号 →')]),
        currentClubCode()?h('a',{class:'auth-other-account',href:clubPageUrl('/','','/login')},'返回个人登录 / 选择其他社团'):null,
        h('p',{class:'auth-panel-footer'},'STACKCLUB 社栈 · 让每一次协作留下记录'),
      ]),
    ])
  },
}
