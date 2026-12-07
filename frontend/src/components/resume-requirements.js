import {computed,h,ref,watch} from 'vue'
import {api} from '../api/index.js'
import {hasFeature} from './feature-access.js'

export function requirementRows(text){
  const marker=/^(?:[【\[]\s*(必备|必须|优先|加分)(?:项|条件)?\s*[】\]]\s*[:：]?|(必备|必须|优先|加分)(?:项|条件)?\s*[:：])\s*/
  return [...new Set(String(text||'').split(/[\n；;]+/).map(line=>line.trim()).filter(Boolean))].flatMap(line=>{
    const match=line.match(marker),text=(match?line.slice(match[0].length):line).trim()
    return text?[{kind:match&&['优先','加分'].includes(match[1]||match[2])?'preferred':'required',text}]:[]
  })
}

export const requirementText=rows=>rows.filter(row=>row.text.trim()).map(row=>(row.kind==='preferred'?'优先：':'必备：')+row.text.trim()).join('\n')

export default {
  props:{account:Object,active:Boolean,revision:Number},emits:['saved'],
  setup(props,{emit}){
    const departments=ref([]),department=ref(''),drafts=ref({}),busy=ref(false),loading=ref(false),error=ref(''),notice=ref('')
    const canEdit=computed(()=>hasFeature(props.account,'departments.manage'))
    const current=computed(()=>departments.value.find(item=>String(item.id)===department.value))
    const rows=computed(()=>drafts.value[department.value]||requirementRows(current.value?.requirements))
    const dirty=computed(()=>Boolean(drafts.value[department.value]))
    const text=computed(()=>requirementText(rows.value))
    let requestId=0
    async function load(){
      const request=++requestId;loading.value=true;error.value=''
      try{
        const values=await api(canEdit.value?'/department-dashboard':'/recruitment-screenings')
        if(request!==requestId)return
        departments.value=canEdit.value?values.map(item=>({id:item.id,name:item.name,requirements:item.recruitment_requirements||''}))
          :[...new Map(values.map(item=>[item.departmentId,{id:item.departmentId,name:item.departmentName,requirements:item.requirements||''}])).values()]
        if(!departments.value.some(item=>String(item.id)===department.value))department.value=String(departments.value[0]?.id||'')
      }catch(failure){if(request===requestId)error.value=failure.message}
      finally{if(request===requestId)loading.value=false}
    }
    watch(()=>[props.active,props.revision,canEdit.value],()=>{if(props.active)load()},{immediate:true})
    function edit(index,patch){
      if(!canEdit.value||busy.value)return
      const next=rows.value.map(row=>({...row}));Object.assign(next[index],patch)
      drafts.value[department.value]=next;notice.value=''
    }
    async function save(){
      if(!canEdit.value||busy.value||!current.value||!dirty.value||text.value.length>3000)return
      if(rows.value.some(row=>!row.text.trim())){error.value='请填写每项要求，或移除空白项';return}
      if(!window.confirm('保存后，该部门已有简历建议和人工确认将需要重新核对。确认保存审阅要求？'))return
      const id=department.value,requirements=text.value;busy.value=true;error.value='';notice.value=''
      try{
        await api('/departments/'+id+'/recruitment-requirements','PUT',{requirements})
        const item=departments.value.find(item=>String(item.id)===id)
        if(item)item.requirements=requirements
        delete drafts.value[id];notice.value='审阅要求已保存';emit('saved')
      }catch(failure){error.value=failure.message}
      finally{busy.value=false}
    }
    return()=>h('section',{class:'resume-requirements-workspace','aria-label':'部门审阅要求',style:props.active?null:{display:'none'}},[
      h('form',{class:'resume-requirement-editor',onSubmit:event=>{event.preventDefault();save()}},[
        h('header',[
          h('label',{class:'resume-department-field'},['部门',h('select',{'aria-label':'选择要求所属部门',value:department.value,disabled:busy.value,onChange:event=>{department.value=event.target.value;error.value='';notice.value=''}},departments.value.map(item=>h('option',{value:String(item.id),key:item.id},item.name+(drafts.value[item.id]?' · 未保存':''))))]),
          h('span',canEdit.value?'必备 '+rows.value.filter(item=>item.kind==='required').length+' 项 · 优先 '+rows.value.filter(item=>item.kind==='preferred').length+' 项':'只读'),
          canEdit.value&&current.value?h('button',{type:'button',onClick:()=>{drafts.value[department.value]=[...rows.value.map(row=>({...row})),{kind:'required',text:''}];notice.value=''},disabled:busy.value},'添加要求'):null,
        ]),
        error.value?h('p',{role:'alert'},error.value):null,notice.value?h('p',{role:'status'},notice.value):null,
        loading.value?h('p',{role:'status'},'正在读取要求…'):null,
        current.value?[
          h('div',{class:'resume-requirement-column-head','aria-hidden':'true'},[h('span','类型'),h('span','具体要求'),h('span','操作')]),
          h('div',{class:'resume-requirement-items'},rows.value.map((row,index)=>h('div',{class:'resume-requirement-row',key:index},[
            h('select',{'aria-label':'第'+(index+1)+'项类型',value:row.kind,disabled:!canEdit.value||busy.value,onChange:event=>edit(index,{kind:event.target.value})},[h('option',{value:'required'},'必备项'),h('option',{value:'preferred'},'优先项')]),
            h('textarea',{'aria-label':'第'+(index+1)+'项要求',value:row.text,readonly:!canEdit.value,disabled:busy.value,rows:2,maxlength:3000,placeholder:'例如：能提供本人独立完成的海报作品',onInput:event=>edit(index,{text:event.target.value.replace(/[\n；;]/g,' ')})}),
            canEdit.value?h('button',{type:'button',disabled:busy.value,'aria-label':'移除第'+(index+1)+'项',onClick:()=>{drafts.value[department.value]=rows.value.filter((_,position)=>position!==index).map(item=>({...item}));notice.value=''}},'移除'):null,
          ]))),
          !rows.value.length?h('p',{class:'empty-state'},'尚未配置审阅要求'):null,
          h('footer',[
            h('span',{class:text.value.length>3000?'requirement-limit-exceeded':''},text.value.length+' / 3000 字'),
            dirty.value?h('span','未保存'):null,
            canEdit.value?h('button',{type:'submit',class:'primary',disabled:busy.value||loading.value||!dirty.value||text.value.length>3000},busy.value?'正在保存…':'保存审阅要求'):null,
          ]),
        ]:!loading.value?h('p',{class:'empty-state'},'暂无可查看要求的部门'):null,
      ]),
    ])
  },
}
