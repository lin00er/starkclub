import { computed, h, onMounted, onUnmounted, ref } from 'vue'

export function drawerBounds(size, viewport) {
  const gap = viewport.width <= 760 ? 8 : 12
  const maxWidth = Math.max(1, viewport.width - gap * 2)
  const maxHeight = Math.max(1, viewport.height)
  return { width: Math.round(Math.min(maxWidth, Math.max(Math.min(240, maxWidth), size?.width ?? viewport.width / 4))),
    height: Math.round(Math.min(maxHeight, Math.max(Math.min(320, maxHeight), size?.height ?? viewport.height))) }
}

export function drawerPosition(position,size,viewport){
  const gap=viewport.width<=760?8:12
  return {x:Math.round(Math.min(Math.max(0,viewport.width-size.width),Math.max(0,position?.x??viewport.width-size.width-gap))),
    y:Math.round(Math.min(Math.max(0,viewport.height-size.height),Math.max(0,position?.y??viewport.height-size.height)))}
}

export default {
  inheritAttrs: false,
  props: { size: Object, position:Object },
  emits: ['update:size','update:position'],
  setup(props, { emit, slots, attrs }) {
    const viewport = ref({ width: typeof window === 'undefined' ? 1280 : window.innerWidth, height: typeof window === 'undefined' ? 720 : window.innerHeight })
    const bounds = computed(() => drawerBounds(props.size, viewport.value))
    const position=computed(()=>drawerPosition(props.position,bounds.value,viewport.value))
    let drag = null
    const resize = () => { viewport.value = { width: window.innerWidth, height: window.innerHeight } }
    onMounted(() => window.addEventListener('resize', resize))
    onUnmounted(() => window.removeEventListener('resize', resize))
    function update(width, height) {
      const size=drawerBounds({width,height},viewport.value),previous=bounds.value,point=position.value
      emit('update:size',size)
      if(props.position)emit('update:position',drawerPosition({x:point.x+previous.width-size.width,y:point.y+previous.height-size.height},size,viewport.value))
    }
    const moveHandle={
      onPointerdown:event=>{
        if(event.button!==0||event.target?.closest?.('button,a,input,select,textarea')&&!event.target?.closest?.('.assistant-move-handle'))return
        event.preventDefault();drag={axis:'move',x:event.clientX,y:event.clientY,position:{...position.value}}
        event.currentTarget.setPointerCapture(event.pointerId)
      },
      onPointermove:event=>{if(drag?.axis==='move')emit('update:position',drawerPosition({x:drag.position.x+event.clientX-drag.x,y:drag.position.y+event.clientY-drag.y},bounds.value,viewport.value))},
      onPointerup:()=>{if(drag?.axis==='move')drag=null},onPointercancel:()=>{drag=null},onLostpointercapture:()=>{drag=null},
      onKeydown:event=>{
        if(!event.target?.closest?.('.assistant-move-handle')||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return
        event.preventDefault();event.stopPropagation();const step=event.shiftKey?50:20
        emit('update:position',drawerPosition({x:position.value.x+(event.key==='ArrowLeft'?-step:event.key==='ArrowRight'?step:0),
          y:position.value.y+(event.key==='ArrowUp'?-step:event.key==='ArrowDown'?step:0)},bounds.value,viewport.value))
      },
    }
    function handle(axis, label) {
      return h('button', { type: 'button', class: 'assistant-resize-handle resize-' + axis, 'aria-label': label,
        title: label + '，也可用方向键调节',
        onPointerdown: event => {
          if (event.button !== 0) return
          event.preventDefault()
          drag = { axis, x: event.clientX, y: event.clientY, ...bounds.value }
          event.currentTarget.setPointerCapture(event.pointerId)
        },
        onPointermove: event => {
          if (!drag || drag.axis !== axis) return
          update(drag.width + (axis === 'height' ? 0 : drag.x - event.clientX), drag.height + (axis === 'width' ? 0 : drag.y - event.clientY))
        },
        onPointerup: () => { drag = null }, onPointercancel: () => { drag = null }, onLostpointercapture: () => { drag = null },
        onKeydown: event => {
          const step = event.shiftKey ? 50 : 20
          const width = axis !== 'height' && ['ArrowLeft','ArrowRight'].includes(event.key)
          const height = axis !== 'width' && ['ArrowUp','ArrowDown'].includes(event.key)
          if (!width && !height) return
          event.preventDefault()
          update(bounds.value.width + (width ? event.key === 'ArrowLeft' ? step : -step : 0), bounds.value.height + (height ? event.key === 'ArrowUp' ? step : -step : 0))
        },
      }, axis === 'both' ? '⤢' : null)
    }
    return () => h('aside', { ...attrs, class: ['assistant-drawer', attrs.class],
      'data-panel-placement':position.value.x>=238?'left':viewport.value.width-position.value.x-bounds.value.width>=238?'right':'inside',
      style: { width: bounds.value.width + 'px', height: bounds.value.height + 'px',left:position.value.x+'px',top:position.value.y+'px',right:'auto',bottom:'auto' } }, [
      handle('width', '调整助手宽度'), handle('height', '调整助手高度'), handle('both', '调整助手大小'), ...slots.default({moveHandle}),
    ])
  },
}
