import {cachedPage} from './cached-page.js'
import {unscopedApiUrl} from '../club-scope.js'

export const previewPage={name:'file-preview',path:'files/preview/:fileKey',label:'文件预览',group:'文件预览',preview:true,secondary:false,
  load:()=>import('../views/file-preview.js')}

export function previewSource(value){
  if(typeof value==='string')value=unscopedApiUrl(value)
  if(typeof value!=='string'||!value.startsWith('/api/')||/[\\\u0000-\u0020]/.test(value))return null
  const url=new URL(value,'https://stackclub.local')
  if(url.origin!=='https://stackclub.local'||!/^\/api\/(?:(?:attachments|loan-files|loan-return-files|reimbursement-files)\/[\w-]+|documents\/\d+\/(?:preview|content)|plan-(?:versions|comments)\/\d+\/content)$/.test(url.pathname))return null
  return url.pathname+(url.searchParams.get('preview')==='true'?'?preview=true':'')
}

export function previewDestination(router,source,title='文件预览',download){
  const url=previewSource(source)
  if(!url)return null
  const key=url.split('?')[0].slice(5).replaceAll('/','_'),name='file-preview_'+key
  const label=String(title||'文件预览').trim().slice(0,180)||'文件预览'
  if(!router.hasRoute(name)){
    const page={...previewPage,name,path:'files/preview/'+key,label}
    router.addRoute('workspace',{path:page.path,name,component:cachedPage(page),meta:{page,label}})
  }
  return {name,query:{source:url,title:label,download:previewSource(download)||url.split('?')[0]}}
}

export function standaloneDocument(name,contentType=''){
  return /\.(?:pdf|docx?|dotx?)$/i.test(name||'')||['application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document'].includes(contentType)
}
