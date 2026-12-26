import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { installWebApi } from './webApiShim'
import './styles/tailwind.css'
// 从 MarkdownRenderer 移出：该 CSS import 是模块级副作用，会让 ui barrel 的任何消费者
// 都被迫把整个 MarkdownRenderer（含 react-markdown/rehype/highlight）拖进启动 chunk。
// 放在入口保持全局生效与原有级联顺序（tailwind 之后）。
import 'highlight.js/styles/github.css'

// 浏览器环境补齐 window.electronAPI（桌面端 preload 已注入时为 no-op）
installWebApi()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)