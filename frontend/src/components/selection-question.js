import {h,ref,onMounted,onUnmounted,watch} from 'vue'
import {useRoute} from 'vue-router'
import {useAssistantChat} from '../store/assistant-chat.js'

// 仅读取用户主动选中的本站正文，不读取输入控件、账号页、密钥区或跨域文件。
export function selectedPageText(selection,activeElement){
  if(!selection||selection.isCollapsed||!selection.rangeCount)return null
  const blocked='input,textarea,select,[contenteditable],.account-settings,.page-member-accounts,.page-model-settings,.page-wechat-settings,.page-map-settings,.reset-code-result,[data-no-ai-selection]'
  if(activeElement?.closest?.(blocked))return null
  const range=selection.getRangeAt(0)
  const elements=[range.startContainer,range.endContainer,range.commonAncestorContainer].map(node=>node.nodeType===1?node:node.parentElement)
  if(elements.some(element=>!element||element.closest(blocked)||!element.closest('.workspace-content,.assistant-drawer')))return null
  const root=elements[2].closest('.workspace-content,.assistant-drawer')
  if(root?.querySelectorAll&&range.intersectsNode&&[...root.querySelectorAll(blocked)].some(element=>range.intersectsNode(element)))return null
  const text=selection.toString().trim()
  if(!text)return null
  const rect=range.getBoundingClientRect()
  return {text:text.slice(0,4000),truncated:text.length>4000,x:rect.left,y:rect.bottom}
}

export default{
  setup(){
    const route=useRoute(),store=useAssistantChat(),selected=ref(null)
    function capture(event){
      if(event.target?.closest?.('.selection-ask-button'))return
      selected.value=selectedPageText(window.getSelection(),document.activeElement)
    }
    function dismiss(){selected.value=null}
    onMounted(()=>{document.addEventListener('mouseup',capture);document.addEventListener('keyup',capture);document.addEventListener('scroll',dismiss,true)})
    onUnmounted(()=>{document.removeEventListener('mouseup',capture);document.removeEventListener('keyup',capture);document.removeEventListener('scroll',dismiss,true)})
    watch(()=>route.fullPath,dismiss)
    return()=>selected.value?h('button',{class:'selection-ask-button',type:'button',disabled:store.sending||store.loading,style:{left:Math.min(Math.max(8,selected.value.x),window.innerWidth-180)+'px',top:Math.min(Math.max(8,selected.value.y+8),window.innerHeight-60)+'px'},onMousedown:event=>event.preventDefault(),onClick:()=>{
      store.selection={text:selected.value.text,source:String(route.meta.label||'当前页面').slice(0,100),truncated:selected.value.truncated};store.open=true;selected.value=null
    }},'问社栈AI'):null
  }
}
