import {clubApiUrl} from '../club-scope.js'
import{h,ref,computed,onMounted,nextTick,watch}from'vue'
import{useAssistantChat}from'../store/assistant-chat.js'
import{onPageRefresh}from'./page-refresh.js'
import{hasFeature}from'./feature-access.js'
import{assistantGreeting,suggestedQuestions}from'./assistant-prompts.js'
import ChatMarkdown from'./chat-markdown.js'
import{previewButton}from'./file-preview.js'
import AssistantMascot from './assistant-mascot.js'

export function chatEnter(event,send){
  if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing&&event.keyCode!==229){event.preventDefault();return send()}
}

export default{
  props:{account:Object,compact:Boolean},
  setup(props){
    const store=useAssistantChat(),historySearch=ref(''),showHistory=ref(!props.compact),memoryOpen=ref(false),textarea=ref(null),messagesElement=ref(null)
    const showRounds=ref(!props.compact),activeRound=ref(null),roundElements=new Map()
    const historyButton=ref(null),roundsButton=ref(null)
    function toggleHistory(){showHistory.value=!showHistory.value;if(props.compact&&showHistory.value)showRounds.value=false}
    function toggleRounds(){showRounds.value=!showRounds.value;if(props.compact&&showRounds.value)showHistory.value=false}
    function closePanel(kind){
      if(kind==='history')showHistory.value=false;else showRounds.value=false
      nextTick(()=>{(kind==='history'?historyButton.value:roundsButton.value)?.focus()})
    }
    const rounds=computed(()=>(store.current?.messages||[]).filter(item=>item.role==='user'))
    function jumpRound(id){
      const element=roundElements.get(id);if(!element)return
      activeRound.value=id
      if(messagesElement.value){const container=messagesElement.value;container.scrollTo({top:container.scrollTop+element.getBoundingClientRect().top-container.getBoundingClientRect().top-10,behavior:'smooth'})}
      else element.scrollIntoView({block:'start',behavior:'smooth'})
    }
    store.bindOwner(props.account)
    if(props.compact)onMounted(()=>{store.load(props.account);nextTick(()=>textarea.value?.focus())})
    else onPageRefresh(()=>store.load(props.account))
    async function sendQuestion(text){
      const refocus=typeof document!=='undefined'&&document.activeElement===textarea.value
      await store.send(text);await nextTick()
      if(messagesElement.value)messagesElement.value.scrollTop=messagesElement.value.scrollHeight
      if(refocus&&textarea.value&&(document.activeElement===document.body||document.activeElement===textarea.value))textarea.value.focus()
    }
    watch(()=>store.current?.id,()=>{nextTick(()=>{if(messagesElement.value)messagesElement.value.scrollTop=messagesElement.value.scrollHeight})})
    const sourceView=message=>message.retrieval||message.sources?.length?h('details',{class:'chat-references'},[
      h('summary',message.sources?.length?'查看来源（'+message.sources.length+'）':'查看检索信息'),
      message.retrieval?.mode==='hybrid'?h('small','向量召回 '+message.retrieval.vectorCandidates+' 条，BM25 '+message.retrieval.bm25Candidates+' 条，重排选取 '+message.retrieval.returned+' 条'):null,
      message.citationCheck?h('small',message.citationCheck.status==='quote_verified'?'引用编号与原句已核对，结论仍请结合原件复核':message.citationCheck.status==='partial'?'仅展示已核对要点，其余内容依据不足':message.citationCheck.status==='extractive_fallback'?'生成内容未通过核对，已展示来源原文':'来源按本轮可见范围提供'):null,
      message.sources?.length?h('ul',message.sources.map(source=>h('li',[
        ['system','activity','business','selection'].includes(source.type)
          ?(source.type==='selection'?h('span','['+source.citation+'] '+source.name):h('span','['+source.citation+'] '+source.name))
          :previewButton('['+source.citation+'] '+source.name,clubApiUrl('/api/documents/')+source.id+'/preview'),
        source.location?h('small',source.location):null,source.warning?h('small',source.warning):null,
        source.excerpt?h('details',[h('summary','查看引用片段'),h('p',source.excerpt)]):null,
      ]))):null,
      message.citationCheck?.claims?.length?h('details',[h('summary','逐项引用依据'),...message.citationCheck.claims.map(item=>h('article',[h('p',item.claim),...item.evidence.map(evidence=>h('blockquote','['+evidence.citation+'] '+evidence.quote))]))]):null,
    ]):null
    function memoryPanel(){return h('details',{open:memoryOpen.value,class:'assistant-memory',onToggle:event=>{memoryOpen.value=event.target.open}},[
      h('summary','分层记忆与回答偏好'),
      h('dl',[h('dt','短期记忆'),h('dd','当前对话最近 '+(store.current?.memory?.recentCount||0)+' 个问题，用于理解追问'),h('dt','主题摘要'),h('dd',store.current?.memory?.summary||'对话较长后整理早期问题主题，不保存业务事实'),h('dt','讨论约束'),h('dd','保留预算、方案选择等用户原述约束，以及已核验的系统流程方案；不复用旧业务快照'),h('dt','长期偏好'),h('dd','仅保存你在这里明确选择的表达偏好，不自动记住角色或个人资料')]),
      h('form',{class:'assistant-preference-form',onSubmit:event=>{event.preventDefault();const values=new FormData(event.currentTarget);store.savePreferences({detail:values.get('detail'),format:values.get('format'),remember:values.has('remember')})}},[
        h('label',['回答长度',h('select',{name:'detail',value:store.preferences.detail},[h('option',{value:'concise'},'简洁易懂'),h('option',{value:'detailed'},'详细解释')])]),
        h('label',['表达形式',h('select',{name:'format',value:store.preferences.format},[h('option',{value:'auto'},'自动选择'),h('option',{value:'steps'},'优先分步骤'),h('option',{value:'table'},'优先用表格')])]),
        h('label',[h('input',{name:'remember',type:'checkbox',checked:store.preferences.remember}),'使用对话记忆（关闭后每次独立提问，历史仍可查看）']),
        h('button',{disabled:store.sending||store.loading},'保存偏好'),h('button',{type:'button',disabled:store.sending||store.loading,onClick:()=>store.savePreferences({detail:'concise',format:'auto',remember:true})},'重置偏好'),
      ]),
    ])}
    return()=>h('section',{class:['assistant-chat-workspace',{compact:props.compact,'history-visible':showHistory.value,'rounds-visible':showRounds.value&&rounds.value.length>0}],onKeydown:event=>{
      if(props.compact&&event.key==='Escape'&&!event.isComposing&&(showHistory.value||showRounds.value)){
        event.preventDefault();event.stopPropagation();closePanel(showHistory.value?'history':'rounds')
      }
    }},[
      !props.compact?h('div',{class:'assistant-chat-actions'},[
        h('button',{type:'button','aria-expanded':showHistory.value,onClick:toggleHistory},showHistory.value?'收起对话列表':'查看对话列表'),
        h('button',{type:'button',disabled:store.sending||store.loading,onClick:()=>store.newConversation()},'新对话'),
        h('button',{type:'button','aria-expanded':showRounds.value,onClick:toggleRounds},showRounds.value?'收起轮次定位':'展开轮次定位'),
      ]):null,
      store.cancelNotice?h('p',{role:'status'},store.cancelNotice):null,store.error?h('p',{role:'alert'},store.error):null,
      h('div',{class:'assistant-chat-columns'},[
        showHistory.value?h('aside',{class:'assistant-history','aria-label':'对话列表'},[
          h('div',{class:'assistant-panel-title'},[h('h3','我的对话'),props.compact?h('button',{type:'button','aria-label':'收起对话列表',onClick:()=>closePanel('history')},'×'):null]),h('input',{type:'search',value:historySearch.value,placeholder:'搜索对话',onInput:event=>{historySearch.value=event.target.value}}),
          h('div',{class:'assistant-history-list'},store.conversations.filter(item=>item.title.includes(historySearch.value.trim())).map(item=>h('div',{class:['assistant-history-item',{active:store.current?.id===item.id}],key:item.id},[
            h('button',{type:'button',disabled:store.sending||store.loading,onClick:()=>store.select(item.id),title:item.title},item.title),
            h('button',{type:'button',class:'assistant-remove',disabled:store.sending||store.loading,'aria-label':'移除对话：'+item.title,onClick:()=>{if(window.confirm('从列表移除「'+item.title+'」？它将不再用于对话记忆。'))store.remove(item.id)}},'×'),
          ]))),
          !store.conversations.length?h('p',{class:'empty'},'还没有历史对话，发条消息开始吧。'):null,
        ]):null,
        h('section',{class:'assistant-chat-main'},[
          h('header',{class:'assistant-conversation-heading'},[h('h2',store.current?.title||'社栈助手')]),
          h('div',{class:'chat-toolbar'},[h('label',['检索资料类别',h('select',{value:store.category,disabled:store.sending,onChange:event=>{store.category=event.target.value}},[h('option',{value:''},'全部可访问类别'),...store.categories.map(item=>h('option',{value:item.name},item.name))])])]),
          memoryPanel(),
          h('div',{class:'chat-messages',ref:messagesElement,role:'log','aria-label':'社团助手对话'},[
            ...[{role:'assistant',text:assistantGreeting,greeting:true},...(store.current?.messages||[]),...(store.pendingText?[{id:'pending',role:'user',text:store.pendingText}]:[])].map((message,index)=>h('article',{key:message.id||'greeting',ref:element=>{if(message.role==='user'){if(element)roundElements.set(message.id,element);else roundElements.delete(message.id)}},class:['chat-message',message.role,{'round-highlight':activeRound.value===message.id}]},[
              h('span',{class:'chat-avatar',role:'img','aria-label':message.role==='user'?'你的头像':'社团助手头像'},message.role==='user'?'我':h(AssistantMascot)),
              h('div',{class:'chat-bubble'},[h('strong',{class:'chat-speaker'},message.role==='user'?'你':'社栈助手'),message.role==='assistant'?h(ChatMarkdown,{text:message.text}):h('button',{type:'button',class:'chat-question',disabled:store.sending||store.loading,title:'点击重新提问',onClick:()=>sendQuestion(message.text)},message.text),
                message.selectedText?h('details',{class:'chat-selection-history'},[h('summary','引用的选中内容'),h('blockquote',message.selectedText)]):null,
                (message.greeting&&!store.current?.messages?.length||message.role==='assistant'&&message.id===store.current?.messages?.at(-1)?.id)?h('div',{class:'chat-suggestions'},suggestedQuestions(store.current?.messages).map(text=>h('button',{type:'button',disabled:store.sending||store.loading,onClick:()=>sendQuestion(text)},text))):null,sourceView(message),
              ]),
            ])),store.sending?h('p',{role:'status',class:'chat-thinking'},store.phase||'社栈助手正在查阅资料…'):null,
          ]),
          store.selection?h('aside',{class:'assistant-selection','aria-label':'本次提问引用'},[
            h('div',{class:'assistant-selection-heading'},[h('strong',{title:store.selection.source},'引用：'+store.selection.source),h('button',{type:'button',disabled:store.sending,onClick:()=>{store.selection=null}},'移除引用')]),
            h('details',[h('summary','查看引用内容'),h('blockquote',store.selection.text)]),
            store.selection.truncated?h('small','已截取前4000字'):null,
          ]):null,
          h('form',{class:'chat-composer',onSubmit:event=>{event.preventDefault();sendQuestion()}},[
            props.compact?h('div',{class:'assistant-composer-tools','aria-label':'聊天工具'},[
              h('button',{ref:historyButton,type:'button',class:{active:showHistory.value},'aria-label':'对话列表',title:'对话列表','aria-expanded':showHistory.value,onClick:toggleHistory},'☰'),
              h('button',{type:'button','aria-label':'新对话',title:'新对话',disabled:store.sending||store.loading,onClick:()=>store.newConversation()},'＋'),
              h('button',{ref:roundsButton,type:'button',class:{active:showRounds.value},'aria-label':'轮次定位',title:'轮次定位','aria-expanded':showRounds.value,disabled:!rounds.value.length,onClick:toggleRounds},'⌖'),
            ]):null,
            h('label',['发送消息',h('textarea',{ref:textarea,value:store.draft,required:true,maxlength:2000,disabled:store.sending,placeholder:'输入问题，Enter发送，Shift+Enter换行',onInput:event=>{store.draft=event.target.value},onKeydown:event=>chatEnter(event,()=>sendQuestion())})]),
            store.sending?h('button',{type:'button',onClick:()=>store.stop()},'停止回答'):h('button',{disabled:store.loading||!store.draft.trim()},'发送'),
          ]),
        ]),
        showRounds.value&&rounds.value.length?h('aside',{class:'assistant-rounds','aria-label':'当前对话轮次定位'},[
          h('div',{class:'assistant-panel-title'},[h('h3','轮次定位'),props.compact?h('button',{type:'button','aria-label':'收起轮次定位',onClick:()=>closePanel('rounds')},'×'):null]),h('small','点击定位到问题与回答'),
          h('nav',rounds.value.map((item,index)=>h('button',{type:'button',key:item.id,'aria-current':activeRound.value===item.id?'true':undefined,title:item.text,onClick:()=>jumpRound(item.id)},[h('strong','第 '+(index+1)+' 轮'),h('span',item.text)]))),
        ]):null,
      ]),
    ])
  },
}
