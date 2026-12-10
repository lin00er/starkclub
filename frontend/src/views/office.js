import {clubApiUrl} from '../club-scope.js'
import { h, onMounted, ref } from 'vue'
import { api } from '../api/index.js'
import { onPageRefresh } from '../components/page-refresh.js'

export default {
  props: { account: { type: Object, required: true } },
  setup(props) {
    const tab = ref('metrics')
    const data = ref({})
    const error = ref('')
    const busy = ref(false)
    const owner = props.account.role === 'president'

    async function refresh() {
      const routes = ['review-metrics', 'polls', 'clubs/current']
      const values = await Promise.all(routes.map(path => api('/' + path)))
      data.value = Object.fromEntries(routes.map((route, index) => [route, values[index]]))
    }

    async function run(action) {
      if (busy.value) return
      busy.value = true
      error.value = ''
      try { await action() } catch (failure) { error.value = failure.message }
      finally { busy.value = false }
    }
    onPageRefresh(() => run(refresh))

    function button(label, action) {
      return h('button', { type: 'button', disabled: busy.value, onClick: () => run(action) }, label)
    }

    function input(label, name, properties = {}) {
      return h('label', [label, h('input', { name, required: true, ...properties })])
    }

    function form(fields, label, action, reset = true) {
      return h('form', { onSubmit: event => {
        event.preventDefault()
        const element = event.currentTarget
        const values = new FormData(element)
        run(async () => {
          await action(values)
          if (reset) element.reset()
          await refresh()
        })
      } }, [...fields, h('button', { disabled: busy.value }, label)])
    }

    function polls() {
      return h('section', [
        h('h2', '匿名投票'),
        owner ? form([
          input('题目', 'title', { maxlength: 160 }),
          h('label', ['类型', h('select', { name: 'kind' }, [
            h('option', { value: 'time' }, '时间投票'), h('option', { value: 'opinion' }, '意见投票'),
          ])]),
          h('label', ['选项（每行一项）', h('textarea', { name: 'choices', required: true })]),
          input('结束时间', 'endsAt', { type: 'datetime-local' }),
        ], '发布投票', values => api('/polls', 'POST', {
          title: values.get('title'), kind: values.get('kind'),
          choices: values.get('choices').split(/\r?\n/).map(item => item.trim()).filter(Boolean),
          endsAt: new Date(values.get('endsAt')).getTime() / 1000,
        })) : null,
        ...(data.value.polls || []).map(item => h('article', { key: item.id }, [
          h('h3', item.title),
          h('ul', item.choices.map((choice, index) => h('li', { key: choice }, [
            choice,
            item.closed ? ' · ' + item.counts[index] + ' 票' : button('投票', async () => {
              await api('/polls/' + item.id + '/votes', 'POST', { choice: index })
              await refresh()
            }),
          ]))),
        ])),
      ])
    }

    function settings() {
      const club = data.value['clubs/current']
      if (!club) return null
      return h('section', [
        h('h2', '社团设置'),
        form([
          input('社团名称', 'name', { value: club.name, maxlength: 100 }),
          h('label', ['社团介绍', h('textarea', { name: 'description', value: club.description, maxlength: 5000 })]),
          h('label', ['成果墙（每行一项）', h('textarea', { name: 'achievements', value: (club.achievements || []).join('\n') })]),
        ], '保存公开资料', values => api('/clubs/current', 'PUT', {
          name: values.get('name'), description: values.get('description'),
          achievements: values.get('achievements').split(/\r?\n/).map(item => item.trim()).filter(Boolean),
        }), false),
        h('h3', '换届交接'),
        h('a', { href: clubApiUrl('/api/club-archives/current') }, '下载社团归档'),
        form([
          input('继任部长成员编号', 'memberId', { type: 'number', min: 1 }),
        ], '移交社长权限', async values => {
          if (!window.confirm('移交后你的后台会话将退出，确认移交？')) return
          await api('/club-handovers', 'POST', { memberId: Number(values.get('memberId')), confirmed: true })
          window.location.reload()
        }),
      ])
    }

    return () => h('section', [
      h('nav', [
        ...[['metrics', '评优参考'], ['polls', '匿名投票'],
          ...(owner ? [['settings', '社团设置']] : [])]
          .map(([id, label]) =>
          h('button', { onClick: () => { tab.value = id } }, label)),

      ]),
      error.value ? h('p', { role: 'alert' }, error.value) : null,
      tab.value === 'metrics' ? h('section', [
        h('h2', '评优参考'),
        h('ul', (data.value['review-metrics'] || []).map(item => h('li', { key: item.id },
          item.display_name + ' · 完成任务 ' + item.completed_tasks + ' 项'))),
      ]) : null,
      tab.value === 'polls' ? polls() : null,
      tab.value === 'settings' && owner ? settings() : null,
    ])
  },
}
