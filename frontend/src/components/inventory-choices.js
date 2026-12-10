import {useListControls} from './list-controls.js'

// 搜索仅缩小可选列表；已选物资继续展示，避免筛选时清空申请草稿。
export function useInventoryChoices(source,{availableOnly=false,searchable=true}={}){
  const eligible=()=>source().filter(item=>!availableOnly||item.available>0)
  const controls=useListControls(eligible,item=>[item.name,item.location].join(' '),[
    {key:'location',label:'存放地点',value:item=>item.location||'none',options:()=>[...new Set(source().map(item=>item.location||'none'))].map(value=>[value,value==='none'?'未填写':value])},
  ])
  return {...controls,controls:placeholder=>controls.controls(placeholder,{searchable}),options:selected=>source().filter(item=>controls.filtered.value.includes(item)||String(item.id)===String(selected))}
}
