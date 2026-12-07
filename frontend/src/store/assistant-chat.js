import{defineStore}from'pinia'
import{api}from'../api/index.js'

// 侧边框与完整页面共用当前对话；草稿只放内存，服务端历史按账号隔离。
export const useAssistantChat=defineStore('assistant-chat',{
  state:()=>({owner:null,epoch:0,open:false,conversations:[],current:null,draft:'',selection:null,drafts:{},category:'',categories:[],preferences:{detail:'concise',format:'auto',remember:true},sending:false,pendingText:'',loading:false,error:'',ready:false}),
  actions:{
    bindOwner(account){
      const key=account?String(account.id):null
      if(key!==this.owner){const epoch=this.epoch+1;this.$reset();this.owner=key;this.epoch=epoch}
    },
    clear(){const epoch=this.epoch+1;this.$reset();this.epoch=epoch},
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
      const epoch=this.epoch;this.sending=true;this.pendingText=text;this.error=''
      try{
        if(!this.current){const created=await api('/assistant-conversations','POST');if(epoch!==this.epoch)return;this.current=created}
        const id=this.current.id
        const current=await api('/assistant-conversations/'+id+'/messages','POST',{question:text,category:this.category||null,revision:this.current.revision,...(this.selection?{selectedText:this.selection.text,selectionSource:this.selection.source}:{})})
        if(epoch!==this.epoch)return
        this.current=current;this.selection=null;this.draft='';delete this.drafts[id];delete this.drafts.new
        this.conversations=[{id:current.id,title:current.title,revision:current.revision},...this.conversations.filter(item=>item.id!==id)].slice(0,100)
      }catch(error){if(epoch===this.epoch){this.error=error.message;if(!this.draft)this.draft=text}}finally{if(epoch===this.epoch){this.sending=false;this.pendingText=''}}
    },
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
