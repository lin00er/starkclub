import {h} from 'vue'

// Logo、悬浮入口和聊天头像共用小书本形象。
export default {
  setup:()=>()=>h('img',{class:'assistant-mascot',src:'/brand/stackclub-mark.svg',alt:'','aria-hidden':'true'}),
}
