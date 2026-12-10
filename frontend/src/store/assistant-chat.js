import{defineStore}from'pinia'
import{toRaw}from'vue'
import{api,answerStream}from'../api/index.js'
// 开发工具为每个action另建代理，使用稳定的原始状态对象定位同一轮请求。
const activeAnswers=new WeakMap()

// 侧边框与完整页面共用当前对话；草稿只放内存，服务端历史按账号隔离。
export const useAssistantChat=defineStore('assistant-chat',{
  state:()=>({owner:null,epoch:0,open:false,conversations:[],current:null,draft:'',selection:null,drafts:{},category:'',categories:[],preferences:{detail:'concise',format:'auto',remember:true},sending:false,pendingText:'',loading:false,error:'',ready:false,phase:'',cancelNotice:''}),
  actions:{
    bindOwner(account){
      const key=account?String(account.id):null
      if(key!==this.owner){activeAnswers.get(toRaw(this.$state))?.abort();activeAnswers.delete(toRaw(this.$state));const epoch=this.epoch+1;this.$reset();this.owner=key;this.epoch=epoch}
    },
    clear(){activeAnswers.get(toRaw(this.$state))?.abort();activeAnswers.delete(toRaw(this.$state));const epoch=this.epoch+1;this.$reset();this.epoch=epoch},
    async load(account){
      this.bindOwner(account)
      if(this.loading||this.sending)return
      const epoch=this.epoch;this.loading=true;this.error=''
      try{
        const canRead=account?.role==='president'||account?.permissions==null||account.permissions['documents.read']
        const [conversations,preferences,categories]=await Promise.all([api('/assistant-conversations'),api('/assistant-preferences'),canRead?api('/document-categories'):[]])
        if(epoch!==this.epoch)return
        this.conversations=conversations;this.preferences=preferences;this.categories=categories;this.ready=true
        if(this.current){const current=await api('/assistant-conversations/'+this.current.id);if(epoch===this.epoch)this.current=current}
      }catch(error){if(epoch===this.epoch)this.error=error.message}finally{if(epoch===this.epoch)this.loading=false}
    },
    newConversation(){if(this.sending||this.loading)return;if(this.current)this.drafts[this.current.id]=this.draft;this.current=null;this.selection=null;this.draft=this.drafts.new||'';this.error=''},
    async select(id){
      if(this.sending||this.loading||this.current?.id===id)return
      const epoch=this.epoch;this.loading=true;this.error=''
      if(this.current)this.drafts[this.current.id]=this.draft;else this.drafts.new=this.draft
      try{const current=await api('/assistant-conversations/'+id);if(epoch!==this.epoch)return;this.current=current;this.selection=null;this.draft=this.drafts[id]||''}
      catch(error){if(epoch===this.epoch)this.error=error.message}finally{if(epoch===this.epoch)this.loading=false}
    },
    async send(text){
      text=(text??this.draft).trim()
      if(!text||this.sending||this.loading)return
      const epoch=this.epoch;this.sending=true;this.pendingText=text;this.error='';this.cancelNotice='';this.phase='正在准备查询';const controller=new AbortController();activeAnswers.set(toRaw(this.$state),controller)
      try{
        if(!this.current){const created=await api('/assistant-conversations','POST');if(epoch!==this.epoch)return;this.current=created}
        const id=this.current.id
        const current=await answerStream('/assistant-conversations/'+id+'/messages',{question:text,category:this.category||null,revision:this.current.revision,...(this.selection?{selectedText:this.selection.text,selectionSource:this.selection.source}:{})},{signal:controller.signal,onProgress:stage=>{if(epoch===this.epoch)this.phase=stage}})
        if(epoch!==this.epoch)return
        this.current=current;this.selection=null;this.draft='';delete this.drafts[id];delete this.drafts.new
        this.conversations=[{id:current.id,title:current.title,revision:current.revision},...this.conversations.filter(item=>item.id!==id)].slice(0,100)
      }catch(error){if(epoch===this.epoch){
        if(error.name==='AbortError'){
          this.cancelNotice='已停止接收，问题和引用已保留。正在确认本轮状态…'
          if(this.current){try{const saved=await api('/assistant-conversations/'+this.current.id);if(epoch===this.epoch){this.current=saved;this.cancelNotice=saved.messages?.at(-2)?.text===text?'本轮已完成并保存，问题草稿仍保留。':'已停止本轮回答，问题和引用已保留。'}}catch{this.cancelNotice='已停止接收，问题已保留；下次打开对话时确认保存状态。'}}
        }else this.error=error.message
        if(!this.draft)this.draft=text
      }}finally{if(activeAnswers.get(toRaw(this.$state))===controller)activeAnswers.delete(toRaw(this.$state));if(epoch===this.epoch){this.sending=false;this.pendingText='';this.phase=''}}
    },
    stop(){activeAnswers.get(toRaw(this.$state))?.abort()},
    async remove(id){
      if(this.sending||this.loading)return
      const epoch=this.epoch;this.loading=true;this.error=''
      try{await api('/assistant-conversations/'+id+'/deletion','POST',{confirmed:true});if(epoch!==this.epoch)return;this.conversations=this.conversations.filter(item=>item.id!==id);delete this.drafts[id];if(this.current?.id===id){this.current=null;this.draft=''}}
      catch(error){if(epoch===this.epoch)this.error=error.message}finally{if(epoch===this.epoch)this.loading=false}
    },
    async savePreferences(value){
      if(this.sending||this.loading)return
      const epoch=this.epoch;this.loading=true;this.error=''
      try{const saved=await api('/assistant-preferences','PUT',value);if(epoch===this.epoch){this.preferences=saved;if(this.current?.memory){this.current.memory.preferences=saved;if(!saved.remember){this.current.memory.summary='';this.current.memory.recentCount=0}}}}
      catch(error){if(epoch===this.epoch)this.error=error.message}finally{if(epoch===this.epoch)this.loading=false}
    },
  },
})
