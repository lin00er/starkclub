export function applicationValues(values,fields=[]){
  const departmentIds=values.getAll('departmentIds').map(Number)
  const result={displayName:String(values.get('displayName')||'').trim(),contact:String(values.get('contact')||'').trim(),college:String(values.get('college')||'').trim(),major:String(values.get('major')||'').trim(),introduction:String(values.get('introduction')||'').trim(),departmentIds,confirmed:true,answers:Object.fromEntries(fields.map((field,index)=>[field.label,String(values.get('field-'+index)||'')]))}
  if(!result.displayName||!result.contact||!result.college||!result.major||!result.introduction)throw new Error('请填写姓名、联系方式、学院、专业和自我介绍')
  if(!departmentIds.length||departmentIds.length>20||departmentIds.some(id=>!Number.isInteger(id)||id<1)||new Set(departmentIds).size!==departmentIds.length)throw new Error('请至少选择一个有效的意向部门')
  const file=values.get('attachment')
  if(!file?.size)throw new Error('请上传简历文件（最多3 MB）')
  if(file.size>3*1024*1024)throw new Error('简历文件不能超过3 MB')
  return result
}
export function applicationConfirmation(payload,departments,fileName){
  const choices=payload.departmentIds.map(id=>departments.find(item=>item.id===id)?.name||'已失效部门')
  return '确认提交以下报名资料？\n姓名：'+payload.displayName+'\n联系方式：'+payload.contact+'\n学院 / 专业：'+payload.college+' / '+payload.major+'\n意向部门：'+choices.join('、')+'\n简历：'+fileName+'\n\n确认后将提交给社团招新负责人。'
}

export async function prepareApplication(values,fields,departments,confirm,encode){
  const payload=applicationValues(values,fields)
  if(!payload.departmentIds.every(id=>departments.some(item=>item.id===id)))throw new Error('部门招新信息已更新，请重新选择')
  if(!confirm(applicationConfirmation(payload,departments,values.get('attachment').name)))return null
  payload.attachment=await encode(values.get('attachment'))
  return payload
}
