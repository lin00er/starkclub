import { createElement as h, useEffect, useState,useRef } from 'react'
import Recruitment from './recruitment.js'
import {clubApiUrl,clubPageUrl} from './club-scope.js'

function workspaceUrl(hash='/login',keepClub=true){
  const base=import.meta.env?.VITE_WORKSPACE_URL||(typeof window==='undefined'?'http://localhost:5173/':window.location.protocol+'//'+window.location.hostname+':5173/')
  return clubPageUrl(base,keepClub?undefined:'',hash)
}

export function PhotoStory({ album, pauseMotion=false }) {
  const photos = album.photos || []
  const [index,setIndex] = useState(0), [paused,setPaused] = useState(false), [reduced,setReduced] = useState(false)
  const [hovered,setHovered] = useState(false), [focused,setFocused] = useState(false)
  useEffect(()=>{
    const media=window.matchMedia('(prefers-reduced-motion: reduce)')
    const sync=()=>setReduced(media.matches)
    sync();media.addEventListener('change',sync)
    return ()=>media.removeEventListener('change',sync)
  },[])
  useEffect(()=>{
    if(pauseMotion||paused||hovered||focused||reduced||album.style!=='carousel'||photos.length<2)return
    const timer=setInterval(()=>setIndex(value=>(value+1)%photos.length),4500)
    return ()=>clearInterval(timer)
  },[pauseMotion,paused,hovered,focused,reduced,album.style,photos.length])
  if(!photos.length)return h('p',{className:'photo-empty'},'精彩瞬间，准备与你见面。')
  const carousel=album.style==='carousel'
  const visible=carousel?[photos[index%photos.length]]:photos
  return h('div',{className:'photo-story photo-'+album.style,onMouseEnter:()=>setHovered(true),onMouseLeave:()=>setHovered(false),
    onFocusCapture:()=>setFocused(true),onBlurCapture:event=>{if(!event.currentTarget.contains(event.relatedTarget))setFocused(false)}},
    h('div',{className:'photo-track'},visible.map(photo=>h('figure',{className:'photo-card',key:photo.id},
      h('img',{src:clubApiUrl('/api/recruitment-photos/'+photo.id+'/content'),alt:photo.caption||album.title,loading:'lazy'}),
      photo.caption?h('figcaption',null,photo.caption):null))),
    carousel&&photos.length>1?h('div',{className:'photo-controls'},
      h('button',{type:'button',onClick:()=>{setPaused(true);setIndex(value=>(value+photos.length-1)%photos.length)},'aria-label':'上一张：'+album.title},'←'),
      h('span',null,(index%photos.length+1)+' / '+photos.length),
      h('button',{type:'button',onClick:()=>setPaused(value=>!value)},paused?'继续轮播':'暂停轮播'),
      h('button',{type:'button',onClick:()=>{setPaused(true);setIndex(value=>(value+1)%photos.length)},'aria-label':'下一张：'+album.title},'→')):null)
}

export function DepartmentDetails({department,onClose,onJoin}){
  const dialog=useRef(null)
  useEffect(()=>{const element=dialog.current;if(element&&!element.open)element.showModal();return()=>{if(element?.open)element.close()}},[])
  return h('dialog',{ref:dialog,className:'department-dialog','aria-label':department.name+'详情',onCancel:onClose,onClick:event=>{if(event.target===event.currentTarget)onClose()}},
    h('button',{type:'button',className:'department-close','aria-label':'关闭部门详情',onClick:onClose},'×'),
    department.cover?h('div',{className:'department-detail-cover'},h('img',{src:clubApiUrl(department.cover),alt:department.name+'方向展示 · 演示素材'}),h('span',null,department.photoCaption)):null,
    h('div',{className:'department-detail-copy'},h('p',{className:'eyebrow'},'GET TO KNOW US'),h('h2',null,department.name),h('p',{className:'department-introduction'},department.introduction),
      h('div',{className:'department-detail-columns'},h('section',null,h('h3',null,'可以一起尝试'),h('ul',null,...(department.responsibilities||[]).map(item=>h('li',{key:item},item)))),h('section',null,h('h3',null,'在实践中收获'),h('ul',null,...(department.growth||[]).map(item=>h('li',{key:item},item))))),
      h('p',{className:'department-welcome'},department.welcome||'带着好奇心来认识我们。'),department.example?h('small',{className:'example-note'},'以上方向为预设介绍参考，具体安排以部门负责人说明为准。'):null,
      h('button',{type:'button',className:'join-button',onClick:()=>{onClose();onJoin(department.id)}},'把 '+department.name+' 加入报名意向 ↗')))
}

