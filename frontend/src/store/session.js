import { defineStore } from 'pinia'
import { api } from '../api/index.js'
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
        this.account = await api('/workspace-sessions/current')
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
    async login(username, password, memberAccess = false) {
      if (this.busy) return false
      this.busy = true
      this.error = ''
      try {
        this.account = await api(memberAccess ? '/planning-sessions' : '/admin-sessions', 'POST', { username, password })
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
        await api(this.account?.planningOnly ? '/planning-sessions/current' : '/admin-sessions/current', 'DELETE')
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
