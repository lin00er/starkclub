import {h, ref} from 'vue'
import {useRouter, RouterLink} from 'vue-router'
import {platformApi} from '../api/index.js'
import {useSession} from '../store/session.js'
import {authIntro} from '../components/auth-intro.js'
import {currentClubCode,clubPageUrl} from '../club-scope.js'

export default {
  setup() {
    const router=useRouter(), session=useSession(), busy=ref(false), error=ref('')
    async function submit(event) {
      event.preventDefault()
      if(busy.value)return
      const form=event.currentTarget, values=Object.fromEntries(new FormData(form))
      error.value=''
      if(values.password!==values.confirmPassword){error.value='两次密码不一致';return}
      busy.value=true
      try {
        session.account=await platformApi('/registrations','POST',values)
        session.ready=true
        form.reset()
        if(currentClubCode()){window.location.assign(clubPageUrl('/','','/clubs'));return}
        await router.replace({name:'my-clubs'})
      }catch(failure){error.value=failure.message}finally{busy.value=false}
    }
    const field=(label,name,type='text',extra={})=>h('label',[label,h('input',{name,type,required:true,...extra})])
    return()=>h('main',{class:'login-layout auth-register'},[
      authIntro(true),
      h('section',{class:'login-panel'},[
        h('div',{class:'auth-panel-heading'},[h('p',{class:'auth-kicker'},'WELCOME TO STACKCLUB'),h('h2','注册账号'),h('p',{class:'auth-subtitle'},'先拥有一个账号，再开启你的社团故事。')]),
        h('form',{onSubmit:submit},[
          field('姓名','displayName','text',{maxlength:80,autocomplete:'name',placeholder:'社团里的伙伴该如何称呼你'}),
          field('账号','username','text',{minlength:3,maxlength:80,pattern:'[A-Za-z0-9_.\\-]{3,80}',autocomplete:'username',placeholder:'3～80位字母、数字或 _ - .'}),
          field('密码','password','password',{minlength:8,maxlength:128,autocomplete:'new-password',placeholder:'设置8～128位密码'}),
          field('确认密码','confirmPassword','password',{minlength:8,maxlength:128,autocomplete:'new-password',placeholder:'再次输入密码'}),
          error.value?h('p',{role:'alert',class:'auth-feedback'},error.value):null,
          h('button',{class:'primary auth-submit',disabled:busy.value},busy.value?'正在注册…':'注册，开启社团之旅 →'),
        ]),
        h('p',{class:'auth-switch'},['已有账号？',h(RouterLink,{to:{name:'login'}},()=> '返回登录')]),
      ]),
    ])
  },
}