export function ClubPage({ club, page, error, retry, preview = false }) {
  const [department,setDepartment]=useState(''),[detail,setDetail]=useState(null),[motionPaused,setMotionPaused]=useState(false)
  const root=useRef(null)
  useEffect(()=>{
    if(typeof IntersectionObserver==='undefined'||window.matchMedia('(prefers-reduced-motion: reduce)').matches)return
    const observer=new IntersectionObserver(entries=>entries.forEach(entry=>{if(entry.isIntersecting){entry.target.classList.add('revealed');observer.unobserve(entry.target)}}),{threshold:.08})
    root.current?.querySelectorAll('.public-department,.section-heading,.club-intro').forEach(element=>{element.classList.add('reveal-ready');observer.observe(element)})
    return()=>observer.disconnect()
  },[page])
  const settings=page?.settings||{}
  const departments=page?.departments||[], albums=page?.albums||[]
  const team=albums.filter(item=>item.kind==='team'), activities=albums.filter(item=>item.kind==='activity')
  function chooseDepartment(id) {
    setDepartment({id:String(id)})
    document.getElementById('recruitment')?.scrollIntoView({behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'})
  }
  return h('div',{ref:root,className:'recruitment-home theme-'+(settings.theme||'violet')+(motionPaused?' motion-paused':'')},
    preview ? h('div',{className:'preview-banner'},'样式预览 · 尚未保存的内容不会发布，报名功能已关闭') : null,
    h('header',{className:'public-nav'},h('a',{className:'brand',href:'#top'},h('img',{src:'/brand/stackclub-mark.svg',alt:'社栈标志',width:38,height:38}),h('span',null,club?.name||'StackClub 社栈')),
      h('nav',{'aria-label':'招新页面导航'},h('a',{href:'#departments'},'认识部门'),h('a',{href:'#moments'},'我们的日常'),h('a',{href:'#recruitment'},'招新报名'),!preview?h('a',{className:'public-login-link',href:workspaceUrl()},'登录'):null,!preview?h('a',{className:'public-register-link',href:workspaceUrl('/register',false)},'注册 / 创建社团 ↗'):null,h('button',{type:'button',className:'motion-toggle','aria-pressed':motionPaused,onClick:()=>setMotionPaused(value=>!value)},motionPaused?'开启动效':'暂停动效'))),
    h('main',{id:'top'},
      h('section',{className:'recruit-hero'},h('div',{className:'hero-copy'},
        h('p',{className:'recruitment-badge'},'社团招新 · 欢迎报名'),
        h('p',{className:'hero-club-name'},club?.name||'StackClub 社栈'),
        h('h1',null,settings.headline||'把热爱，变成我们的故事'),
        h('p',{className:'hero-description'},settings.subtitle||club?.description||'与同频的伙伴相遇，从一次尝试开始。'),
        h('div',{className:'hero-links'},h('a',{className:'join-button',href:'#recruitment'},'立即报名加入社团 ↗'),h('a',{href:'#departments'},'先认识我们 →'))),
        h('div',{className:'hero-art','aria-hidden':'true'},departments[0]?.cover?h('figure',{className:'hero-photo hero-photo-one'},h('img',{src:clubApiUrl(departments[0].cover),alt:''}),h('figcaption',null,'热爱，正在发生 · 演示素材')):null,departments[1]?.cover?h('figure',{className:'hero-photo hero-photo-two'},h('img',{src:clubApiUrl(departments[1].cover),alt:''}),h('figcaption',null,'一起，尝试更多 · 演示素材')):null,h('span',{className:'art-orbit'}),h('span',{className:'art-sticker sticker-one'},'一起创造'),h('span',{className:'art-sticker sticker-two'},'一起发光'),h('div',{className:'art-core'},'社团招新',h('strong',null,'等你加入')))),
      error?h('div',{role:'alert'},'招新内容暂时无法加载。',h('button',{onClick:retry},'重新加载')):null,
      h('section',{className:'club-intro'},h('p',{className:'eyebrow'},'ABOUT US'),h('h2',null,club?.name||'认识社团'),h('p',null,club?.description||'介绍正在准备中，欢迎先浏览招新信息。'),
        club?.achievements?.length?h('ul',{className:'achievement-chips'},club.achievements.map((item,index)=>h('li',{key:index},item))):null),
      h('section',{id:'departments',className:'departments-section'},
        h('div',{className:'section-heading'},h('p',{className:'eyebrow'},'FIND YOUR PEOPLE'),h('h2',null,'你的热爱，会在哪一站相遇？'),h('p',null,'从部门开始，找到想尝试的方向。')),
        h('div',{className:'public-departments dept-'+(settings.departmentStyle||'cards')},departments.map((item,index)=>h('article',{
          key:item.id,className:'public-department dept-item-'+(item.style==='inherit'?settings.departmentStyle:item.style),onClick:event=>{if(!event.target.closest('button,a')&&!window.getSelection()?.toString())setDetail(item)},
        },item.cover?h('div',{className:'department-card-cover'},h('img',{src:clubApiUrl(item.cover),alt:item.name+'方向展示 · 演示素材',loading:'lazy'}),h('span',{className:'photo-demo-badge'},'演示素材')):null,
          h('div',{className:'department-card-copy'},h('div',{className:'department-card-top'},h('span',{className:'department-number'},String(index+1).padStart(2,'0')),h('span',{className:'department-card-kicker'},'找到你的同频伙伴')),
          h('h3',null,item.name),h('p',null,item.introduction),
          h('ul',null,(item.highlights||'').split(/[、，,]/).filter(Boolean).map(label=>h('li',{key:label},label))),
          h('div',{className:'department-card-actions'},h('button',{type:'button',className:'department-detail-button','aria-label':'查看'+item.name+'详情',onClick:()=>setDetail(item)},'认识 '+item.name+' →'),h('button',{type:'button',onClick:()=>chooseDepartment(item.id)},'我想加入 '+item.name+' ↗')))))),
        !departments.length?h('p',{className:'quiet-empty'},'各部门的招新介绍正在准备中，欢迎先留下你的报名信息。'):null),
      h('section',{id:'moments'},h('div',{className:'section-heading'},h('p',{className:'eyebrow'},'BETTER TOGETHER'),h('h2',null,'不止是伙伴，也是一起笑的人')),
        ...team.map(album=>h('article',{className:'public-album',key:album.id},h('h3',null,album.title),h('p',null,album.description),h(PhotoStory,{pauseMotion:motionPaused,album:{...album,style:album.style==='inherit'||!album.style?settings.teamStyle||'carousel':album.style}})))),
      activities.length?h('section',{className:'public-activities activity-'+(settings.activityStyle||'timeline')},
        h('div',{className:'section-heading'},h('p',{className:'eyebrow'},'MOMENTS THAT MATTER'),h('h2',null,'把每一次参与，变成值得珍藏的回忆')),
        ...activities.map(album=>h('article',{className:'public-album activity-story',key:album.id},h('div',{className:'activity-story-copy'},
          h('span',{className:'activity-date'},new Date(album.start_at*1000).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'})),
          h('h3',null,album.title),h('p',null,album.description),h('small',null,album.activity_title+' · '+album.location)),h(PhotoStory,{pauseMotion:motionPaused,album:{...album,style:album.style==='inherit'||!album.style?settings.teamStyle||'carousel':album.style}})))):null,
      h('div',{className:'join-heading'},h('p',{className:'eyebrow'},'YOUR NEXT CHAPTER'),h('h2',null,'加入'+(club?.name||'我们的社团'))),
      preview ? h('p',{id:'recruitment',className:'quiet-empty'},'当前为预览模式，不提交报名。') : h(Recruitment,{departments,department,onDepartmentChange:setDepartment}),
      detail?h(DepartmentDetails,{department:detail,onClose:()=>setDetail(null),onJoin:chooseDepartment}):null,
      h('footer',null,h('strong',null,club?.name||'StackClub 社栈'),h('p',null,'保持好奇，一起出发。'))))
}

export default function ClubHome() {
  const [data,setData]=useState(null),[error,setError]=useState(false),[attempt,setAttempt]=useState(0)
  const [draft,setDraft]=useState(null)
  const preview = typeof window!=='undefined' && new URLSearchParams(window.location.search).get('preview')==='1'
  useEffect(()=>{
    const controller=new AbortController()
    let loading=false
    const refresh=()=>{
      if(loading||document.hidden)return
      loading=true
      Promise.all(['/api/clubs/current','/api/recruitment-page'].map(url=>fetch(clubApiUrl(url),{signal:controller.signal,cache:'no-store'}).then(async response=>{
      const body=await response.json()
      if(!response.ok||body.code!==0)throw new Error('加载失败')
      return body.data
      }))).then(([club,page])=>{setData({club,page});setError(false)}).catch(()=>{if(!controller.signal.aborted)setError(true)}).finally(()=>{loading=false})
    }
    refresh()
    const timer=setInterval(refresh,10000)
    window.addEventListener('focus',refresh);document.addEventListener('visibilitychange',refresh)
    return ()=>{controller.abort();clearInterval(timer);window.removeEventListener('focus',refresh);document.removeEventListener('visibilitychange',refresh)}
  },[attempt])
  useEffect(()=>{
    if(!preview||window.parent===window)return
    let parentOrigin
    try { parentOrigin=new URL(document.referrer).origin } catch { return }
    const receive=event=>{
      if(event.source!==window.parent||event.origin!==parentOrigin||event.data?.type!=='stackclub-recruitment-preview')return
      if(event.data.page?.settings&&Array.isArray(event.data.page.departments)&&Array.isArray(event.data.page.albums))setDraft(event.data.page)
    }
    window.addEventListener('message',receive)
    window.parent.postMessage({type:'stackclub-recruitment-preview-ready'},parentOrigin)
    return ()=>window.removeEventListener('message',receive)
  },[preview])
  return h(ClubPage,{club:data?.club,page:preview&&draft?draft:data?.page,preview,error,retry:()=>{setError(false);setAttempt(value=>value+1)}})
}
