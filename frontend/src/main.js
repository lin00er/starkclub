import { createApp, h } from 'vue'
import { createPinia } from 'pinia'
import { RouterView } from 'vue-router'
import 'element-plus/dist/index.css'
import '@fontsource-variable/inter'
import '@fontsource-variable/sora'
import './style.css'
import './theme.css'
import './auth.css'
import { createAdminRouter } from './router/index.js'

const pinia = createPinia()
const router = createAdminRouter(pinia)
createApp({ render: () => h(RouterView) }).use(pinia).use(router).mount('#app')
