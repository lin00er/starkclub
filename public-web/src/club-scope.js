// 社团取自当前标签页地址；切换社团必须整页进入，避免混用草稿与会话。
export function currentClubCode() {
  return typeof window === 'undefined' ? '' : new URLSearchParams(window.location?.search || '').get('club') || ''
}

export function clubApiUrl(path, code = currentClubCode()) {
  if (!code || !path.startsWith('/api/') || path.startsWith('/api/c/')) return path
  return '/api/c/' + encodeURIComponent(code) + path.slice(4)
}

export function clubPageUrl(base, code = currentClubCode(), hash = '') {
  const url = new URL(base, typeof window === 'undefined' ? 'http://localhost/' : window.location?.origin || 'http://localhost/')
  if (code) url.searchParams.set('club', code)
  else url.searchParams.delete('club')
  if (hash) url.hash = hash
  return url.href
}

export function unscopedApiUrl(path) {
  if (!path.startsWith('/api/c/')) return path
  const prefix = '/api/c/' + encodeURIComponent(currentClubCode()) + '/'
  return currentClubCode() && path.startsWith(prefix) ? '/api/' + path.slice(prefix.length) : ''
}
