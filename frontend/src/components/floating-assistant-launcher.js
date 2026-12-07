import {computed,h,onMounted,onUnmounted,ref} from 'vue'
import AssistantMascot from './assistant-mascot.js'

export function launcherPosition(point,viewport,size){
  return {x:Math.round(Math.min(Math.max(0,viewport.width-size.width),Math.max(0,point?.x??viewport.width-size.width-24))),
    y:Math.round(Math.min(Math.max(0,viewport.height-size.height),Math.max(0,point?.y??viewport.height-size.height-24)))}
}

export default {
  props:{position:Object,open:Boolean},emits:['update:position','activate'],
  setup(props,{emit,expose}){
    const element=ref(null),dragging=ref(false)
    const viewport=ref({width:typeof window==='undefined'?1280:window.innerWidth,height:typeof window==='undefined'?720:window.innerHeight})
    const size=ref({width:68,height:84})
    const position=computed(()=>launcherPosition(props.position,viewport.value,size.value))
    let drag=null,suppressClick=false,observer
    function measure(){
      viewport.value={width:window.innerWidth,height:window.innerHeight}
      if(element.value)size.value={width:element.value.offsetWidth,height:element.value.offsetHeight}
    }
    onMounted(()=>{
      measure();window.addEventListener('resize',measure)
      if(typeof ResizeObserver!=='undefined'){observer=new ResizeObserver(measure);observer.observe(element.value)}
    })
    onUnmounted(()=>{window.removeEventListener('resize',measure);observer?.disconnect()})
    expose?.({focus:()=>element.value?.focus()})
    function end(event,cancelled=false){
      if(!drag||event?.pointerId!==undefined&&event.pointerId!==drag.id)return
      suppressClick=drag.moved||cancelled;drag=null;dragging.value=false
      if(suppressClick)event?.preventDefault?.()
    }
    return()=>h('button',{
      ref:element,type:'button',class:['assistant-fab','floating-assistant-launcher',{'is-dragging':dragging.value}],
      title:'社团助手：点击打开，拖动移开；方向键也可移动','aria-label':'打开 AI 社团助手','aria-expanded':props.open,
      style:{left:position.value.x+'px',top:position.value.y+'px',right:'auto',bottom:'auto'},
      onPointerdown:event=>{
        if(event.button!==0||event.isPrimary===false)return
        suppressClick=false;drag={id:event.pointerId,x:event.clientX,y:event.clientY,start:{...position.value},moved:false}
        event.currentTarget.setPointerCapture?.(event.pointerId)
      },
      onPointermove:event=>{
        if(!drag||event.pointerId!==drag.id)return
        const dx=event.clientX-drag.x,dy=event.clientY-drag.y
        if(!drag.moved&&Math.hypot(dx,dy)<6)return
        drag.moved=true;dragging.value=true;event.preventDefault()
        emit('update:position',launcherPosition({x:drag.start.x+dx,y:drag.start.y+dy},viewport.value,size.value))
      },
      onPointerup:event=>end(event),onPointercancel:event=>end(event,true),onLostpointercapture:event=>end(event,true),
      onClick:event=>{
        // 拖动后的兼容点击不能误开对话；键盘触发的点击仍保持可用。
        if(suppressClick&&event.detail!==0){suppressClick=false;event.preventDefault();event.stopPropagation();return}
        suppressClick=false;emit('activate')
      },
      onKeydown:event=>{
        if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return
        event.preventDefault();const step=event.shiftKey?50:20
        emit('update:position',launcherPosition({x:position.value.x+(event.key==='ArrowLeft'?-step:event.key==='ArrowRight'?step:0),
          y:position.value.y+(event.key==='ArrowUp'?-step:event.key==='ArrowDown'?step:0)},viewport.value,size.value))
      },
    },[h(AssistantMascot),h('small','社团助手')])
  },
}
