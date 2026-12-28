import React from 'react'
import ReactDOM from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import App from './App'
import { installWebApi } from './webApiShim'
import './styles/tailwind.css'
// 从 MarkdownRenderer 移出：该 CSS import 是模块级副作用，会让 ui barrel 的任何消费者
// 都被迫把整个 MarkdownRenderer（含 react-markdown/rehype/highlight）拖进启动 chunk。
// 放在入口保持全局生效与原有级联顺序（tailwind 之后）。
import 'highlight.js/styles/github.css'
import i18n, { DEFAULT_LANGUAGE, initI18n } from './i18n'
import { loadAppConfig, loadProjectLanguage } from './utils/storage'

// 浏览器环境补齐 window.electronAPI（桌面端 preload 已注入时为 no-op）
installWebApi()

// 首屏渲染前先读 lastProjectPath 对应项目的 general.json language 并完成 i18n 初始化，避免中文闪切。
async function bootstrap(): Promise<void> {
  let language = DEFAULT_LANGUAGE
  try {
    const config = await loadAppConfig()
    // 语言是项目级配置：先拿到 lastProjectPath，再读该项目 general.json；
    // 无项目、无文件或值非法时 loadProjectLanguage 会回落 zh-CN。
    if (config.lastProjectPath) {
      language = await loadProjectLanguage(config.lastProjectPath)
    }
  } catch (error) {
    console.error('读取应用配置失败，使用默认语言:', error)
  }
  await initI18n(language)

  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <I18nextProvider i18n={i18n}>
        <App />
      </I18nextProvider>
    </React.StrictMode>,
  )
}

void bootstrap()
