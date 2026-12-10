import { h } from 'vue'
import MarkdownIt from 'markdown-it'
import { openFilePreview } from './file-preview.js'
import { renderFlowchart } from './chat-flowchart.js'
import {clubApiUrl,unscopedApiUrl} from '../club-scope.js'

// 只渲染 Markdown 语法，禁用原始 HTML 和图片，避免模型文本执行脚本或加载远程资源。
const markdown = new MarkdownIt({ html: false, breaks: true, linkify: false }).disable('image')
const defaultFence = markdown.renderer.rules.fence
markdown.renderer.rules.fence = (tokens, index, options, environment, self) => {
  if (tokens[index].info.trim() === 'flowchart') {
    try {
      if (tokens[index].content.length > 12000) throw new Error('流程过长')
      return renderFlowchart(tokens[index].content, markdown.utils.escapeHtml)
    } catch {
      return '<p class="flowchart-fallback">流程图暂无法绘制，可查看下方流程数据。</p>' + defaultFence(tokens, index, options, environment, self)
    }
  }
  return defaultFence(tokens, index, options, environment, self)
}
// 助手可说明菜单路径，但正文不提供切换功能页的链接。
markdown.core.ruler.push('business-links-as-text',state=>{
  for(const block of state.tokens){
    const stack=[]
    for(const token of block.children||[]){
      if(token.type==='link_open'){
        const href=token.attrGet('href')||''
        const functional=/^#\/|^\/(?!api\/|\/)/.test(href)||/^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\/.*#\//i.test(href)
        stack.push(functional)
        if(functional){token.tag='span';token.attrs=[]}
      }else if(token.type==='link_close'&&stack.pop())token.tag='span'
    }
  }
})
const defaultValidate = markdown.validateLink
markdown.validateLink = url => defaultValidate(url) && /^(https?:|mailto:|#|\/(?!\/))/i.test(url)
const defaultLink = markdown.renderer.rules.link_open || ((tokens, index, options, environment, self) => self.renderToken(tokens, index, options))
markdown.renderer.rules.link_open = (tokens, index, options, environment, self) => {
  const token = tokens[index]
  const href=token.attrGet('href')||''
  if(href.startsWith('/api/'))token.attrSet('href',clubApiUrl(href))
  if (/^https?:/i.test(token.attrGet('href') || '')) {
    token.attrSet('target', '_blank')
    token.attrSet('rel', 'noopener noreferrer')
  }
  return defaultLink(tokens, index, options, environment, self)
}

export function renderChatMarkdown(text) {
  return markdown.render(String(text ?? ''))
}

export default {
  props: { text: { type: String, default: '' } },
  setup(props) {
    return () => h('div', { class: 'chat-markdown', innerHTML: renderChatMarkdown(props.text),
      onClick: event => {
        const link = event.target.closest?.('a')
        const href = unscopedApiUrl(link?.getAttribute('href') || '')
        if (/^\/api\/(documents\/\d+\/(content|preview)|attachments\/\d+|loan-files\/\d+|reimbursement-files\/\d+|plan-(versions|comments)\/\d+\/content)(\?.*)?$/.test(href)) {
          event.preventDefault()
          const url = href.startsWith('/api/documents/') ? href.split('?')[0].replace(/\/content$/, '/preview')
            : href.split('?')[0] + '?preview=true'
          openFilePreview(url, link.textContent || '文件预览', href.split('?')[0].replace(/\/preview$/, '/content'))
        }
      },
    })
  },
}
