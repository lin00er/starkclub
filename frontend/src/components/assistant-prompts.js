// 两处助手共享开场白；追问仅根据当前问题生成，不编造业务事实。
export const assistantGreeting='你好，我是社栈AI助手 👋\n\n你的小书本助手来啦！活动、任务、报销有疑问，都可以来找我，一起把社团事务理顺吧～ 📖'
const topics=[
  {words:/简历|面试|候选|岗位|经历|录用/,questions:['逐人概括岗位相关经历，并列出简历原文依据','为每位面试者准备3个需要核实的面试问题','用表格整理所选简历中披露的活动策划经验','哪些信息仍需向面试者本人确认？','根据简历中的已知经历，整理下一轮沟通提纲','把刚才的分析概括为便于人工核验的清单']},
  {words:/活动|日程|签到|地点|时间/,questions:['本周有哪些活动安排？','如何为活动设置签到时间和地点？','活动创建后如何上传策划案？','在哪里查看活动负责人和任务进度？','如何修改活动的签到范围？','活动临近时如何发送提醒？']},
  {words:/借用|物资|库存|归还|废弃/,questions:['如何批量申请借用多种物资？','物资借用如何审批？','如何提交归还申请和凭据？','借用申请提交后为什么库存没有减少？','在哪里查看物资存放地点？','损坏物资如何申请废弃？']},
  {words:/权限|账号|密码|成员|部门/,questions:['如何导入成员并开通账号？','个人、部门和全员默认权限如何生效？','忘记密码时如何找回？','如何按部门查看成员？','如何修改自己的账号名和密码？','部长换届需要哪些确认步骤？']},
  {words:/报销|费用|发票|预算/,questions:['如何提交报销申请和凭证？','报销审核被驳回后在哪里查看原因？','报销审核权限在哪里分配？','为什么不能审核自己的报销单？','报销单号如何生成？','在哪里查看历史报销单？']},
  {words:/策划|批注|版本|审阅/,questions:['如何根据批注修改并上传新版本？','在哪里查看策划案的审核结果？','如何用AI辅助审阅策划案？','如何给策划案选中文字批注？','旧版本过多时如何安全删除？','如何上传修改意见附件？']},
  {words:/任务|分工|截止|督办/,questions:['如何批量分配任务？','如何配置常用分工？','如何一键发送任务提醒？','任务提交后如何验收？','在哪里筛选逾期任务？','任务被驳回后如何补交？']},
  {words:/文档|资料|文件|知识库|模型/,questions:['文件上传后如何审批入库？','如何按类别和目录查找文件？','如何配置聊天和检索模型？','怎样在当前页面预览Word或PDF？','如何按目录批量删除文件？','上传的资料如何用于AI回答？']},
]
const starter=['系统有哪些功能？','如何导入成员并开通账号？','本周有哪些活动安排？','物资借用如何审批？','如何提交报销申请？','如何查看自己的待办？']
export function suggestedQuestions(messages=[],{kind='club',candidates=[]}={}){
  const asked=messages.filter(item=>item.role==='user').map(item=>item.text||item.content||'')
  const last=asked.at(-1)||''
  const topic=topics.find(item=>item.words.test(last))
  const pool=kind==='resume'?topics[0].questions:topic?.questions||starter
  const offset=asked.length%pool.length
  const rotated=[...pool.slice(offset),...pool.slice(0,offset)]
  const options=rotated.filter(text=>!asked.includes(text))
  if(options.length<3)options.push(...rotated.filter(text=>text!==last&&!options.includes(text)))
  if(kind==='resume'&&asked.length&&candidates.length){const person=candidates[(asked.length-1)%candidates.length];options.unshift('围绕'+person.display_name+'的简历，列出下一步需要本人核实的问题')}
  return [...new Set(options)].slice(0,3)
}
