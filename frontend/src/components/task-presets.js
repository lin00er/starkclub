// 仅预填任务主题和交付要求；执行人、活动、期限仍需用户核对后提交。
export const taskPresets = [
  { id: 'publicity', title: '宣传设计', category: '活动筹备', icon: '✦', color: 'violet', description: '海报、推文与宣传素材', requirements: '完成活动海报与宣传文案，核对活动时间、地点和报名方式，提交可编辑源文件及发布版本。' },
  { id: 'venue', title: '场地布置', category: '活动筹备', icon: '▧', color: 'orange', description: '场地规划、设备与动线', requirements: '确认场地和设备，完成布置及动线检查，活动开始前提交现场照片与设备检查结果。' },
  { id: 'supplies', title: '物资统筹', category: '活动筹备', icon: '▣', color: 'teal', description: '清单核对、领取与归还', requirements: '整理物资需求清单，核对数量和领取安排，完成借用申请；活动结束后清点物资并提交归还凭证。' },
  { id: 'reception', title: '签到接待', category: '活动现场', icon: '✓', color: 'blue', description: '人员引导与现场签到', requirements: '准备签到入口和指引，协助参与者签到，记录现场异常并在活动结束后提交接待情况汇总。' },
  { id: 'photography', title: '摄影记录', category: '活动现场', icon: '◎', color: 'pink', description: '活动拍摄与照片整理', requirements: '记录活动关键环节和合影，筛选并整理照片，按环节命名文件，提交照片及简短说明。' },
  { id: 'retrospective', title: '会后复盘', category: '活动收尾', icon: '↗', color: 'teal', description: '成果汇总与改进建议', requirements: '汇总活动成果、任务完成情况及问题，整理改进建议，提交复盘记录和相关资料链接。' },
]

export function draftFromPreset(preset) { return { title: preset.title, requirements: preset.requirements } }
