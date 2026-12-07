import {h,ref,computed} from 'vue'
import {api} from '../api/index.js'
import {onPageRefresh} from '../components/page-refresh.js'
import {submissionFeedback} from '../components/submission-feedback.js'

export default{
  setup(){
    const data=ref({members:[],catalog:[],locked:[]}),department=ref(null),selected=ref(null),grants=ref({}),reason=ref(''),managed=ref(true),error=ref(''),notice=ref(''),busy=ref(false)
    const search=ref(''),chosen=ref([]),mode=ref('batch'),group=ref(null),batchCode=ref(''),batchScope=ref('department'),dirty=ref(false)
    const defaults=ref({policies:[],departments:[]}),defaultMode=ref(''),defaultScope=ref('global'),defaultEnabled=ref(false),defaultGrants=ref({}),defaultReason=ref(''),defaultRevision=ref(0),defaultDirty=ref(false)
    const members=computed(()=>data.value.members.filter(item=>item.role!=='president'))
    const departments=computed(()=>[...new Map(members.value.map(item=>[String(item.department_id??'none'),{id:String(item.department_id??'none'),name:item.department_name||'未分配部门'}])).values()])
    const visible=computed(()=>members.value.filter(item=>(department.value===null||String(item.department_id??'none')===department.value)&&(!search.value.trim()||item.display_name.includes(search.value.trim()))))
    const groups=computed(()=>[...new Set(data.value.catalog.map(item=>item.group))])
    const targetMembers=computed(()=>members.value.filter(item=>chosen.value.includes(item.id)))
    const batchEntry=computed(()=>data.value.catalog.find(item=>item.code===batchCode.value))
    async function refresh(){const [people,policies]=await Promise.all([api('/permissions'),api('/permission-defaults')]);data.value=people;defaults.value={policies:policies?.policies||[],departments:policies?.departments||[]};chosen.value=chosen.value.filter(id=>members.value.some(item=>item.id===id));if(!group.value)group.value=groups.value[0]}
    async function run(action){if(busy.value)return;busy.value=true;error.value=notice.value='';try{await action()}catch(failure){error.value=failure.message}finally{busy.value=false}}
    onPageRefresh(()=>run(refresh))
    function loadDefault(scope){
      if(defaultDirty.value&&!window.confirm('切换策略将丢弃未保存的默认权限编辑，是否继续？'))return false
      defaultScope.value=scope
      const row=defaults.value.policies.find(item=>scope==='global'?item.department_id===null:String(item.department_id)===scope)
      defaultEnabled.value=Boolean(row?.enabled);defaultGrants.value=Object.fromEntries((row?.grants||[]).map(item=>[item.code,item.scope]));defaultRevision.value=row?.revision||0;defaultReason.value='';defaultDirty.value=false;return true
    }
    function defaultEditor(){return h('div',{class:'functional-panel permission-default-editor'},[
      h('h3',defaultMode.value==='global'?'全员默认权限':'部门默认权限'),
      defaultMode.value==='department'?h('label',['选择部门',h('select',{value:defaultScope.value,onChange:event=>loadDefault(event.target.value)},[h('option',{value:''},'请选择部门'),...defaults.value.departments.map(item=>h('option',{value:String(item.id)},item.name))])]):null,
      defaultScope.value?h('div',[
        h('label',[h('input',{type:'checkbox',checked:defaultEnabled.value,onChange:event=>{defaultEnabled.value=event.target.checked;defaultDirty.value=true}}),'启用默认策略']),
        categoryTabs(),h('div',{class:'permission-options-scroll'},data.value.catalog.filter(item=>item.group===group.value).map(item=>h('div',{class:'permission-option'},[
          h('label',[h('input',{type:'checkbox',disabled:!defaultEnabled.value,checked:Boolean(defaultGrants.value[item.code]),onChange:event=>{defaultDirty.value=true;if(event.target.checked)defaultGrants.value[item.code]=item.globalOnly?'all':'department';else delete defaultGrants.value[item.code]}}),item.label]),
          defaultGrants.value[item.code]?h('select',{disabled:!defaultEnabled.value,value:defaultGrants.value[item.code],onChange:event=>{defaultGrants.value[item.code]=event.target.value;defaultDirty.value=true}},[!item.globalOnly?h('option',{value:'department'},'成员各自本部门'):null,h('option',{value:'all'},'全社团')]):null,
        ]))),
        h('div',{class:'permission-save-bar'},[h('label',['变更原因',h('input',{value:defaultReason.value,maxlength:1000,onInput:event=>{defaultReason.value=event.target.value;defaultDirty.value=true}})]),button('保存默认权限',()=>run(async()=>{
          const name=defaultScope.value==='global'?'所有未设置部门/个人策略的成员':defaults.value.departments.find(item=>String(item.id)===defaultScope.value)?.name+' 中无个人自定义的成员'
          if(!window.confirm('确认'+(defaultEnabled.value?'启用':'停用')+'此默认策略？影响：'+name+'，包括以后加入的成员。继承此策略的后台账号需重新登录。'))return
          const result=await api('/permission-defaults/'+defaultScope.value,'PUT',{enabled:defaultEnabled.value,grants:Object.entries(defaultGrants.value).map(([code,scope])=>({code,scope})),revision:defaultRevision.value,reason:defaultReason.value,confirmed:true})
          defaultDirty.value=false;await refresh();loadDefault(defaultScope.value);notice.value=result.message
        }),{class:'primary',disabled:busy.value||!defaultReason.value.trim()})]),
      ]):null,submissionFeedback(notice.value,error.value,busy.value),
    ])}
    function choose(item){
      if(dirty.value&&!window.confirm('切换成员将丢弃未保存的权限编辑，是否继续？'))return
      selected.value=item;managed.value=item.managed==null?true:Boolean(item.managed);grants.value=Object.fromEntries(item.grants.map(grant=>[grant.code,grant.scope]));reason.value='';dirty.value=false
    }
    function toggle(id,checked){chosen.value=checked?[...new Set([...chosen.value,id])]:chosen.value.filter(value=>value!==id)}
    function categoryTabs(){return h('nav',{class:'permission-category-tabs','aria-label':'权限分类'},groups.value.map(name=>h('button',{type:'button','aria-expanded':group.value===name,onClick:()=>{group.value=group.value===name?null:name}},name+' '+data.value.catalog.filter(item=>item.group===name).length)))}
    async function saveBatch(){
      if(!batchCode.value||!chosen.value.length)throw new Error('请勾选同学并选择一项权限')
      const fresh=targetMembers.value.filter(item=>!item.managed).length
      const message='为 '+targetMembers.value.map(item=>item.display_name+'（'+(item.department_name||'未分配')+'）').join('、')+' 共'+chosen.value.length+'位同学授予「'+batchEntry.value.label+'」，范围：'+(batchScope.value==='all'?'全社团':'各自本部门')+'。'+(fresh?'其中 '+fresh+' 人将从继承默认切换为自定义，仅获得本项及必要只读权限。':'保留已有自定义授权。')+'目标账号需重新登录，确认继续？'
      if(!window.confirm(message))return
      const result=await api('/permission-batches','POST',{targets:targetMembers.value.map(item=>({memberId:item.id,revision:item.revision||0})),grant:{code:batchCode.value,scope:batchScope.value},reason:reason.value,confirmed:true})
      await refresh();notice.value=result.message+'（'+result.count+'人）';chosen.value=[]
    }
    const button=(text,action,extra={})=>h('button',{type:'button',disabled:busy.value,onClick:action,...extra},text)
    return()=>h('section',{class:'permission-workspace compact-dashboard'},[
      h('div',{class:'permission-topbar'},[
      h('div',{class:'permission-mode-tabs'},[button('个人与批量授权',()=>{if(!defaultDirty.value||window.confirm('离开将丢弃未保存的默认权限编辑，是否继续？')){defaultMode.value='';defaultDirty.value=false}},{'aria-pressed':!defaultMode.value}),button('全员默认',()=>{if(loadDefault('global'))defaultMode.value='global'},{'aria-pressed':defaultMode.value==='global'}),button('部门默认',()=>{if(loadDefault(''))defaultMode.value='department'},{'aria-pressed':defaultMode.value==='department'})]),
      ]),
      defaultMode.value?defaultEditor():h('div',{class:'permission-main compact-details'},[
      h('nav',{class:'permission-department-grid','aria-label':'部门卡片'},departments.value.map(item=>button([h('strong',item.name),h('small',members.value.filter(member=>String(member.department_id??'none')===item.id).length+' 位同学')],()=>{department.value=department.value===item.id?null:item.id},{class:['permission-department-card',{active:department.value===item.id}],'aria-pressed':department.value===item.id}))),
      department.value===null?h('p',{class:'empty'},'请选择部门'):h('div',{class:'permission-compact-layout'},[
        h('aside',{class:'functional-panel permission-roster'},[
          h('h3','选择成员'),
          h('div',{class:'document-actions'},[button('批量授予同一权限',()=>{mode.value='batch'},{'aria-pressed':mode.value==='batch'}),button('逐人配置',()=>{mode.value='single'},{'aria-pressed':mode.value==='single'})]),
          h('input',{type:'search',placeholder:'搜索本部门同学',value:search.value,onInput:event=>{search.value=event.target.value}}),
          mode.value==='batch'?h('div',{class:'bulk-toolbar'},[h('label',[h('input',{type:'checkbox',checked:visible.value.length>0&&visible.value.every(item=>chosen.value.includes(item.id)),onChange:event=>visible.value.forEach(item=>toggle(item.id,event.target.checked))}),'全选当前部门']),button('清空勾选',()=>{chosen.value=[]})]):null,
          h('div',{class:'permission-roster-scroll'},visible.value.map(item=>mode.value==='batch'?h('label',{class:['permission-person',{selected:chosen.value.includes(item.id)}]},[h('input',{type:'checkbox',checked:chosen.value.includes(item.id),onChange:event=>toggle(item.id,event.target.checked)}),h('span',{class:'roster-avatar'},Array.from(item.display_name)[0]),h('span',[h('strong',item.display_name),h('small',item.permission_source||(item.managed?'已有自定义权限':'继承默认权限'))])]):button([h('strong',item.display_name),h('small',item.permission_source||(item.managed?'自定义权限':'继承默认权限'))],()=>choose(item),{class:['permission-member',{active:selected.value?.id===item.id}]}))),
          mode.value==='batch'?h('small','已选 '+chosen.value.length+' / 100 人'):null,
        ]),
        h('section',{class:'functional-panel permission-editor'},[
          h('header',{class:'permission-editor-heading'},[h('h3','配置功能与范围'),h('span',mode.value==='batch'?'已选 '+chosen.value.length+' 人':selected.value?selected.value.display_name:'尚未选择成员')]),
          categoryTabs(),
          mode.value==='batch'?[
            h('div',{class:'permission-options-scroll'},data.value.catalog.filter(item=>item.group===group.value).map(item=>h('label',{class:['permission-choice',{active:batchCode.value===item.code}]},[h('input',{type:'radio',name:'batchCode',checked:batchCode.value===item.code,onChange:()=>{batchCode.value=item.code;batchScope.value=item.globalOnly?'all':'department'}}),item.label]))),
            batchEntry.value?h('label',['授权范围',h('select',{value:batchScope.value,onChange:event=>{batchScope.value=event.target.value}},[!batchEntry.value.globalOnly?h('option',{value:'department'},'各自本部门'):null,h('option',{value:'all'},'全社团')])]):null,

          ]:selected.value?[
            h('label',[h('input',{type:'checkbox',checked:managed.value,onChange:event=>{managed.value=event.target.checked;dirty.value=true}}),'使用自定义权限']),
            h('div',{class:'permission-options-scroll'},data.value.catalog.filter(item=>item.group===group.value).map(item=>h('div',{class:'permission-option'},[
              h('label',[h('input',{type:'checkbox',disabled:!managed.value,checked:Boolean(grants.value[item.code]),onChange:event=>{dirty.value=true;if(event.target.checked)grants.value[item.code]=item.globalOnly||selected.value.department_id==null?'all':'department';else delete grants.value[item.code]}}),item.label]),
              grants.value[item.code]?h('select',{disabled:!managed.value,value:grants.value[item.code],'aria-label':item.label+'范围',onChange:event=>{grants.value[item.code]=event.target.value;dirty.value=true}},[!item.globalOnly&&selected.value.department_id!=null?h('option',{value:'department'},'仅本部门'):null,h('option',{value:'all'},'全社团')]):null,
            ]))),
          ]:null,
          h('div',{class:'permission-save-bar'},[h('label',['变更原因',h('input',{value:reason.value,placeholder:'填写本次授权的原因',maxlength:1000,onInput:event=>{reason.value=event.target.value}})]),
            button(mode.value==='batch'?'确认授予 '+chosen.value.length+' 位同学':'保存此成员权限',()=>run(async()=>{
              if(mode.value==='batch'){await saveBatch();return}
              if(!window.confirm('确认保存「'+selected.value.display_name+'」的权限？目标后台账号将退出，需要重新登录。'))return
              const result=await api('/permissions/'+selected.value.id,'PUT',{grants:Object.entries(grants.value).map(([code,scope])=>({code,scope})),revision:selected.value.revision||0,managed:managed.value,confirmed:true,reason:reason.value})
              const id=selected.value.id;await refresh();selected.value=data.value.members.find(item=>item.id===id);notice.value=result.message;dirty.value=false
            }),{class:'primary',disabled:busy.value||!reason.value.trim()||(mode.value==='batch'?chosen.value.length===0||chosen.value.length>100||!batchCode.value:!selected.value)}),
          ]),submissionFeedback(notice.value,error.value,busy.value),
        ]),
      ]),
      department.value===null?submissionFeedback(notice.value,error.value,busy.value):null,
      ]),
    ])
  }
}
