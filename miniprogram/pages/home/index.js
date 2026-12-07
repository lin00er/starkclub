const { apiBaseUrl } = require('../../config.js')
let token = ''

function chooseAttachment(forLoan = false, forResume = false) {
  return new Promise((resolve, reject) => {
    wx.chooseMessageFile({
      count: 1, type: 'all', extension: ['pdf', 'png', 'jpg', 'jpeg', 'txt', 'docx', 'xlsx',
        ...(forResume ? ['webp','md'] : []),
        ...(forLoan ? ['gif','webp','md','csv','pptx','mp3','wav','m4a','mp4','webm'] : [])],
      success: ({ tempFiles }) => {
        const file = tempFiles[0]
        if (!file || file.size > 3 * 1024 * 1024) {
          reject(new Error('请选择不超过 3 MB 的附件'))
          return
        }
        wx.getFileSystemManager().readFile({
          filePath: file.path, encoding: 'base64',
          success: ({ data }) => resolve({ name: file.name, base64: data }),
          fail: () => reject(new Error('无法读取附件')),
        })
      },
      fail: () => reject(new Error('未选择附件')),
    })
  })
}

function request(path, method = 'GET', data) {
  return new Promise((resolve, reject) => {
    wx.request({
      url: apiBaseUrl + '/api' + path,
      method,
      data,
      timeout: 15000,
      header: token ? { Authorization: 'Bearer ' + token } : {},
      success: ({ statusCode, data: result }) => {
        if (statusCode === 401) token = ''
        if (statusCode < 300 && result && result.code === 0) resolve(result.data)
        else reject(Object.assign(new Error(result && result.msg || '请求失败，请检查填写内容'), { status: statusCode }))
      },
      fail: () => reject(new Error('无法连接社团服务')),
    })
  })
}

