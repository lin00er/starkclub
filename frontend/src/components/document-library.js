// 目录路径只用于导航显示，文件权限仍由服务端判断。
export const presetCategories = ['会议记录', '活动策划案', '规章制度', '团建', '活动照片']
export const templateCategories = ['会议记录', '活动策划案']

export function folderTrail(folders, folderId) {
  const trail = [], visited = new Set()
  let id = folderId
  while (id != null && !visited.has(id)) {
    visited.add(id)
    const folder = folders.find(item => item.id === id)
    if (!folder) break
    trail.unshift(folder)
    id = folder.parent_id
  }
  return trail
}

export function categoryName(choice, custom) {
  const name = (choice === '其他' ? custom : choice).trim()
  if (!name || name === '其他' || name.length > 80 || /[/\\\x00-\x1f]/.test(name)) throw new Error('请填写有效的具体类别名称（不超过 80 字）')
  return name
}
