import { h, ref } from 'vue'
import { ElButton } from 'element-plus'
import { useRoute, useRouter } from 'vue-router'
import {api} from '../api/index.js'
import { useSession } from '../store/session.js'

export default {
  setup() {
    const session = useSession()
    const route = useRoute()
    const router = useRouter()
    const username = ref('')
    const password = ref('')
    const recovery=ref(false),recoveryError=ref(''),recoveryNotice=ref(''),recovering=ref(false)

    async function submit(event) {
      event.preventDefault()
      if (await session.login(username.value, password.value)) {
        password.value = ''
        const next = route.query.next
        await router.replace(typeof next === 'string' && /^\/(?!\/)/.test(next) ? next : '/')
      }
    }

    return () => h('main', { class: 'login-layout' }, [
      h('section', { class: 'login-intro' }, [
        h('div', { class: 'login-orbit', 'aria-hidden': 'true' }, [h('i'), h('i'), h('i')]),
        h('span', { class: 'brand' }, h('img',{src:'/brand/stackclub-logo.svg',alt:'StackClub 社栈',width:240,height:64})),
        h('p', {class:'login-eyebrow'}, '社团管理工作台'),
        h('h1', ['让热爱相聚，',h('br'),'让协作有序。']),
        h('p', '从一次相遇，到一起做成一件事。'),
        h('div',{class:'login-stack-art','aria-hidden':'true'},[
          h('div',{class:'login-stack-layer stack-layer-back'},[h('span','活动'),h('i'),h('i')]),
          h('div',{class:'login-stack-layer stack-layer-front'},[h('img',{src:'/brand/stackclub-mark.svg',alt:'',width:44,height:44}),h('strong','一起，把事情做好。'),h('span','成员 · 活动 · 任务 · 知识')]),
        ]),
      ]),
      h('section', { class: 'login-panel' }, [
        h('h2', '登录'),
      !recovery.value?h('form', { onSubmit: submit }, [
          h('label', ['账号', h('input', {
            required: true, autocomplete: 'username', maxlength: 80, value: username.value,
            onInput: event => { username.value = event.target.value },
          })]),
          h('label', ['密码', h('input', {
            type: 'password', required: true, autocomplete: 'current-password', maxlength: 256,
            value: password.value, onInput: event => { password.value = event.target.value },
          })]),
          h(ElButton, { nativeType: 'submit', class: 'primary', disabled: session.busy }, () => '登录'),
          session.error ? h('p', { role: 'alert' }, session.error) : null,
          !session.ready ? h('button', { type: 'button', disabled: session.busy, onClick: async () => {
            await session.restore()
            const next = route.query.next
            if (session.account) await router.replace(typeof next === 'string' && next.startsWith('/') && !next.startsWith('//') ? next : '/')
          } }, '重试连接') : null,
        ]):h('form',{onSubmit:async event=>{event.preventDefault();if(recovering.value)return;const form=event.currentTarget,values=Object.fromEntries(new FormData(form));recoveryError.value=recoveryNotice.value='';recovering.value=true;try{const result=await api('/account-recoveries/reset-code','POST',values);recoveryNotice.value=result.message+'，账号：'+result.username;form.reset()}catch(error){recoveryError.value=error.message}finally{recovering.value=false}}},[
          h('h3','找回密码'),h('p','已绑定微信：打开小程序，使用“微信验证并找回密码”。未绑定：联系社长核验身份，获取一次性重置码。'),
          h('label',['一次性重置码',h('input',{name:'resetCode',required:true,maxlength:128,autocomplete:'off'})]),
          h('label',['新密码（8～128位）',h('input',{name:'newPassword',type:'password',required:true,minlength:8,maxlength:128,autocomplete:'new-password'})]),
          h('label',['再次输入新密码',h('input',{name:'confirmPassword',type:'password',required:true,minlength:8,maxlength:128,autocomplete:'new-password'})]),
          h('button',{class:'primary',disabled:recovering.value},'重设密码'),recoveryError.value?h('p',{role:'alert'},recoveryError.value):null,recoveryNotice.value?h('p',{role:'status'},recoveryNotice.value):null,
        ]),
        h('button',{type:'button',disabled:session.busy||recovering.value,onClick:()=>{recovery.value=!recovery.value;password.value=''}},recovery.value?'返回登录':'忘记密码？'),
      ]),
    ])
  },
}
