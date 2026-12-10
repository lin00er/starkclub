import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { createSSRApp, h, provide } from 'vue'
import { renderToString } from '@vue/server-renderer'
import Documents from '../src/views/documents.js'
import { pageRefreshKey } from '../src/components/page-refresh.js'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })
const reply = data => new Response(JSON.stringify({ code: 0, data }))
function find(node, predicate) {
  if (predicate(node)) return node
  for (const child of Array.isArray(node) ? node : Array.isArray(node?.children) ? node.children : []) {
    const result = find(child, predicate)
    if (result) return result
  }
}
async function page(account, mode = 'documents') {
  let render, refresh
  const wrapper = { setup() { render = Documents.setup({ account, mode }); return render } }
  await renderToString(createSSRApp({ setup() { provide(pageRefreshKey, callback => { refresh = callback }); return () => h(wrapper) } }))
  await refresh()
  return () => render()
}
const dialogForm = render => find(render(), node => node?.type?.name === 'ElDialog').children.default()
function mockLibrary(folders = []) {
  globalThis.fetch = async path => reply(path === '/api/document-folders' ? folders : path === '/api/document-categories' ? [{ name: '会议记录', files: 0 }] : [])
}

test('有上传权限的部长和成员可从文档库首页新建，只读账号没有创建入口', async () => {
  mockLibrary()
  for (const account of [{ id: 2, role: 'department_admin' }, { id: 3, role: 'member', permissions: { 'documents.upload': 'department' } }]) {
    const render = await page(account)
    find(render(), node => node?.children === '新建文件夹').props.onClick()
    assert.ok(find(dialogForm(render), node => node?.props?.name === 'folderName'))
    assert.equal(find(render(), node => node?.children === '删除当前空目录'), undefined)
  }
  const readOnly = await page({ id: 4, role: 'department_admin', permissions: { 'documents.read': 'all' } })
  assert.equal(find(readOnly(), node => node?.children === '新建文件夹'), undefined)
})

test('新建子文件夹只填名称并继承当前路径，失败保留输入', async () => {
  mockLibrary([{ id: 1, name: '本部门', category: '会议记录', parent_id: null, can_write: true }, { id: 2, name: '只读目录', category: '会议记录', parent_id: null, can_write: false }])
  const render = await page({ id: 3, role: 'department_admin' })
  find(render(), node => node?.type === 'button' && node.children === '▱ 会议记录（0）').props.onClick()
  find(render(), node => node?.type === 'button' && node?.props?.key === 'folder-1').props.onClick()
  find(render(), node => node?.children === '新建文件夹').props.onClick()
  const form = dialogForm(render)
  assert.equal(find(form, node => node?.type === 'select'), undefined)
  assert.equal(find(form, node => node?.props?.name === 'folderCategory'), undefined)
  assert.ok(find(form, node => node?.children === '创建位置：会议记录 / 本部门'))
  find(form, node => node?.props?.name === 'folderName').props.onInput({ target: { value: '本学期' } })
  let payload
  const previous = globalThis.fetch
  globalThis.fetch = async (path, options) => {
    if (options?.method === 'POST') { payload = JSON.parse(options.body); return new Response(JSON.stringify({ code: 409, msg: '当前目录中已有同名文件夹' }), { status: 409 }) }
    return previous(path, options)
  }
  await form.props.onSubmit({ preventDefault() {} })
  assert.deepEqual(payload, { name: '本学期', category: '会议记录', parentId: 1 })
  assert.equal(find(dialogForm(render), node => node?.props?.name === 'folderName').props.value, '本学期')
  assert.ok(find(dialogForm(render), node => String(node?.children).includes('当前目录中已有同名文件夹')))
})

test('文档库名称列表清晰区分文件夹与文件，搜索覆盖两者', async () => {
  const previous = globalThis.fetch
  mockLibrary([{ id: 1, name: '本部门', category: '会议记录', parent_id: null, can_write: true }])
  const foldersFetch = globalThis.fetch
  globalThis.fetch = async path => path === '/api/documents' ? reply([{ id: 5, name: '会议纪要.txt', category: '会议记录', folder_id: null, size: 1500, is_template: 0 }]) : foldersFetch(path)
  const render = await page({ id: 3, role: 'department_admin' })
  find(render(), node => node?.type === 'button' && node.children === '▱ 会议记录（0）').props.onClick()
  assert.ok(find(render(), node => node?.props?.class === 'document-explorer-table'))
  assert.ok(find(render(), node => node?.type === 'th' && node.children === '大小'))
  const search = find(render(), node => node?.props?.['aria-label'] === '搜索当前文件夹')
  search.props.onInput({ target: { value: '本部门' } })
  assert.ok(find(render(), node => node?.props?.key === 'folder-1'))
  assert.equal(find(render(), node => node?.props?.title === '预览 会议纪要.txt'), undefined)
  globalThis.fetch = previous
})

test('上传页创建文件夹后自动选为存放位置，保留同页上传表单', async () => {
  const folders = []
  mockLibrary(folders)
  const previous = globalThis.fetch
  let payload
  globalThis.fetch = async (path, options) => {
    if (path === '/api/document-folders' && options?.method === 'POST') {
      payload = JSON.parse(options.body)
      folders.push({ id: 9, name: payload.name, category: payload.category, parent_id: null, can_write: true })
      return reply({ id: 9 })
    }
    return previous(path, options)
  }
  const render = await page({ id: 3, role: 'department_admin' }, 'document-upload')
  find(render(), node => node?.children === '新建文件夹').props.onClick()
  find(dialogForm(render), node => node?.props?.name === 'folderName').props.onInput({ target: { value: '部门会议' } })
  await dialogForm(render).props.onSubmit({ preventDefault() {} })
  assert.deepEqual(payload, { name: '部门会议', category: '会议记录', parentId: null })
  assert.equal(find(render(), node => node?.type?.name === 'ElDialog'), undefined)
  const destination = find(render(), node => node?.type === 'label' && node.children?.[0] === '存放文件夹')
  assert.equal(destination.children[1].props.value, '9')
  assert.ok(find(render(), node => node?.props?.class === 'document-upload-form'))
})
