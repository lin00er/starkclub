let sessionExpiredHandler

export function onSessionExpired(handler) {
  sessionExpiredHandler = handler
}

// JSON 和文件上传共用错误处理；401 由路由层统一清理会话。
export async function request(path, options = {}) {
  let response
  try {
    response = await fetch('/api' + path, options)
  } catch {
    throw Object.assign(new Error('无法连接管理服务，请检查网络后重试'), { status: 0 })
  }
  if (response.status === 401 && !['/admin-sessions', '/planning-sessions', '/workspace-sessions'].includes(path)) sessionExpiredHandler?.()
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