Page({
  data: { club: null, error: '', notice: '', busy: false, memberId: null, loanReviewers: [], expenseReviewers: [], tasks: [], activities: [], notifications: [],
    fields: [], attachments: {}, documents: [], inventory: [], loans: [], expenses: [], polls: [], reimbursementPermission: {},
    applicationDepartments:[],moduleErrors: [], subscriptionOptions: {}, feedbackKey: '',
  },

  onLoad(options = {}) { this.pendingNotificationId = /^\d+$/.test(options.notificationId || '') ? options.notificationId : ''; this.loadClub() },

  async run(action) {
    if (this.data.busy) return
    this.setData({ busy: true, error: '', notice: '' })
    try { await action() }
    catch (error) {
      if (!token) this.attachments = {}
      this.setData({ error: error.message, ...(token ? {} : {
        memberId: null, loanReviewers: [], expenseReviewers: [], tasks: [], activities: [], notifications: [], documents: [], inventory: [], loans: [], expenses: [], polls: [], attachments: {}, moduleErrors: [], reimbursementPermission: {},
      }) })
    }
    finally { this.setData({ busy: false }) }
  },

  loadClub() {
    this.run(async () => {
      const [club, fields,page] = await Promise.all([request('/clubs/current'), request('/recruitment-forms/current'),request('/recruitment-page')])
      this.setData({ club, fields,applicationDepartments:page?.departments||[] })
    })
  },

  apply(event) {
    this.setData({ feedbackKey: 'application' })
    this.run(async () => {
      const values = event.detail.value
      const answers = Object.fromEntries(this.data.fields.map((field, index) => [field.label, values['field-' + index]]))
      if(!values.displayName?.trim()||!values.contact?.trim()||!values.college?.trim()||!values.major?.trim()||!values.introduction?.trim()||!values.departmentIds?.length||!this.attachments?.application)throw new Error('请填写全部报名资料、选择部门并上传简历')
      const confirm=await new Promise(resolve=>wx.showModal({title:'确认报名资料',content:values.displayName+' · '+values.college+' / '+values.major+'\n意向部门：'+values.departmentIds.map(id=>this.data.applicationDepartments.find(item=>String(item.id)===String(id))?.name||'失效部门').join('、')+'\n联系方式：'+values.contact+'\n确认后提交给招新负责人。',success:result=>resolve(result.confirm),fail:()=>resolve(false)}))
      if(!confirm)return
      const data = await request('/recruitment-applications', 'POST', {
        displayName: values.displayName, contact: values.contact, introduction: values.introduction,college:values.college,major:values.major,departmentIds:values.departmentIds.map(Number),confirmed:true,
        answers, attachment: this.attachments?.application,
      })
      this.clearAttachment('application')
      this.setData({ notice: '报名成功，请保存查询码 ' + data.lookupCode })
    })
  },

  lookup(event) {
    this.run(async () => {
      const data = await request('/application-status', 'POST', event.detail.value)
      const states = { applied: '待面试', interviewed: '已面试', accepted: '已录取', rejected: '未录取' }
      this.setData({ notice: states[data.status] })
    })
  },

  login(event) {
    this.run(async () => {
      const login = await new Promise((resolve, reject) => {
        wx.login({ success: resolve, fail: () => reject(new Error('微信登录失败')) })
      })
      const data = await request('/member-sessions', 'POST', {
        code: login.code, invitation: event.detail.value.invitation,
      })
      token = data.token
      this.setData({ memberId: data.memberId })
      await this.refresh()
    })
  },

  passwordLogin(event) {
    const credentials = event.detail.value
    this.run(async () => {
      const data = await request('/member-password-sessions', 'POST', credentials)
      token = data.token
      this.setData({ memberId: data.memberId })
      await this.refresh()
    })
  },

  recoveryInput(event){this.setData({[event.currentTarget.dataset.field]:event.detail.value})},

  recoverPassword(event) {
    const values=event.detail.value
    this.run(async()=>{
      if(!values.newPassword || values.newPassword.length<8 || values.newPassword!==values.confirmPassword)throw new Error('新密码需8～128位，且两次输入一致')
      const login=await new Promise((resolve,reject)=>wx.login({success:resolve,fail:()=>reject(new Error('微信验证失败'))}))
      const result=await request('/account-recoveries/wechat','POST',{...values,code:login.code})
      token='';this.setData({memberId:null,loanReviewers:[],expenseReviewers:[],notice:result.message+'，账号：'+(result.memberUsername||result.username),recoveryPassword:'',recoveryConfirmation:'',tasks:[],activities:[],documents:[],loans:[],expenses:[],notifications:[],attachments:{}})
    })
  },

  changeAccount(event) {
    const values=event.detail.value
    this.run(async()=>{
      const payload={currentPassword:values.currentPassword}
      if(values.username)payload.username=values.username
      if(values.newPassword){payload.newPassword=values.newPassword;payload.confirmPassword=values.confirmPassword}
      const result=await request('/account-settings','PUT',payload)
      token='';this.setData({memberId:null,loanReviewers:[],expenseReviewers:[],notice:result.message,accountFormKey:Date.now(),tasks:[],activities:[],documents:[],loans:[],expenses:[],notifications:[]})
    })
  },

  async refresh(only) {
    const sessionToken = token
    const labels = { pending: '待接收', doing: '进行中', review: '待验收', done: '已完成', rejected: '退回补交' }
    const ledgerLabels = { pending: '待审批', approved: '已批准', rejected: '已退回', paid: '已付款', returned: '已归还' }
    const modules = [
      ['tasks', '任务', '/tasks', items => items.map(item => ({ ...item, statusLabel: labels[item.status], dueLabel: new Date(item.deadline * 1000).toLocaleString() }))],
      ['activities', '活动', '/activities', items => items.map(item => ({ ...item, startLabel: new Date(item.start_at * 1000).toLocaleString() }))],
      ['notifications', '通知', '/notifications', items => items],
      ['subscriptionOptions', '微信订阅', '/wechat-subscription-options', item => item],
      ['documents', '知识库', '/documents', items => items.map(item => ({ ...item, fileType: item.name.split('.').pop().toLowerCase() }))],
      ['reimbursementPermission', '报销权限', '/reimbursement-permissions/current', item => item],
      ['inventory', '物资', '/inventory', items => items],
      ['loanReviewers', '借用审核人', '/approval-reviewers?kind=loans', items => items],
      ['expenseReviewers', '报销审核人', '/approval-reviewers?kind=expenses', items => items],
      ['loans', '借用', '/loans', items => items.map(item => ({ ...item, statusLabel: ledgerLabels[item.status],
        returnLabel: item.return_deadline ? new Date(item.return_deadline * 1000).toLocaleString() : '历史记录未填写' }))],
      ['expenses', '报销', '/reimbursements', items => items.map(item => ({ ...item, statusLabel: ledgerLabels[item.status],
        amountLabel: (item.amount_cents / 100).toFixed(2), attachmentType: (item.attachment_name || '').split('.').pop().toLowerCase(),
        files: (item.files || []).map(file => ({ ...file, fileType: file.name.split('.').pop().toLowerCase() })),
      }))],
      ['polls', '投票', '/polls', items => items.map(poll => ({ ...poll, options: poll.choices.map((label, index) => ({
        label, index, count: poll.counts ? poll.counts[index] : 0,
      })) }))],
    ].filter(([key]) => !only || key === only)
    const results = await Promise.allSettled(modules.map(async ([key, label, path, transform]) => ({ key, label, items: transform(await request(path)) })))
    // 任一接口确认会话失效后，禁止其他并发成功响应重新填回旧账号数据。
    if (!token || token !== sessionToken || results.some(result => result.status === 'rejected' && result.reason.status === 401)) {
      throw new Error('登录已失效，请重新登录')
    }
    const updates = {}
    const failures = (this.data.moduleErrors || []).filter(item => only && item.key !== only)
    results.forEach((result, index) => {
      const [key, label] = modules[index]
      if (result.status === 'fulfilled') updates[key] = result.value.items
      else failures.push({ key, message: label + '加载失败：' + result.reason.message + '。若仍显示旧数据，请重试。' })
    })
    this.setData({ ...updates, moduleErrors: failures })
    if(this.pendingNotificationId && this.data.notifications.some(item=>String(item.id)===this.pendingNotificationId)){
      const target=this.pendingNotificationId;this.pendingNotificationId=''
      wx.pageScrollTo({selector:'#notice-'+target,duration:200})
    }
  },

  refreshMember() { this.run(() => this.refresh()) },
  retryModule(event) { this.run(() => this.refresh(event.currentTarget.dataset.key)) },

  openNotification(event) {
    const { type, id } = event.currentTarget.dataset
    const prefixes = { tasks: 'task', activities: 'activity', loans: 'loan', reimbursements: 'expense' }
    if (prefixes[type]) wx.pageScrollTo({ selector: '#' + prefixes[type] + '-' + id, duration: 200,
      fail: () => this.setData({ notice: '对应记录可能已归档，请刷新相关模块后查看。' }),
    })
  },

  acceptTask(event) {
    this.run(async () => {
      await request('/tasks/' + event.currentTarget.dataset.id + '/status', 'PUT', { status: 'doing' })
      await this.refresh()
    })
  },

  submitTask(event) {
    this.run(async () => {
      const taskId = event.currentTarget.dataset.id
      await request('/tasks/' + taskId + '/status', 'PUT', {
        status: 'review', text: event.detail.value.text, attachment: this.attachments?.['task' + taskId],
      })
      this.clearAttachment('task' + taskId)
      await this.refresh()
    })
  },

  subscribeMessages() {
    const options=this.data.subscriptionOptions || {}
    if(!options.bound){this.setData({error:'请先使用微信成员登录绑定微信，再订阅提醒'});return}
    if(!options.templateIds?.length){this.setData({error:'社长尚未启用微信提醒，请联系社长配置'});return}
    this.run(async()=>{
      const result=await new Promise((resolve,reject)=>wx.requestSubscribeMessage({tmplIds:options.templateIds,success:resolve,fail:()=>reject(new Error('未完成微信订阅授权'))}))
      for(const templateId of options.templateIds) await request('/wechat-subscriptions','POST',{templateId,accepted:result[templateId]==='accept'})
      this.setData({notice:result[options.templateIds[0]]==='accept'?'订阅成功，授权额度用完后需再次订阅':'未授权订阅，仍可在站内查看通知'})
    })
  },

  scan() {
    this.run(async () => {
      const result = await new Promise((resolve, reject) => {
        wx.scanCode({ onlyFromCamera: true, scanType: ['qrCode'], success: resolve,
          fail: () => reject(new Error('未完成扫码')) })
      })
      const position = await new Promise((resolve, reject) => wx.getLocation({ type: 'wgs84', isHighAccuracy: true, success: resolve, fail: () => reject(new Error('签到需要授权定位，请在小程序设置中允许获取位置')) }))
      await request('/activities/check-ins', 'POST', { code: result.result, latitude: position.latitude, longitude: position.longitude, accuracy: position.accuracy })
      this.setData({ notice: '签到成功' })
    })
  },

  selectAttachment(event) {
    const key = event.currentTarget.dataset.key
    this.run(async () => {
      const attachment = await chooseAttachment(key.startsWith('loan'), key === 'application')
      this.attachments = { ...this.attachments, [key]: attachment }
      this.setData({ ['attachments.' + key]: attachment.name })
    })
  },

  clearAttachment(key) {
    if (this.attachments) delete this.attachments[key]
    this.setData({ ['attachments.' + key]: '' })
  },

  openFile(event) {
    const path = event.currentTarget.dataset.path
    const type = event.currentTarget.dataset.type
    this.run(async () => {
      const result = await new Promise((resolve, reject) => {
        wx.downloadFile({
          url: apiBaseUrl + '/api' + path,
          header: { Authorization: 'Bearer ' + token },
          success: resolve, fail: () => reject(new Error('文件下载失败')),
        })
      })
      if (result.statusCode !== 200) throw new Error('无法访问该文件')
      if (['png', 'jpg', 'jpeg'].includes(type)) wx.previewImage({ urls: [result.tempFilePath] })
      else if (['pdf', 'docx', 'xlsx'].includes(type)) wx.openDocument({ filePath: result.tempFilePath, fileType: type, showMenu: true })
      else wx.saveFile({ tempFilePath: result.tempFilePath, success: () => this.setData({ notice: '文件已保存' }) })
    })
  },

  borrow(event) {
    this.setData({ feedbackKey: 'loan' + event.detail.value.resourceId })
    const { resourceId, quantity, purpose, returnDate } = event.detail.value
    this.run(async () => {
      const returnDeadline = new Date(returnDate + 'T23:59:59').getTime() / 1000
      if (!returnDate || !Number.isFinite(returnDeadline) || returnDeadline <= Date.now() / 1000) throw new Error('请填写有效的未来归还日期，格式为 YYYY-MM-DD')
      if (!Number(event.detail.value.reviewerId)) throw new Error('请选择借用审核人')
      const key = 'loan' + resourceId
      await request('/loans', 'POST', { reviewerId: Number(event.detail.value.reviewerId) || null, resourceId: Number(resourceId), quantity: Number(quantity), purpose, returnDeadline,
        attachments: this.attachments?.[key] ? [this.attachments[key]] : [] })
      this.clearAttachment(key)
      await this.refresh()
      this.setData({ notice: '借用申请已提交' })
    })
  },

  borrowBatch(event){
    this.setData({feedbackKey:'loan-batch'})
    const values=event.detail.value
    this.run(async()=>{
      if(!Number(values.reviewerId))throw new Error('请选择借用审核人')
      const resources=values.resources||[]
      if(!resources.length)throw new Error('请勾选要借用的物资')
      const returnDeadline=new Date(values.returnDate+'T23:59:59').getTime()/1000
      if(!Number.isFinite(returnDeadline)||returnDeadline<=Date.now()/1000)throw new Error('请填写有效的未来归还日期')
      const items=resources.map(id=>({resourceId:Number(id),quantity:Number(values['qty-'+id])}))
      if(items.some(item=>!Number.isInteger(item.quantity)||item.quantity<1))throw new Error('请为每项物资填写正整数数量')
      const result=await request('/loan-application-batches','POST',{reviewerId:Number(values.reviewerId)||null,items,purpose:values.purpose,returnDeadline,attachments:this.attachments?.['loan-batch']?[this.attachments['loan-batch']]:[]})
      this.clearAttachment('loan-batch');await this.refresh();this.setData({notice:'已提交 '+result.count+' 项借用申请'})
    })
  },

  reimburse(event) {
    this.setData({ feedbackKey: 'reimbursement' })
    const { amount, purpose, activityId, expenseStartDate, expenseEndDate } = event.detail.value
    this.run(async () => {
      if (!Number(event.detail.value.reviewerId)) throw new Error('请选择报销审核人')
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expenseStartDate || '') || !/^\d{4}-\d{2}-\d{2}$/.test(expenseEndDate || '') || expenseEndDate < expenseStartDate) throw new Error('请填写有效的事务起止日期')
      await request('/reimbursements', 'POST', {
        reviewerId: Number(event.detail.value.reviewerId) || null, amountCents: Math.round(Number(amount) * 100), purpose, activityId: Number(activityId) || null,
        expenseStartDate, expenseEndDate,
        attachment: this.attachments?.reimbursement,
      })
      this.clearAttachment('reimbursement')
      await this.refresh()
      this.setData({ notice: '报销申请已提交' })
    })
  },

  vote(event) {
    const { id, choice } = event.currentTarget.dataset
    this.run(async () => {
      await request('/polls/' + id + '/votes', 'POST', { choice: Number(choice) })
      this.setData({ notice: '投票已提交' })
    })
  },

  reviewExpense(event) {
    const id = Number(event.currentTarget.dataset.id)
    const { decision, reason } = event.detail.value
    this.run(async () => {
      if (decision === 'rejected' && !reason.trim()) throw new Error('请填写驳回理由')
      await request('/reimbursements/' + id + '/status', 'PUT', { status: decision, reason })
      await this.refresh()
      this.setData({ notice: '审核结果已保存' })
    })
  },

  readNotification(event) {
    this.run(async () => {
      await request('/notifications/' + event.currentTarget.dataset.id, 'PUT')
      await this.refresh()
    })
  },
})
