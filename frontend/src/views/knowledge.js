import AssistantChat from '../components/assistant-chat.js'
import { h, ref } from 'vue'
import { api } from '../api/index.js'
import { onPageRefresh } from '../components/page-refresh.js'

export default {
  props: { mode: String, account: Object },
  setup(props) {
    const settings = ref(null), retrievalSettings = ref(null), busy = ref(false), activePanel = ref('chat')
    const error = ref(''), notice = ref(''), feedbackPanel = ref('chat')
    async function run(panel, action) {
      if (busy.value) return
      busy.value = true; error.value = notice.value = ''; feedbackPanel.value = panel
      try { await action() } catch (failure) { error.value = failure.message }
      finally { busy.value = false }
    }
    async function load() {
      ;[settings.value, retrievalSettings.value] = await Promise.all([api('/model-settings'), api('/retrieval-settings')])
    }
    onPageRefresh(() => props.mode === 'model-settings' ? run(activePanel.value, load) : undefined)
    const input = (label, name, options = {}) => h('label', [label, h('input', { name, required: true, ...options })])
    const action = (label, panel, task, enabled = true) => h('button', { type: 'button', disabled: busy.value || !enabled, onClick: () => run(panel, task) }, label)
    const feedback = panel => feedbackPanel.value === panel ? [error.value ? h('p', { role: 'alert' }, error.value) : null, notice.value ? h('p', { role: 'status' }, notice.value) : null] : []
    function keyFields(label, name, configured, clearName) {
      return [input(label + (configured ? '（已配置，留空保留）' : '（可留空）'), name, { type: 'password', required: false, autocomplete: 'new-password', maxlength: 4000 }),
        configured ? h('label', { class: 'model-checkbox' }, [h('input', { name: clearName, type: 'checkbox' }), '清除已保存的' + label]) : null]
    }
    function settingsForm(panel, state, endpoint, payload, message, children) {
      return h('form', { class: 'model-config-form', onSubmit: event => {
        event.preventDefault()
        const form = event.currentTarget, values = new FormData(form)
        return run(panel, async () => {
          await api(endpoint, 'PUT', payload(values))
          state.value = await api(endpoint)
          form.reset()
          notice.value = message
        })
      } }, children)
    }
    const formValues = (values, textFields, checkboxFields = [], numberFields = []) => ({
      ...Object.fromEntries(textFields.map(name => [name, values.get(name)])),
      ...Object.fromEntries(checkboxFields.map(name => [name, values.has(name)])),
      ...Object.fromEntries(numberFields.map(name => [name, Number(values.get(name))])),
    })
    function chatPanel() {
      const current = settings.value
      return h('section', { class: 'model-config-card', style: activePanel.value === 'chat' ? undefined : { display: 'none' }, 'aria-label': '聊天模型配置' }, [
        h('header', { class: 'model-card-heading' }, [h('div', [h('h2', '聊天模型'), h('p', '用于 AI 社团助手、简历审阅和策划案审阅。先完成这项配置。')]), h('span', { class: 'model-state' }, current.modelName ? '已保存配置' : '待配置')]),
        settingsForm('chat', settings, '/model-settings',
          values => formValues(values, ['baseUrl', 'modelName', 'apiKey'], ['clearApiKey']),
          '聊天模型配置已保存，可测试连接', [
          h('div', { class: 'model-fields' }, [input('API 基础地址', 'baseUrl', { type: 'url', maxlength: 500, value: current.baseUrl, placeholder: 'https://api.example.com/v1' }),
            input('模型名称', 'modelName', { maxlength: 120, value: current.modelName, placeholder: '填写服务商提供的模型名称' }),
            ...keyFields('API Key', 'apiKey', current.hasApiKey, 'clearApiKey')]),
          h('p', { class: 'model-field-help' }, '使用 OpenAI 兼容地址，通常以 /v1 结尾。密钥留空保留原值；无鉴权的自托管服务可留空。'),
          h('footer', { class: 'model-form-actions' }, [h('button', { type: 'submit', class: 'primary', disabled: busy.value }, '保存聊天配置'),
            action('测试已保存的聊天配置', 'chat', async () => { notice.value = (await api('/model-settings/tests', 'POST')).message }, Boolean(current.modelName))]),
          ...feedback('chat'),
        ]),
      ])
    }
    function retrievalPanel() {
      const current = retrievalSettings.value
      const configured = Boolean(current.embeddingModel && current.rerankModel)
      return h('section', { class: 'model-config-card', style: activePanel.value === 'retrieval' ? undefined : { display: 'none' }, 'aria-label': '知识检索配置' }, [
        h('header', { class: 'model-card-heading' }, [h('div', [h('h2', '知识检索'), h('p', '可选增强：Embedding 查找文档片段，Rerank 对结果重排。关闭时使用本地 BM25。')]), h('span', { class: 'model-state' }, current.enabled ? '混合检索已启用' : '本地检索')]),
        settingsForm('retrieval', retrievalSettings, '/retrieval-settings',
          values => formValues(values,
            ['embeddingBaseUrl', 'embeddingModel', 'embeddingKey', 'rerankUrl', 'rerankModel', 'rerankKey'],
            ['enabled', 'clearEmbeddingKey', 'clearRerankKey'], ['candidateCount', 'finalCount', 'minRerankScore']),
          '知识检索配置已保存，更换 Embedding 服务后将建立对应向量缓存', [
          h('label', { class: 'model-enable model-checkbox' }, [h('input', { name: 'enabled', type: 'checkbox', checked: current.enabled }), '启用混合检索（向量 + BM25 + Rerank）']),
          h('div', { class: 'model-service-grid' }, [
            h('fieldset', [h('legend', 'Embedding · 向量模型'), input('API 基础地址', 'embeddingBaseUrl', { type: 'url', value: current.embeddingBaseUrl, maxlength: 500, placeholder: 'https://api.example.com/v1' }),
              input('模型名称', 'embeddingModel', { value: current.embeddingModel, maxlength: 200, placeholder: '例如 BAAI/bge-m3' }), ...keyFields('Embedding Key', 'embeddingKey', current.hasEmbeddingKey, 'clearEmbeddingKey')]),
            h('fieldset', [h('legend', 'Rerank · 重排模型'), input('完整 API 地址（含 /rerank）', 'rerankUrl', { type: 'url', value: current.rerankUrl, maxlength: 500, placeholder: 'https://api.example.com/v1/rerank' }),
              input('模型名称', 'rerankModel', { value: current.rerankModel, maxlength: 200, placeholder: '例如 BAAI/bge-reranker-v2-m3' }), ...keyFields('Rerank Key', 'rerankKey', current.hasRerankKey, 'clearRerankKey')]),
          ]),
          h('details', { class: 'model-advanced' }, [h('summary', '高级检索参数'), h('div', { class: 'retrieval-parameters' }, [
            input('每路召回候选数', 'candidateCount', { type: 'number', min: 5, max: 50, step: 1, value: current.candidateCount }),
            input('最终片段数', 'finalCount', { type: 'number', min: 1, max: 10, step: 1, value: current.finalCount }),
            input('最低重排分数', 'minRerankScore', { type: 'number', min: 0, max: 1, step: '0.01', value: current.minRerankScore }),
          ]), h('p', { class: 'model-field-help' }, '默认每路20条，合并去重后重排取5条。最低分数按服务商口径调整。')]),
          h('p', { class: 'model-field-help' }, '文档片段将发送至以上服务；两套密钥与聊天模型独立保存。连接测试使用已保存的配置。'),
          h('footer', { class: 'model-form-actions' }, [h('button', { type: 'submit', class: 'primary', disabled: busy.value }, '保存检索配置'),
            action('测试已保存的检索配置', 'retrieval', async () => { const result = await api('/retrieval-settings/tests', 'POST'); notice.value = result.message + ' · 向量维度 ' + result.dimensions }, configured)]),
          ...feedback('retrieval'),
        ]),
        h('details', { class: 'model-maintenance' }, [h('summary', '文档向量维护'), h('p', '更换模型或需要重新生成向量时，对当前有权访问的文档重建索引。'),
          action('重建文档向量', 'retrieval', async () => { const report = await api('/knowledge-indexes?rebuildVectors=true', 'POST'); notice.value = '索引更新完成 · ' + report.reduce((sum, item) => sum + (item.vectorChunks || 0), 0) + ' 个向量片段' }, configured && current.enabled)]),
      ])
    }
    function settingsView() {
      if (!settings.value || !retrievalSettings.value) return [h('p', { role: 'status' }, busy.value ? '正在加载配置…' : '配置尚未加载'), ...feedback(activePanel.value), action('重新加载配置', activePanel.value, load)]
      return [

        h('nav', { class: 'model-config-nav', 'aria-label': '模型配置分类' }, [['chat', '聊天模型', '助手与审阅共用'], ['retrieval', '知识检索', '可选 · 文档召回与重排']].map(([key, title, description]) => h('button', {
          type: 'button', 'aria-pressed': activePanel.value === key, onClick: () => { activePanel.value = key },
        }, [h('strong', title), h('span', description)]))),
        chatPanel(), retrievalPanel(),
      ]
    }
    return () => h('section', { class: props.mode === 'model-settings' ? 'model-settings-page' : 'assistant-page' }, props.mode === 'model-settings' ? settingsView() : [h(AssistantChat, { account: props.account })])
  },
}
