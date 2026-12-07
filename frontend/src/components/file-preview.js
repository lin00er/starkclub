import {h,onUnmounted} from 'vue'
import {useRouter} from 'vue-router'
import {previewDestination,previewSource} from '../router/file-previews.js'

let navigatePreview=null

export function openFilePreview(url,name='文件预览',downloadUrl=url.split('?')[0]){
  // 文件始终经原有鉴权接口读取，预览页不能嵌入任意站点或其他系统接口。
  if(!previewSource(url))return false
  return navigatePreview?.(url,name,downloadUrl)??false
}

export function previewButton(name,url,downloadUrl){
  return h('button',{type:'button',onClick:()=>openFilePreview(url,name,downloadUrl)},'预览：'+name)
}

export default {
  setup(){
    const router=useRouter()
    const navigate=(url,name,download)=>{
      const target=previewDestination(router,url,name,download)
      return target?router.push(target):false
    }
    navigatePreview=navigate
    onUnmounted(()=>{if(navigatePreview===navigate)navigatePreview=null})
    return()=>null
  },
}
