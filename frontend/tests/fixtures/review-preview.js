// 仅本地验收使用合成数据；对话、通知、付款与策划案删除只改内存，其余写请求阻断。
import {createApp,h}from'vue'
import{createPinia}from'pinia'
import{createAdminRouter}from'../../src/router/index.js'
import{useSession}from'../../src/store/session.js'
import'../../src/style.css'
import'../../src/theme.css'
import'element-plus/dist/index.css'
import{RouterView}from'vue-router'
import{taskPresets}from'../../src/components/task-presets.js'
const catalog=[{"code": "departments.manage", "label": "部门维护", "group": "工作台", "globalOnly": true, "dependencies": []}, {"code": "members.read", "label": "成员查看", "group": "成员", "globalOnly": false, "dependencies": []}, {"code": "members.manage", "label": "成员导入和修改", "group": "成员", "globalOnly": false, "dependencies": ["members.read"]}, {"code": "members.accounts", "label": "开通成员账号", "group": "成员", "globalOnly": false, "dependencies": ["members.read"]}, {"code": "members.delete", "label": "移除成员", "group": "成员", "globalOnly": true, "dependencies": ["members.read"]}, {"code": "recruitment.manage", "label": "报名、简历审阅和录取", "group": "招新", "globalOnly": true, "dependencies": ["members.read", "activities.read"]}, {"code": "recruitment.site", "label": "公开招新页配置", "group": "招新", "globalOnly": true, "dependencies": []}, {"code": "activities.read", "label": "活动日程和详情", "group": "活动", "globalOnly": false, "dependencies": []}, {"code": "activities.manage", "label": "创建活动", "group": "活动", "globalOnly": false, "dependencies": ["activities.read", "members.read"]}, {"code": "activities.approve", "label": "活动立项审批", "group": "活动", "globalOnly": true, "dependencies": ["activities.read"]}, {"code": "checkins.manage", "label": "签到设置与记录", "group": "活动", "globalOnly": false, "dependencies": ["activities.read", "members.read"]}, {"code": "tasks.read", "label": "任务查看", "group": "任务", "globalOnly": false, "dependencies": ["members.read", "activities.read"]}, {"code": "tasks.assign", "label": "任务分配及常用分工", "group": "任务", "globalOnly": false, "dependencies": ["tasks.read"]}, {"code": "tasks.review", "label": "任务验收与催办", "group": "任务", "globalOnly": false, "dependencies": ["tasks.read"]}, {"code": "plans.read", "label": "策划案查看", "group": "策划案", "globalOnly": false, "dependencies": ["activities.read"]}, {"code": "plans.upload", "label": "上传策划案新版本", "group": "策划案", "globalOnly": false, "dependencies": ["plans.read"]}, {"code": "plans.review", "label": "策划案批注、审核、AI审阅", "group": "策划案", "globalOnly": false, "dependencies": ["plans.read"]}, {"code": "plans.delete", "label": "策划案版本删除", "group": "策划案", "globalOnly": false, "dependencies": ["plans.read"]}, {"code": "documents.read", "label": "文档查看", "group": "文档", "globalOnly": false, "dependencies": ["activities.read", "members.read"]}, {"code": "documents.upload", "label": "文档上传、位置设置及文件夹创建", "group": "文档", "globalOnly": false, "dependencies": ["documents.read"]}, {"code": "documents.review", "label": "文档审批", "group": "文档", "globalOnly": false, "dependencies": ["documents.read"]}, {"code": "documents.delete", "label": "文件批量删除", "group": "文档", "globalOnly": false, "dependencies": ["documents.read"]}, {"code": "inventory.read", "label": "共享物资库存查看", "group": "物资", "globalOnly": true, "dependencies": []}, {"code": "inventory.manage", "label": "物资建账及导入", "group": "物资", "globalOnly": true, "dependencies": ["inventory.read"]}, {"code": "loans.read", "label": "借还记录查看", "group": "物资", "globalOnly": false, "dependencies": ["inventory.read", "members.read"]}, {"code": "loans.apply", "label": "物资借用申请", "group": "物资", "globalOnly": false, "dependencies": ["loans.read"]}, {"code": "loans.review", "label": "借用审批", "group": "物资", "globalOnly": false, "dependencies": ["loans.read"]}, {"code": "returns.apply", "label": "物资归还申请", "group": "物资", "globalOnly": false, "dependencies": ["loans.read"]}, {"code": "returns.review", "label": "归还审批", "group": "物资", "globalOnly": false, "dependencies": ["loans.read"]}, {"code": "disposals.apply", "label": "物资废弃申请", "group": "物资", "globalOnly": false, "dependencies": ["loans.read"]}, {"code": "disposals.review", "label": "物资废弃审批", "group": "物资", "globalOnly": false, "dependencies": ["loans.read"]}, {"code": "expenses.apply", "label": "报销申请", "group": "报销", "globalOnly": false, "dependencies": ["activities.read", "members.read"]}, {"code": "expenses.read", "label": "报销历史", "group": "报销", "globalOnly": false, "dependencies": []}, {"code": "expenses.review", "label": "报销审核（禁止自审）", "group": "报销", "globalOnly": false, "dependencies": ["expenses.read"]}, {"code": "models.manage", "label": "聊天与检索模型配置", "group": "AI", "globalOnly": true, "dependencies": ["documents.read"]}, {"code": "assistant.use", "label": "AI助手业务查询", "group": "AI", "globalOnly": false, "dependencies": ["activities.read"]}, {"code": "club.settings", "label": "社团资料与既有投票维护", "group": "工作台", "globalOnly": true, "dependencies": []}, {"code": "archive.export", "label": "导出换届核心归档", "group": "工作台", "globalOnly": true, "dependencies": []}]
const members=Array.from({length:18},(_,index)=>({id:index+2,display_name:['测试张同学','测试李同学','测试王同学','测试陈同学','测试林同学','测试周同学'][index%6]+(Math.floor(index/6)+1),department_id:Math.floor(index/6)+1,department_name:['宣传部','技术部','策划部'][Math.floor(index/6)],role:index%6===0?'department_admin':'member',grants:[],revision:0,managed:null,has_member_account:1,has_password_account:0,has_admin_account:0,active:true}))
const departments=[{id:1,name:'宣传部'},{id:2,name:'技术部'},{id:3,name:'策划部'}]
const demoDepartmentRequirements=Array.from({length:24},(_,i)=>({id:i+1,name:departments[i%3].name+' · 演示'+(i+1),active_members:i+2,managers:1,recruitment_requirements:i===0?'必备：掌握摄影构图\n优先：能提供活动拍摄作品':''}))
members.forEach(item=>{item.department=item.department_name})
members[0].display_name='测试很长很长的成员姓名用于排版验收'
members[0].department='宣传与新媒体内容运营部门'
const activity={id:1001,title:'演示·社团迎新活动',location:'大学生活动中心A101',department_id:1,organizer_id:1,start_at:1796117400,end_at:1796124600,expected_attendees:80,budget_cents:180050,status:'approved',plan:'仅用于本地布局验收',check_in_start:1796117400,check_in_end:1796124600,latitude:31.2,longitude:121.5,radius_meters:500,attendance_count:8}
const returns=Array.from({length:45},(_,index)=>({id:index+1,loan_id:index+1,quantity:index+2,resource_name:['音箱','相机','话筒','展架'][index%4],department_id:index%3+1,department_name:departments[index%3].name,display_name:members[index%members.length].display_name,status:index<5?'pending':index===5?'rejected':'approved',can_review:index<5,note:'演示归还凭证已上传',files:[],review_note:index===5?'请补充完整凭证':'',reviewer_name:index<5?'':'测试审核人'}))
const apps=Array.from({length:35},(_,index)=>({...members[index%members.length],id:index+201,status:['applied','interviewed','accepted','rejected'][index%4],attachment_id:'demo-'+(501+index),introduction:'演示简历：参与社团海报设计、摄影与现场接待工作。',answers_json:'{}'}))
apps.forEach((item,index)=>{item.qualified_department_ids=index===0?[item.department_id]:[]})
apps[0].introduction+='\n'+('合成经历：参与校内活动拍摄，负责沟通及素材整理。'.repeat(80))
const screeningRecords=apps.slice(0,6).map((item,index)=>({applicationId:item.id,name:item.display_name,departmentId:item.department_id,departmentName:item.department_name,status:item.status,materialHash:'a'.repeat(64),revision:1,aiStatus:['qualified','pending','unqualified'][index%3],humanStatus:index===0?'qualified':null,humanNote:index===0?'人工已核对摄影作品':'',reviewerName:index===0?'测试审核人':null,stale:false,aiNote:'合成审阅建议，待人工核对原件',evidence:[{requirement:'掌握摄影构图',outcome:index%3===2?'contradicted':'supported',source:'第1页 · OCR',quote:'参与迎新活动拍摄',reason:'合成证据展示，仅用于交互验收'}]}))
screeningRecords.forEach((item,index)=>{
 item.requirements='必备：掌握摄影构图\n优先：能提供活动拍摄作品'
  Object.assign(item.evidence[0],{kind:'required',traceStatus:'verified',outcome:['supported','partial','contradicted'][index%3],location:{page:1,method:'ocr'}})
  item.assessment={required:{total:1,matched:index%3===0?1:0,partial:index%3===1?1:0,contradicted:index%3===2?1:0,unknown:0,traceable:1},preferred:{total:1,matched:0,traceable:0}}
})
let chatSessions=[{id:901,title:'演示·多轮活动安排',revision:6,messages:Array.from({length:6},(_,i)=>[{id:i*2+1,role:'user',text:['本周活动怎么安排？','如何配置签到地点？','这次活动需要哪些物资？','如何批量借用？','归还时需要上传什么凭据？','如何查看任务进度？'][i]},{id:i*2+2,role:'assistant',text:'这是一条合成数据回复。\n\n'+Array.from({length:6},(_,j)=>'### 第'+(j+1)+'项准备\n先确认场地和负责人，再核对物资及截止时间。').join('\n\n'),sources:[]}]).flat(),memory:{summary:'活动与借用（咨询6次）',recentCount:6}}]
let demoNotices=[{id:71,message:'演示未读：迎新活动即将开始',target_type:'activities',target_id:1001},{id:72,message:'演示未读：请查看活动安排'},{id:70,message:'演示已读通知',read_at:'2026-12-01'}]
const demoNow=Math.floor(Date.now()/1000)
const demoTasks=Array.from({length:45},(_,index)=>({id:3001+index,title:['迎新现场布置与物资核对','活动摄影和宣传素材整理','报名名单汇总与现场签到'][index%3]+' · '+(index+1),status:['pending','doing','review','done','rejected'][index%5],assignee_id:1,assignee_name:members[index%members.length].display_name,creator_id:1,department_id:index%3+1,department_name:departments[index%3].name,activity_id:1001,deadline:demoNow+index*3600,overdue:index===0,due_soon:index>0&&index<24,requirements:'这是合成任务的详细交付要求。\n'+('确认负责人、交付时间和所需材料。'.repeat(35)),submission:index%5===2?'已完成现场安排，请验收。':'',review_note:index%5===4?'请补充材料。':''}))
const demoActivities=[{...activity,start_at:demoNow+3600,end_at:demoNow+7200},{...activity,id:1002,title:'演示·昨日活动',start_at:demoNow-7200,end_at:demoNow-3600},{...activity,id:1003,title:'演示·下周交流',start_at:demoNow+604800,end_at:demoNow+610000}]
const demoExpenses=[
 {id:1,member_id:1,purpose:'演示·本人待审核报销单',amount_cents:12550,status:'pending',can_review:false,can_pay:false,display_name:'测试社长',department_id:1,department_name:'宣传部',activity_id:null,files:[]},
 {id:2,member_id:2,purpose:'演示·审核通过待付款',amount_cents:20500,status:'approved',can_review:false,can_pay:true,display_name:'测试成员',department_id:1,department_name:'宣传部',activity_id:1001,activity_title:activity.title,files:[]},
 {id:3,member_id:3,purpose:'演示·活动材料待审',amount_cents:59000,status:'pending',can_review:true,can_pay:false,display_name:'测试成员',department_id:2,department_name:'技术部',activity_id:1003,activity_title:'演示·下周交流',files:[]},
 {id:4,member_id:4,purpose:'演示·已付款记录',amount_cents:30000,status:'paid',can_review:false,can_pay:true,display_name:'测试成员',department_id:2,department_name:'技术部',activity_id:1003,activity_title:'演示·下周交流',files:[]},
]
chatSessions[0].messages[0].selectedText='活动安排引用内容。'.repeat(100)
demoTasks.forEach((item,index)=>{item.assignee_id=index>=5&&index<15?2:1;item.assignee_name=item.assignee_id===2?members[0].display_name:'测试社长';item.update_time=new Date((demoNow-index*3600)*1000).toISOString()})
const demoAttendance=Array.from({length:45},(_,i)=>({id:i+1,member_id:members[i%members.length].id,display_name:members[i%members.length].display_name,department_id:i%3+1,department_name:departments[i%3].name,activity_id:1002,activity_title:'演示·昨日活动',location:activity.location,create_time:new Date((demoNow-i*7200)*1000).toISOString()}))
const demoLoans=Array.from({length:45},(_,i)=>({id:i+1,resource_name:'演示器材'+(i+1),quantity:i+1,department_id:1,department_name:'宣传部',member_id:i<15?1:2,display_name:i<15?'测试社长':'测试成员',status:'approved',can_return:i<15&&i%3!==0,return_pending:i%3===0,return_deadline:demoNow+36000,files:[]}))
let demoPlan={id:5001,version_number:1,name:'演示策划案.txt',approval_status:'pending',can_delete:true,can_review:true,comments:[],text_content:'这是合成策划案正文，仅用于布局验收。',author_name:'测试同学',create_time:'2026-12-01',revision_note:'合成演示',open_comments:0}
let resumeSession=null
let chatPrefs={detail:'concise',format:'auto',remember:true}
const jsonReply=data=>new Response(JSON.stringify({code:0,data}))
// iframe不经过window.fetch；仅验收页把合成版本原件替换为静态合成文件。
new MutationObserver(()=>{document.querySelectorAll('iframe[src="/api/plan-versions/5001/content?preview=true"]').forEach(frame=>{frame.src='/tests/fixtures/plan-original.html'});document.querySelectorAll('iframe[src^="/api/documents/80"]').forEach(frame=>{frame.src='/tests/fixtures/document-original.html'})}).observe(document.documentElement,{childList:true,subtree:true})
window.fetch=async(path,options={})=>{
 if(path==='/api/task-preset-libraries')return jsonReply(taskPresets.map((item,i)=>({...item,id:i+1,enabled:1,revision:0})))
 if(String(path).startsWith('/api/approval-reviewers?'))return jsonReply([{id:2,display_name:'测试授权审核人',department_name:'宣传部'}])
 if(path==='/api/reimbursement-permissions/current')return jsonReply({canReview:true})
 if(path==='/api/reimbursements')return jsonReply(demoExpenses)
 if(/^\/api\/reimbursements\/\d+\/payment$/.test(String(path))&&options.method==='POST'){const item=demoExpenses.find(item=>item.id===Number(String(path).split('/')[3]));item.status='paid';return jsonReply(null)}
 if(String(path).startsWith('/api/notifications')){
  if(path==='/api/notifications/read-batches'){const {throughId}=JSON.parse(options.body);demoNotices=demoNotices.filter(item=>item.read_at||item.id>throughId);return jsonReply({count:2})}
  if(options.method==='PUT'){demoNotices=demoNotices.filter(item=>item.id!==Number(String(path).split('/').at(-1)));return jsonReply(null)}
  return jsonReply(demoNotices.filter(item=>!item.read_at))
 }
 if(path==='/api/plan-versions/5001/deletion'){demoPlan=null;return jsonReply(null)}
 if(path==='/api/plan-versions/5001')return jsonReply(demoPlan)
 if(path==='/api/activities/1001/plan-versions')return jsonReply(demoPlan?[demoPlan]:[])
 if(path==='/api/assistant-preferences'){if(options.method==='PUT')chatPrefs=JSON.parse(options.body);return jsonReply(chatPrefs)}
 if(path==='/api/document-categories')return jsonReply([{name:'会议记录',files:35,templates:0},{name:'活动策划案',files:0,templates:0}])
 if(path==='/api/assistant-conversations'){
   if(options.method==='POST'){const value={id:1000+chatSessions.length,title:'新对话',revision:0,messages:[],memory:{summary:'',recentCount:0}};chatSessions.unshift(value);return jsonReply(value)}
   return jsonReply(chatSessions.map(({id,title,revision})=>({id,title,revision})))
 }
 const match=String(path).match(/^\/api\/assistant-conversations\/(\d+)(?:\/(messages|deletion))?$/)
 if(match){const value=chatSessions.find(item=>item.id===Number(match[1]));if(match[2]==='deletion'){chatSessions=chatSessions.filter(item=>item!==value);return jsonReply(null)}
   if(match[2]==='messages'){
     const body=JSON.parse(options.body)
     const finish=()=>{
       value.title=body.question.slice(0,40)
       value.messages.push({id:Date.now(),role:'user',text:body.question,selectedText:body.selectedText||'',selectionSource:body.selectionSource||''},{id:Date.now()+1,role:'assistant',text:'合成验收：当前任务尚未完成，先核对负责人和截止时间。 [1]',sources:[{type:'business',name:'实时任务明细',path:'/tasks',citation:1,excerpt:'记录#3001：迎新现场布置与物资核对；状态：待处理。'}],citationCheck:{status:'quote_verified',claims:[{claim:'当前任务尚未完成',evidence:[{citation:1,quote:'记录#3001：迎新现场布置与物资核对；状态：待处理。'}]}]}})
       value.revision++;value.memory.recentCount++;return value
     }
     if(options.headers?.Accept==='application/x-ndjson'){
       return new Response(new ReadableStream({start(controller){
         let stopped=false
         const emit=event=>controller.enqueue(new TextEncoder().encode(JSON.stringify(event)+'\n'))
         const timer=setTimeout(()=>{if(!stopped){emit({type:'result',result:{code:0,data:finish()}});controller.close()}},12000)
         emit({type:'progress',stage:'正在核对本轮引用'})
         options.signal?.addEventListener('abort',()=>{stopped=true;clearTimeout(timer);controller.error(new DOMException('已停止','AbortError'))},{once:true})
       }}),{headers:{'content-type':'application/x-ndjson'}})
     }
     return jsonReply(finish())
   }
   return jsonReply(value)
 }
 if(path==='/api/recruitment-review-sessions'&&options.method==='POST'){const ids=JSON.parse(options.body).applicationIds;resumeSession={id:1,revision:0,candidates:apps.filter(item=>ids.includes(item.id)),messages:[]};return jsonReply(resumeSession)}
 if(path==='/api/recruitment-review-sessions/1/messages'){const body=JSON.parse(options.body);resumeSession.messages.push({id:Date.now(),role:'user',content:body.question},{id:Date.now()+1,role:'assistant',content:'演示审阅：请结合原件核实经历，并在面试时确认职责。'});resumeSession.revision++;return jsonReply(resumeSession)}
 if(path==='/api/recruitment-review-sessions/1')return jsonReply(resumeSession)
 if(/^\/api\/departments\/\d+\/recruitment-requirements$/.test(String(path))&&options.method==='PUT'){const id=Number(String(path).split('/')[3]),requirements=JSON.parse(options.body).requirements;demoDepartmentRequirements.find(item=>item.id===id).recruitment_requirements=requirements;screeningRecords.filter(item=>item.departmentId===id).forEach(item=>{item.requirements=requirements;item.stale=true;item.humanStatus=null});return jsonReply(null)}
 if(path==='/api/recruitment-screenings')return jsonReply(screeningRecords)
 if(path==='/api/recruitment-screening-batches')return jsonReply(screeningRecords)
 if(/^\/api\/recruitment-screenings\/\d+\/departments\/\d+\/history\?/.test(String(path))){
   const id=Number(String(path).split('/')[3]),record=screeningRecords.find(item=>item.applicationId===id)
   return jsonReply({rows:record?[{id:1,revision:record.revision,type:'ai',actor:'测试审核人',createdAt:'2026-12-09 10:00:00',snapshot:{material_hash:record.materialHash,ai_status:record.aiStatus,human_status:record.humanStatus,requirements:record.requirements,evidence:record.evidence,model:'合成模型',policy:'合成规则',material:{warning:'合成历史材料',segments:[{source:'正文',text:'合成简历材料，仅供历史布局验收'}]}}}]:[],nextCursor:0})
 }
 if(/^\/api\/recruitment-screenings\/\d+\/departments\/\d+$/.test(String(path))&&options.method==='PUT'){
   const id=Number(String(path).split('/')[3]),body=JSON.parse(options.body),record=screeningRecords.find(item=>item.applicationId===id)
   Object.assign(record,{humanStatus:body.status,humanNote:body.note,reviewReason:body.reason,reviewedAt:'2026-12-09 10:00:00',reviewerName:'测试审核人',revision:record.revision+1})
   apps.find(item=>item.id===id).qualified_department_ids=body.status==='qualified'?[record.departmentId]:[]
   return jsonReply(screeningRecords)
 }
 if(/^\/api\/applications\/\d+$/.test(String(path))&&options.method==='PUT'){Object.assign(apps.find(item=>item.id===Number(String(path).split('/')[3])),{status:JSON.parse(options.body).status});return jsonReply(null)}
 if(/^\/api\/applications\/\d+\/resume-extraction$/.test(String(path)))return jsonReply({name:'合成简历.pdf',status:'extracted',warning:'扫描页采用本地OCR，识别文字和页码须结合原件核对',segments:[{source:'第1页 · OCR',page:1,method:'ocr',text:'合成经历：参与迎新活动拍摄，使用相机完成现场摄影与海报排版。\n'+('演示项目：负责沟通安排、作品整理。'.repeat(100))}],requirements:[{id:1,name:'宣传部',requirements:'必备：掌握摄影构图\n优先：能提供活动拍摄作品'},{id:2,name:'技术部',requirements:''}]})
 if(options.method&&options.method!=='GET')return new Response(JSON.stringify({code:409,msg:'此验收页使用合成数据，禁止写入真实业务'}),{status:409})
 if(path==='/api/attendance-records')return jsonReply({members:members.map(item=>({...item,attendance_count:demoAttendance.filter(record=>record.member_id===item.id).length})),records:demoAttendance})
 if(path==='/api/my-todos')return jsonReply({tasks:demoTasks,activities:demoActivities,loans:[],returns:[],disposals:[],documents:[],expenses:demoExpenses.map(item=>({...item,title:item.purpose})),reviewHistory:[],pendingReviews:[{id:3,kind:'报销',title:'演示·活动材料待审',path:'/reimbursements/review?id=3'}]})
 if(path==='/api/inventory-disposal-requests')return jsonReply(Array.from({length:25},(_,i)=>({id:i+1,resource_name:'演示器材'+i,quantity:2,reason:'器材磨损，需核对',department_name:'宣传部',display_name:'演示成员',status:'pending',can_review:true})))
 if(path==='/api/department-dashboard')return jsonReply(demoDepartmentRequirements)
 if(path==='/api/document-submissions')return jsonReply(Array.from({length:45},(_,i)=>({id:7001+i,owner_id:i%2?2:1,owner_name:i%2?'演示成员':'演示社长',department_name:i%2?'技术部':'宣传部',scope_department:i%2?2:1,access:'members',name:'演示会议记录'+(i+1)+'.txt',category:'会议记录',folder_id:null,can_delete:true,can_review:true,approval_status:'pending',create_time:'2026-12-01'})))
 if(path==='/api/documents')return jsonReply(Array.from({length:35},(_,i)=>({id:8001+i,name:i===0?'演示预览甲.pdf':i===1?'演示预览乙.docx':'演示会议记录'+(i+1)+'.txt',category:'会议记录',folder_id:null,is_template:0,content_type:i===0?'application/pdf':i===1?'application/vnd.openxmlformats-officedocument.wordprocessingml.document':'text/plain',size:256,approval_status:'approved',owner_id:1,access:'members',can_delete:true})))
 if(path==='/api/document-folders')return jsonReply([])
 if(path==='/api/recruitment-forms/current')return jsonReply([])
 if(path==='/api/recruitment-site-settings')return jsonReply({settings:{headline:'演示社团招新',subtitle:'合成数据，仅用于验收布局',theme:'violet',departmentStyle:'cards',teamStyle:'carousel',activityStyle:'cards'},departments:departments.map(item=>({...item,introduction:'演示部门介绍',highlights:'协作、交流',style:'inherit',published:true})),activities:demoActivities,albums:[]})
 if(path==='/api/wechat-notification-settings')return jsonReply({appId:'',hasSecret:false,templateId:'',fields:{},enabled:false,jobs:[]})
 if(path==='/api/map-settings')return jsonReply({webKey:'',hasSecurityCode:false,hasServiceKey:false})
 const routes={'/api/model-settings':{baseUrl:'https://api.example.com/v1',modelName:'demo-chat',hasApiKey:true},'/api/retrieval-settings':{enabled:false,embeddingBaseUrl:'',embeddingModel:'',hasEmbeddingKey:false,rerankUrl:'',rerankModel:'',hasRerankKey:false,candidateCount:20,finalCount:5,minRerankScore:0},'/api/permission-defaults':{policies:[],departments},'/api/account-settings':{username:'demo-account',wechatBound:false},'/api/account-reset-targets':members,'/api/permissions':{members,catalog,locked:['最高身份和目录删除权限不委派','此页面为合成数据验收']},'/api/notifications':[],'/api/activities':demoActivities,'/api/tasks':demoTasks, '/api/departments':departments,'/api/members':members,'/api/loans':demoLoans, '/api/loan-returns':returns,'/api/map-config':{configured:false},'/api/check-in-management':demoActivities,'/api/recruitment-reviews/current':{configured:true},'/api/recruitment-review-sessions':[],'/api/applications':apps,'/api/activity-plans':[{...activity,department_name:'宣传部'}],'/api/activities/1001/plan-versions':[], '/api/inventory':[{id:1,name:'演示相机',quantity:12,available:8,location:'活动室',stocked_at:'2026-11-30 09:00'},{id:2,name:'演示话筒',quantity:8,available:6,location:'器材库',stocked_at:'2026-11-30 09:00'},{id:3,name:'演示展架',quantity:10,available:10,location:'办公室',stocked_at:'2026-11-30 09:00'}]}
 return new Response(JSON.stringify({code:0,data:routes[path]??[]}))
}
const pinia=createPinia(),session=useSession(pinia)
session.account={id:1,role:'president',department_id:1};session.ready=true
const router=createAdminRouter(pinia),app=createApp({render:()=>h(RouterView)}).use(pinia).use(router)
if(!window.location.hash)await router.push('/permissions')
await router.isReady()
app.mount('#app')
