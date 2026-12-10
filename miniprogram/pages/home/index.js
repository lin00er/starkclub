const { apiBaseUrl } = require('../../config.js')
let token = ''

function chooseAttachment(forLoan = false) {
  return new Promise((resolve, reject) => {
    wx.chooseMessageFile({
      count: 1, type: 'all', extension: ['pdf', 'png', 'jpg', 'jpeg', 'txt', 'docx', 'xlsx',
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

function memberData() {
  return { memberId: null, loanReviewers: [], expenseReviewers: [], returnReviewers: [], disposalReviewers: [], documentReviewers: [],
    tasks: [], activities: [], notifications: [], documents: [], inventory: [], loans: [], expenses: [], returns: [], returnableCount: 0,
    todos: {}, applicationRecords: [], pendingReviewCount: 0, attachments: {}, moduleErrors: [], subscriptionOptions: {}, feedbackKey: '', activeApplication: null,
    inventoryLocations: ['全部地点'], inventoryLocation: '全部地点', disposalLocation: '全部地点', inventorySearch: '', section: 'todos', applicationType: 'borrow',
    applicationOpen: false, expandedTasks: {}, expandedRecords: {}, expandedActivities: {}, historyPanels: {}, minePanel: '',
    reviewerSelections: {}, dateValues: {}, selectedLoanMap: {}, selectedLoanCount: 0, taskFilter: 'active', recordFilter: 'recent',
    taskOpenCount: 0, pendingApplicationCount: 0, unreadCount: 0, visibleTaskCount: 0 }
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
  data: { ...memberData(), club: null, error: '', notice: '', busy: false, feedbackKey: '', loginMode: 'password', recoveryOpen: false,
    sections: [{ key: 'todos', label: '待办', icon: 'todos' }, { key: 'applications', label: '申请', icon: 'applications' }, { key: 'attendance', label: '签到', icon: 'scan' }, { key: 'mine', label: '我的', icon: 'user' }],
    applicationTypes: [
      { key: 'borrow', label: '物资借用', description: '选择物资，按需借用', icon: 'box', color: 'purple' },
      { key: 'return', label: '物资归还', description: '上传凭证，归还物资', icon: 'return', color: 'mint' },
      { key: 'expense', label: '经费报销', description: '提交费用与报销凭证', icon: 'wallet', color: 'orange' },
      { key: 'disposal', label: '废弃申请', description: '登记损坏与废弃原因', icon: 'disposal', color: 'blue' },
      { key: 'document', label: '资料上传', description: '把部门资料妥善归档', icon: 'document', color: 'purple' },
    ],
  },

  onLoad(options = {}) {
    const now = new Date()
    this.setData({ todayDate: [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-'),
      dateLabel: (now.getMonth() + 1) + '月' + now.getDate() + '日 · ' + ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][now.getDay()] })
    this.pendingNotificationId = /^\d+$/.test(options.notificationId || '') ? options.notificationId : ''; this.loadClub()
  },

  onPageScroll(event) { this.currentScrollTop = event.scrollTop },

  async run(action) {
    if (this.data.busy) return
    this.setData({ busy: true, error: '', notice: '' })
    try { await action() }
    catch (error) {
      if (!token) this.attachments = {}
      this.setData({ error: error.message, ...(token ? {} : memberData()) })
    }
    finally { this.setData({ busy: false }) }
  },

  loadClub() {
    this.run(async () => {
      this.setData({ club: await request('/clubs/current') })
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
      this.attachments = {}; this.sectionScrolls = {}; this.currentScrollTop = 0
      this.setData(memberData())
      this.setData({ memberId: data.memberId })
      await this.refresh()
    })
  },

  passwordLogin(event) {
    const credentials = event.detail.value
    this.run(async () => {
      const data = await request('/member-password-sessions', 'POST', credentials)
      token = data.token
      this.attachments = {}; this.sectionScrolls = {}; this.currentScrollTop = 0
      this.setData(memberData())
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
      token='';this.attachments={};this.setData({...memberData(),notice:result.message+'，账号：'+(result.memberUsername||result.username),recoveryPassword:'',recoveryConfirmation:''})
    })
  },

  changeAccount(event) {
    const values=event.detail.value
    this.run(async()=>{
      const payload={currentPassword:values.currentPassword}
      if(values.username)payload.username=values.username
      if(values.newPassword){payload.newPassword=values.newPassword;payload.confirmPassword=values.confirmPassword}
      const result=await request('/account-settings','PUT',payload)
      token='';this.attachments={};this.setData({...memberData(),notice:result.message,accountFormKey:Date.now()})
    })
  },

  async refresh(only) {
    const sessionToken = token
    const labels = { pending: '待接收', doing: '进行中', review: '待验收', done: '已完成', rejected: '退回补交' }
    const ledgerLabels = { pending: '待审批', approved: '已批准', rejected: '已退回', paid: '已付款', returned: '已归还' }
    const modules = [
      ['tasks', '任务', '/tasks', items => items.filter(item => item.assignee_id == null || item.assignee_id === this.data.memberId).map(item => ({ ...item, statusLabel: labels[item.status], dueLabel: new Date(item.deadline * 1000).toLocaleString() }))],
      ['activities', '活动', '/activities', items => items.map(item => ({ ...item, startLabel: new Date(item.start_at * 1000).toLocaleString() }))],
      ['notifications', '通知', '/notifications', items => items],
      ['subscriptionOptions', '微信订阅', '/wechat-subscription-options', item => item],
      ['documents', '知识库', '/documents', items => items.map(item => ({ ...item, fileType: item.name.split('.').pop().toLowerCase() }))],
      ['todos', '待办与申请进度', '/my-todos', item => item],
      ['inventory', '物资', '/inventory', items => items.filter(item => item.available > 0)],
      ['loanReviewers', '借用审核人', '/approval-reviewers?kind=loans', items => items],
      ['expenseReviewers', '报销审核人', '/approval-reviewers?kind=expenses', items => items],
      ['returnReviewers', '归还审核人', '/approval-reviewers?kind=returns', items => items],
      ['disposalReviewers', '废弃审核人', '/approval-reviewers?kind=disposals', items => items],
      ['documentReviewers', '资料审核人', '/approval-reviewers?kind=documents', items => items],
      ['returns', '归还', '/loan-returns', items => items.filter(item => item.member_id === this.data.memberId).map(item => ({ ...item, statusLabel: ledgerLabels[item.status], files: (item.files || []).map(file => ({ ...file, fileType: file.name.split('.').pop().toLowerCase() })) }))],
      ['loans', '借用', '/loans', items => items.filter(item => item.member_id === this.data.memberId).map(item => ({ ...item, statusLabel: ledgerLabels[item.status],
        returnLabel: item.return_deadline ? new Date(item.return_deadline * 1000).toLocaleString() : '历史记录未填写' }))],
      ['expenses', '报销', '/reimbursements', items => items.filter(item => item.member_id === this.data.memberId).map(item => ({ ...item, statusLabel: ledgerLabels[item.status],
        amountLabel: (item.amount_cents / 100).toFixed(2), attachmentType: (item.attachment_name || '').split('.').pop().toLowerCase(),
        files: (item.files || []).map(file => ({ ...file, fileType: file.name.split('.').pop().toLowerCase() })),
      }))],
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
    this.updateInventoryFilters()
    const todos = this.data.todos || {}
    const types = [['loans', '借用', 'borrow'], ['returns', '归还', 'return'], ['disposals', '废弃', 'disposal'], ['expenses', '报销', 'expense'], ['documents', '资料', 'document']]
    const applicationRecords = types.flatMap(([key, label, applicationType]) => (todos[key] || []).filter(item => !item.deleted_at).map(item => ({ ...item,
      recordKey: key + '-' + item.id, kindLabel: label, applicationType, statusLabel: ledgerLabels[item.status] || item.status,
      needsReturn: key === 'loans' && this.data.loans.some(loan => loan.id === item.id && loan.can_return),
    })))
    this.setData({ applicationRecords, returnableCount: this.data.loans.filter(item => item.can_return).length, pendingReviewCount: (todos.pendingReviews || []).length })
    this.updateOverview()
    if(this.pendingNotificationId && this.data.notifications.some(item=>String(item.id)===this.pendingNotificationId)){
      const target=this.pendingNotificationId;this.pendingNotificationId=''
      this.setData({ section: 'mine', minePanel: 'notifications' }, () => wx.pageScrollTo({selector:'#notice-'+target,duration:200}))
    }
  },

  refreshMember() { this.run(() => this.refresh()) },
  retryModule(event) { this.run(() => this.refresh(event.currentTarget.dataset.key)) },

  switchSection(event) {
    const section = event.currentTarget.dataset.key
    if (!this.data.sections.some(item => item.key === section) || section === this.data.section) return
    this.sectionScrolls = { ...this.sectionScrolls, [this.data.section]: this.currentScrollTop || 0 }
    this.setData({ section }, () => wx.pageScrollTo({ scrollTop: this.sectionScrolls[section] || 0, duration: 0 }))
  },
  switchApplication(event) { this.openApplication(event) },
  openApplication(event) {
    const applicationType = event.currentTarget.dataset.key
    if (!this.data.applicationTypes.some(item => item.key === applicationType)) return
    this.setData({ section: 'applications', applicationType, activeApplication: this.data.applicationTypes.find(item => item.key === applicationType), applicationOpen: true }, () => wx.pageScrollTo({ scrollTop: 0, duration: 0 }))
  },
  closeApplication() { this.setData({ applicationOpen: false }, () => wx.pageScrollTo({ scrollTop: 0, duration: 0 })) },
  toggleTask(event) { const id = event.currentTarget.dataset.id; this.setData({ expandedTasks: { ...this.data.expandedTasks, [id]: !this.data.expandedTasks[id] } }) },
  toggleRecord(event) { const id = event.currentTarget.dataset.id; this.setData({ expandedRecords: { ...this.data.expandedRecords, [id]: !this.data.expandedRecords[id] } }) },
  toggleActivity(event) { const id = event.currentTarget.dataset.id; this.setData({ expandedActivities: { ...this.data.expandedActivities, [id]: !this.data.expandedActivities[id] } }) },
  toggleHistory(event) { const key = event.currentTarget.dataset.key; this.setData({ historyPanels: { ...this.data.historyPanels, [key]: !this.data.historyPanels[key] } }) },
  toggleMine(event) { const key = event.currentTarget.dataset.key; this.setData({ minePanel: this.data.minePanel === key ? '' : key }) },
  changeTaskFilter(event) { this.setData({ taskFilter: event.currentTarget.dataset.key }); this.updateOverview() },
  changeRecordFilter() { this.setData({ recordFilter: this.data.recordFilter === 'all' ? 'recent' : 'all' }) },
  setLoginMode(event) { this.setData({ loginMode: event.currentTarget.dataset.key, recoveryOpen: false, error: '', notice: '' }) },
  toggleRecovery() { this.setData({ recoveryOpen: !this.data.recoveryOpen, error: '', notice: '' }) },
  dismissFeedback() { this.setData({ error: '', notice: '' }) },
  selectReviewer(event) {
    const { key, source } = event.currentTarget.dataset
    if (!['loanReviewers', 'returnReviewers', 'disposalReviewers', 'expenseReviewers', 'documentReviewers'].includes(source)) return
    const reviewer = this.data[source][Number(event.detail.value)]
    if (reviewer) this.setData({ reviewerSelections: { ...this.data.reviewerSelections, [key]: { id: reviewer.id, name: reviewer.display_name } } })
  },
  selectDate(event) { this.setData({ dateValues: { ...this.data.dateValues, [event.currentTarget.dataset.key]: event.detail.value } }) },
  selectLoanResources(event) {
    const ids = event.detail.value || []
    this.setData({ selectedLoanMap: Object.fromEntries(ids.map(id => [id, true])), selectedLoanCount: ids.length })
  },
  updateOverview() {
    const tasks = this.data.tasks || []
    const reviewerSelections = { ...this.data.reviewerSelections }
    // 候选审核人变更时清理失效选择，不能沿用已撤权的人选。
    for (const [key, value] of Object.entries(reviewerSelections)) {
      const source = key.startsWith('return') ? 'returnReviewers' : { borrow: 'loanReviewers', disposal: 'disposalReviewers', expense: 'expenseReviewers', document: 'documentReviewers' }[key]
      if (!source || !this.data[source].some(item => item.id === value.id)) delete reviewerSelections[key]
    }
    this.setData({ taskOpenCount: tasks.filter(item => ['pending', 'doing', 'rejected'].includes(item.status)).length,
      visibleTaskCount: tasks.filter(item => this.data.taskFilter === 'all' || ['pending', 'doing', 'rejected'].includes(item.status)).length,
      pendingApplicationCount: this.data.applicationRecords.filter(item => item.status === 'pending').length,
      unreadCount: this.data.notifications.filter(item => !item.read_at).length, reviewerSelections })
  },
  inventoryInput(event) { this.setData({ inventorySearch: event.detail.value }); this.updateInventoryFilters() },
  changeLocation(event) {
    const key = event.currentTarget.dataset.kind === 'disposal' ? 'disposalLocation' : 'inventoryLocation'
    this.setData({ [key]: this.data.inventoryLocations[Number(event.detail.value)] }); this.updateInventoryFilters()
  },
  updateInventoryFilters() {
    const inventory = this.data.inventory || []
    const locations = ['全部地点', ...new Set(inventory.map(item => item.location || '未设置地点'))]
    const inventoryLocation = locations.includes(this.data.inventoryLocation) ? this.data.inventoryLocation : '全部地点'
    const disposalLocation = locations.includes(this.data.disposalLocation) ? this.data.disposalLocation : '全部地点'
    const search = (this.data.inventorySearch || '').trim().toLowerCase()
    const items = inventory.map(item => ({ ...item,
      borrowVisible: (!search || item.name.toLowerCase().includes(search)) && (inventoryLocation === '全部地点' || (item.location || '未设置地点') === inventoryLocation),
      disposalVisible: disposalLocation === '全部地点' || (item.location || '未设置地点') === disposalLocation,
    }))
    this.setData({ inventory: items, inventoryLocations: locations, inventoryLocation, disposalLocation, borrowVisibleCount: items.filter(item => item.borrowVisible).length, disposalVisibleCount: items.filter(item => item.disposalVisible).length })
  },

  computerOnly() { wx.showModal({ title: '请使用电脑端', content: '使用同一账号登录电脑端，按当前权限办理审批、付款登记、成员管理、AI审阅或系统配置。', showCancel: false }) },

  openNotification(event) {
    const { type, id } = event.currentTarget.dataset
    const prefixes = { tasks: 'task', activities: 'activity', loans: 'loan', reimbursements: 'expense' }
    const sections = { tasks: 'todos', activities: 'attendance', loans: 'applications', reimbursements: 'applications' }
    if (!prefixes[type]) { this.computerOnly(); return }
    this.setData({ section: sections[type], applicationType: type === 'loans' ? 'borrow' : 'expense', applicationOpen: true,
      taskFilter: 'all', expandedTasks: { ...this.data.expandedTasks, [id]: true }, expandedActivities: { ...this.data.expandedActivities, [id]: true },
      historyPanels: { ...this.data.historyPanels, borrow: true, expense: true } }, () => { this.updateOverview(); wx.pageScrollTo({ selector: '#' + prefixes[type] + '-' + id, duration: 200,
      fail: () => this.setData({ notice: '对应记录可能已归档，请刷新相关模块后查看。' }),
    }) })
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
      const attachment = await chooseAttachment(key.startsWith('loan') || key.startsWith('return'))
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
      if(!values.purpose?.trim())throw new Error('请填写借用用途')
      const returnDeadline=new Date(values.returnDate+'T23:59:59').getTime()/1000
      if(!Number.isFinite(returnDeadline)||returnDeadline<=Date.now()/1000)throw new Error('请填写有效的未来归还日期')
      const items=resources.map(id=>({resourceId:Number(id),quantity:Number(values['qty-'+id])}))
      if(items.some(item=>!Number.isInteger(item.quantity)||item.quantity<1))throw new Error('请为每项物资填写正整数数量')
      if(items.some(item=>{const stock=this.data.inventory.find(stock=>stock.id===item.resourceId);return !stock||item.quantity>stock.available}))throw new Error('选择的物资无可用库存或数量超过可用量，请刷新物资后重试')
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

  returnLoan(event) {
    const id = Number(event.currentTarget.dataset.id)
    const key = 'return' + id
    this.setData({ feedbackKey: key })
    this.run(async () => {
      const values = event.detail.value
      if (!Number(values.reviewerId)) throw new Error('请选择归还审核人')
      if (!values.note?.trim() || !this.attachments?.[key]) throw new Error('请填写归还说明并上传归还凭证')
      await request('/loan-return-submissions', 'POST', { reviewerId: Number(values.reviewerId), loanIds: [id], note: values.note.trim(), attachments: [this.attachments[key]] })
      this.clearAttachment(key)
      await this.refresh()
      this.setData({ notice: '归还申请已提交，审核通过后释放库存' })
    })
  },

  requestDisposal(event) {
    this.setData({ feedbackKey: 'disposal' })
    this.run(async () => {
      const values = event.detail.value
      if (!Number(values.reviewerId)) throw new Error('请选择废弃审核人')
      const stock = this.data.inventory.find(item => item.id === Number(values.resourceId))
      const quantity = Number(values.quantity)
      if (!stock || !Number.isInteger(quantity) || quantity < 1 || quantity > stock.available) throw new Error('请选择物资并填写可用库存范围内的正整数数量')
      if (!values.reason?.trim()) throw new Error('请填写废弃原因')
      await request('/inventory-disposal-requests', 'POST', { reviewerId: Number(values.reviewerId), resourceId: stock.id, quantity, reason: values.reason.trim() })
      await this.refresh()
      this.setData({ notice: '废弃申请已提交，审核通过后扣减库存' })
    })
  },

  uploadDocument(event) {
    this.setData({ feedbackKey: 'document' })
    this.run(async () => {
      const values = event.detail.value
      if (!Number(values.reviewerId)) throw new Error('请选择资料审核人')
      if (!values.category?.trim() || !this.attachments?.document) throw new Error('请填写资料分类并选择文件')
      await request('/member-document-submissions', 'POST', { reviewerId: Number(values.reviewerId), category: values.category.trim(), attachment: this.attachments.document })
      this.clearAttachment('document')
      await this.refresh()
      this.setData({ notice: '资料已提交待审，审核通过后进入本部门知识库' })
    })
  },

  readNotification(event) {
    this.run(async () => {
      await request('/notifications/' + event.currentTarget.dataset.id, 'PUT')
      await this.refresh()
    })
  },
})
