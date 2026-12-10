import {clubApiUrl} from '../club-scope.js'
let sessionExpiredHandler

export function onSessionExpired(handler) {
  sessionExpiredHandler = handler
}

// JSON 和文件上传共用错误处理；401 由路由层统一清理会话。
export async function request(path, options = {}, platform = false) {
  let response
  try {
    response = await fetch(platform ? '/api' + path : clubApiUrl('/api' + path), options)
  } catch {
    throw Object.assign(new Error('无法连接管理服务，请检查网络后重试'), { status: 0 })
  }
  if (response.status === 401 && !platform && !['/admin-sessions', '/planning-sessions', '/workspace-sessions'].includes(path)) sessionExpiredHandler?.()
  let result
  try {
    result = await response.json()
  } catch {
    throw Object.assign(new Error('服务返回异常，请稍后重试'), { status: response.status })
  }
  if (!response.ok || result.code !== 0) {
    throw Object.assign(new Error(result.msg || '请求失败，请检查表单'), {
      status: response.status, details: result.data,
    })
  }
  return result.data
}

export function api(path, method = 'GET', body) {
  return request(path, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

export function platformApi(path, method = 'GET', body) {
  return request('/platform' + path, {
    method, headers: body === undefined ? {} : {'Content-Type': 'application/json'},
    body: body === undefined ? undefined : JSON.stringify(body),
  }, true)
}


// 分阶段接收进度；兼容离线验收页及旧服务返回的普通JSON。
export async function answerStream(path,body,{signal,onProgress}={}) {
  let response
  try{response=await fetch(clubApiUrl('/api'+path),{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/x-ndjson'},body:JSON.stringify(body),signal})}catch(error){if(error.name==='AbortError')throw error;throw new Error('无法连接助手服务，问题已保留，请稍后重试')}
  if(response.status===401)sessionExpiredHandler?.()
  const unwrap=result=>{
    if(result.code===401&&response.status!==401)sessionExpiredHandler?.()
    if(!response.ok||result.code!==0)throw Object.assign(new Error(result.msg||'本轮处理失败，请重试'),{status:result.code||response.status})
    return result.data
  }
  if(!response.headers.get('content-type')?.includes('application/x-ndjson'))return unwrap(await response.json())
  const reader=response.body.getReader(),decoder=new TextDecoder()
  let buffer=''
  try{
    while(true){
      const {done,value}=await reader.read();buffer+=decoder.decode(value,{stream:!done})
      let newline
      while((newline=buffer.indexOf('\n'))>=0){
        const line=buffer.slice(0,newline);buffer=buffer.slice(newline+1)
        if(!line.trim())continue
        const event=JSON.parse(line)
        if(event.type==='progress')onProgress?.(event.stage)
        if(event.type==='result')return unwrap(event.result)
        if(event.type==='error')return unwrap(event.result)
        if(event.type==='cancelled')throw new DOMException('已停止本轮回答','AbortError')
      }
      if(done)throw new Error('回答连接中断，问题已保留，请重试')
    }
  }finally{reader.releaseLock()}
}
