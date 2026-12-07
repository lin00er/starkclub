import { createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter'
import '@fontsource-variable/sora'
import './style.css'
import './brand.css'
import ClubHome from './home.js'

createRoot(document.getElementById('app')).render(h(ClubHome))
