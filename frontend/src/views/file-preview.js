import {h,ref} from 'vue'
import {useRoute} from 'vue-router'
import {previewSource} from '../router/file-previews.js'
import {onPageRefresh} from '../components/page-refresh.js'
import {clubApiUrl} from '../club-scope.js'

export default {
  setup(){
    const route=useRoute(),revision=ref(0),error=ref('')
    onPageRefresh(()=>{error.value='';revision.value++})
    function loaded(event){
      try{
        const document=event.target.contentDocument
        if(document?.contentType==='application/json'){
          const result=JSON.parse(document.body.textContent)
          if(result.code)error.value=result.msg||'文件已不可用或当前账号无权预览'
        }
      }catch{/* PDF原生查看器可能隔离文档，交由浏览器显示。 */}
    }
    return()=>{
      const source=previewSource(route.query.source)
      return h('section',{class:'workspace-file-preview compact-dashboard'},[
        !source||error.value?h('p',{role:'alert'},error.value||'文件预览地址无效，请从业务页面重新打开'):h('iframe',{
          key:source+'-'+revision.value,src:clubApiUrl(source),title:'预览：'+String(route.query.title||'文件'),class:'workspace-file-preview-frame',onLoad:loaded,
          onError:()=>{error.value='无法加载文件，请刷新或返回原页面下载原文件'},
        }),
      ])
    }
  },
}
