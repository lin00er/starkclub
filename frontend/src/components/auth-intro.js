import {h} from 'vue'

export function authIntro(register=false){
  return h('section',{class:'login-intro'},[
    h('div',{class:'auth-aurora','aria-hidden':'true'}),
    h('div',{class:'login-orbit','aria-hidden':'true'},[h('i'),h('i'),h('i')]),
    h('a',{href:'/',class:'brand auth-brand'},h('img',{src:'/brand/stackclub-logo.svg',alt:'StackClub 社栈',width:218,height:58})),
    h('div',{class:'auth-hero-copy'},[
      h('span',{class:'auth-live-badge'},[h('i'), '为每一份热爱，留一席之地']),
      h('h1',register?['每一种热爱，',h('br'),h('em','都值得相聚。')]:['让热爱相聚，',h('br'),h('em','让协作有序。')]),
      h('p',register?'创建自己的社团，或与熟悉的伙伴会合。':'从灵光一现的想法，到一起做成的那些事。'),
    ]),
    h('div',{class:'auth-collage','aria-hidden':'true'},[
      h('div',{class:'auth-story-card story-back'},[h('span',{class:'story-icon'},'✦'),h('span','让好想法，慢慢发生'),h('div',{class:'story-lines'},[h('i'),h('i')])]),
      h('div',{class:'auth-story-card story-main'},[
        h('div',{class:'story-card-top'},[h('span',{class:'story-tag'},'TOGETHER, WE MAKE IT'),h('span','↗')]),
        h('div',{class:'story-title'},[h('img',{src:'/brand/stackclub-mark.svg',alt:'',width:50,height:50}),h('strong','一起，把事情做好。')]),
        h('div',{class:'story-card-bottom'},[h('span',{class:'auth-avatars'},[h('i','你'),h('i','我'),h('i','TA')]),h('span','有伙伴，也有方向')]),
      ]),
      h('div',{class:'auth-story-card story-note'},[h('span','✓'),h('div',[h('strong','每一步，都算数'),h('small','计划 · 协作 · 记录')])]),
      h('span',{class:'auth-spark spark-one'},'✳'),h('span',{class:'auth-spark spark-two'},'✧'),
    ]),
    h('div',{class:'auth-intro-footer'},[h('span','A LITTLE CLUB. A LOT OF POSSIBILITIES.'),h('span','保持好奇，一起出发 ↗')]),
  ])
}
