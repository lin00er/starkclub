import { createElement as h, useEffect, useState } from 'react'

import{prepareApplication}from'./application-form.js'
import { encodeAttachment } from './attachment.js'
import {clubApiUrl} from './club-scope.js'

const labels = { applied: '待面试', interviewed: '已面试', accepted: '已录取', rejected: '未录取' }

export default function Recruitment({ departments = [], department = '', onDepartmentChange = () => {} }) {
  const [chosen,setChosen]=useState([])
  useEffect(()=>{const id=typeof department==='object'?department.id:department;if(id)setChosen(current=>[...new Set([...current,String(id)])])},[department])
  const [lookupCode, setLookupCode] = useState('')
  const [status, setStatus] = useState('')
  const [feedbackTarget,setFeedbackTarget]=useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [fields, setFields] = useState(null)

  useEffect(() => {
    const controller = new AbortController()
    fetch(clubApiUrl('/api/recruitment-forms/current'), { signal: controller.signal })
      .then(response => response.json())
      .then(result => {
        if (result.code !== 0) throw new Error('招新表单暂时无法加载')
        setFields(result.data)
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('招新表单暂时无法加载，请刷新后重试')
      })
    return () => controller.abort()
  }, [])

  async function submit(event, path, complete) {
    event.preventDefault()
    if(busy)return
    const form = event.currentTarget
    setBusy(true)
    setError('')
    setFeedbackTarget(path)
    try {
      const values = new FormData(form)
      let payload
      if(path==='recruitment-applications'){
        payload=await prepareApplication(values,fields,departments,text=>window.confirm(text),encodeAttachment)
        if(!payload)return
      }else payload={code:values.get('code')}
      const response = await fetch(clubApiUrl('/api/' + path), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const result = await response.json()
      if (!response.ok || result.code !== 0) throw new Error(result.msg || '请检查填写内容')
      complete(result.data)
    } catch (failure) {
      setError(failure.message)
    } finally {
      setBusy(false)
    }
  }

  return h('section', { className: 'recruitment', id: 'recruitment' },
    h('div', null,
    h('h2', null, '社团招新'),
    h('form', { onSubmit: event => submit(event, 'recruitment-applications', data => {
      setLookupCode(data.lookupCode)
      setStatus('')
    }) },
      h('label', null, '姓名', h('input', { name: 'displayName', required: true, maxLength: 80 })),
      h('label', null, '联系方式', h('input', { name: 'contact', required: true, maxLength: 120 })),
      h('div',{className:'application-two-columns'},
        h('label',null,'学院',h('input',{name:'college',required:true,maxLength:120,autoComplete:'organization',placeholder:'例如：计算机学院'})),
        h('label',null,'专业',h('input',{name:'major',required:true,maxLength:120,placeholder:'填写你所学的专业'}))),
      departments.length?h('fieldset',{className:'department-options'},h('legend',null,'想加入的部门 · 可多选'),...departments.map(item=>h('label',{key:item.id,className:chosen.includes(String(item.id))?'chosen':''},h('input',{type:'checkbox',name:'departmentIds',value:item.id,checked:chosen.includes(String(item.id)),onChange:event=>setChosen(current=>event.target.checked?[...current,String(item.id)]:current.filter(id=>id!==String(item.id)))}),h('span',null,item.name)))):h('p',null,'暂未开放部门招新，请稍后再来。'),
      h('label', null, '自我介绍', h('textarea', { name: 'introduction', required:true,placeholder:'说说你的兴趣、经历，以及想尝试的事情。', maxLength: 3000 })),
      ...(fields || []).map((field, index) => h('label', { key: field.label },
        field.label, h('input', { name: 'field-' + index, required: field.required, maxLength: 2000 }))),
      h('label', null, '上传简历（必填，PDF、DOCX、文本、XLSX或图片，最多 3 MB）', h('input', {
        name: 'attachment', type: 'file', required:true, accept: '.pdf,.txt,.md,.png,.jpg,.jpeg,.webp,.docx,.xlsx',
      })),
      h('button', { disabled: busy || fields === null || !departments.length }, '提交报名'),
      feedbackTarget==='recruitment-applications' && (lookupCode || error) ? h('div', {className:'submission-feedback '+(error?'failed':'success'),role:error?'alert':'status'},error || ['报名已提交，请保存查询码 ',h('strong',null,lookupCode)]):null,
    ),

    ),
    h('div', null,
    h('h2', null, '查询报名进度'),
    h('form', { onSubmit: event => {
      setStatus('')
      submit(event, 'application-status', data => setStatus(labels[data.status]))
    } },
      h('label', null, '查询码', h('input', { name: 'code', required: true, maxLength: 120 })),
      h('button', { disabled: busy }, '查询'),
    ),
    status && h('p', { role: 'status' }, status),
    ),
    error && h('p', { role: 'alert' }, error),
  )
}
