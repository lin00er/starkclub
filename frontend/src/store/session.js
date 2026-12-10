import { defineStore } from 'pinia'
import { api, platformApi } from '../api/index.js'
import {currentClubCode} from '../club-scope.js'
import{useAssistantChat}from'./assistant-chat.js'

let restoration

export const useSession = defineStore('admin-session', {
  state: () => ({ account: null, ready: false, busy: false, error: '' }),
  actions: {
    restore() {
      if (this.ready) return
      restoration ??= this.loadSession().finally(() => { restoration = undefined })
      return restoration
    },
    async loadSession() {
      try {
        if(currentClubCode())this.account = await api('/workspace-sessions/current')
        else {
          try {this.account = await platformApi('/sessions/current')}
          catch(error){if(error.status!==401)throw error;this.account = await api('/workspace-sessions/current')}
        }
        this.error = ''
        this.ready = true
      } catch (failure) {
        if (failure.status === 401) {
          this.account = null
          this.ready = true
        } else {
          this.error = '暂时无法连接管理服务，请重试'
          this.ready = false
        }
      }
    },
    expire() {
      useAssistantChat().clear()
      this.account = null
      this.ready = true
      this.error = '登录已失效，请重新登录'
    },
    async login(username, password) {
      if (this.busy) return false
      this.busy = true
      this.error = ''
      try {
        try {
          this.account = await platformApi('/sessions', 'POST', {username,password})
        } catch(error) {
          if(error.status!==401)throw error
          this.account = await api('/workspace-sessions', 'POST', { username, password })
        }
        if(this.account.platformOnly && currentClubCode()){
          try{this.account=await platformApi('/clubs/'+encodeURIComponent(currentClubCode())+'/sessions','POST')}
          catch(error){if(error.status!==403)throw error}
        }
        this.ready = true
        return true
      } catch (failure) {
        this.error = failure.message
        return false
      } finally {
        this.busy = false
      }
    },
    async logout() {
      if (this.busy) return false
      this.busy = true
      this.error = ''
      try {
        if(!this.account?.platformOnly)await api(this.account?.planningOnly ? '/planning-sessions/current' : '/admin-sessions/current', 'DELETE')
        if(this.account?.platformOnly||this.account?.platformAccount)await platformApi('/sessions/current','DELETE')
        useAssistantChat().clear()
        this.account = null
        return true
      } catch (failure) {
        this.error = failure.message
        return false
      } finally {
        this.busy = false
      }
    },
  },
})
