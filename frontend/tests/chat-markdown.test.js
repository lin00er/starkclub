import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSSRApp, h } from 'vue'
import { renderToString } from '@vue/server-renderer'
import ChatMarkdown, { renderChatMarkdown } from '../src/components/chat-markdown.js'

test('助手Markdown支持标题、强调、步骤、表格、引用及代码，保留中文换行', async () => {
  const text = ('# 操作指南\n\n先准备**花名册**，再打开 @@导入成员@@。\n按以下步骤操作：\n\n1. 下载模板\n2. 上传文件\n\n| 活动 | 地点 |\n| --- | --- |\n| 例会 | A101 |\n\n> 仅限本部门\n\n~~~js\nconst count = 2 < 3\n~~~').replaceAll('@@', String.fromCharCode(96))
  const markup = await renderToString(createSSRApp({ render: () => h(ChatMarkdown, { text }) }))
  for (const element of ['h1', 'strong', 'ol', 'table', 'blockquote', 'pre', 'code']) assert.match(markup, new RegExp('<' + element + '[ >]'))
  assert.match(markup, /<strong>花名册<\/strong>/)
  assert.match(markup, /<br>/)
  assert.match(markup, /2 &lt; 3/)
})

test('模型或文档中的HTML、事件属性、危险链接和图片不能执行或加载', () => {
  const text = '<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[执行](javascript:alert%281%29)\n\n[数据](data:text/html,test)\n\n[文件](file:///private)\n\n![外部图片](https://example.com/tracker.png)\n\n~~~html\n<img src=x onerror=alert(1)>\n~~~'
  const markup = renderChatMarkdown(text)
  assert.doesNotMatch(markup, /<(script|img|iframe|svg)\b/i)
  assert.doesNotMatch(markup, /href="(javascript:|data:|file:)/i)
  assert.match(markup, /&lt;script&gt;/)
})

test('文件来源可预览，功能页链接为文字，外链使用隔离属性', () => {
  const markup = renderChatMarkdown('[页面](#/members/add)\n\n[文件](/api/documents/1/content)\n\n[网站](https://example.com)')
  assert.doesNotMatch(markup, /href="#\/members\/add"/);assert.match(markup, /<span>页面<\/span>/)
  assert.match(markup, /href="\/api\/documents\/1\/content"/)
  assert.match(markup, /target="_blank" rel="noopener noreferrer"/)
  assert.equal(renderChatMarkdown(null), '')
})

test('复杂事务图显示分支和文字步骤，恶意标签和循环不执行', () => {
  const graph={nodes:[{id:'a',label:'提交申请'},{id:'b',label:'负责人审批'},{id:'c',label:'<img onerror=alert(1)>'}],edges:[{from:'a',to:'b'},{from:'b',to:'c',label:'通过'}]}
  const markup=renderChatMarkdown('~~~flowchart\n'+JSON.stringify(graph)+'\n~~~')
  assert.match(markup,/<svg/);assert.match(markup,/负责人审批/);assert.match(markup,/通过/);assert.match(markup,/查看文字步骤/)
  assert.doesNotMatch(markup,/<img\b|onerror="/)
  graph.edges.push({from:'c',to:'a'})
  const fallback=renderChatMarkdown('~~~flowchart\n'+JSON.stringify(graph)+'\n~~~')
  assert.match(fallback,/暂无法绘制/);assert.doesNotMatch(fallback,/<svg/)
})
