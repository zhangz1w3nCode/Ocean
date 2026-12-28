import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

export default defineConfig(({ command }) => {
  // 网页端 dev token 走 import.meta.env.VITE_OCEAN_WEB_TOKEN（由 scripts/dev-web.mjs 每次启动
  // 生成随机值传给 vite 进程）。dev 下 import.meta.env 由 vite 按模块注入，故 serve 不用 define
  // （vite:define 插件在 dev 直接提前返回，define 只对 build 生效）。
  // build 时做两道封堵，确保 token 不会进 dist：
  //   1) 把该变量从 process.env 里删掉 → 它不会进入 vite 的 config.env / import.meta.env
  //   2) 显式 define 成空串 → 即使将来有人写 .env 或另有注入点，产物里也只剩 ""
  const isDev = command === 'serve'
  if (!isDev) delete process.env.VITE_OCEAN_WEB_TOKEN

  return {
    define: isDev ? {} : { 'import.meta.env.VITE_OCEAN_WEB_TOKEN': '""' },
    plugins: [react()],
    base: './',
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      rollupOptions: {
        output: {
          // 重依赖单独成块：页面已经按路由懒加载，这里再把「跨页面共享的大库」
          // 固定成独立 chunk，保证入口 chunk 只保留启动必需的框架代码。
          manualChunks(id: string) {
            // CSS 模块（如 highlight.js 主题）不参与 JS 分块：否则入口会为了一个
            // CSS 文件把整个 vendor-markdown JS 块静态拉进来。
            if (/\.css($|\?)/.test(id)) return undefined
            // Vite 的 preload 辅助代码会被动态 import 的 chunk 共享：如果不显式分出来，
            // Rollup 会把它塞进「引用它最多的那个 vendor chunk」（本次是 mermaid），
            // 导致入口 chunk 为了一个几 KB 的 helper 静态依赖 2.8 MB 的 mermaid。
            if (id.includes('vite/preload-helper') || id.includes('vite/modulepreload-polyfill')) return 'vendor-vite-helper'
            // MarkdownRenderer 是「只在弹窗/详情里用」的重模块：单独成 chunk，
            // 否则它会和 Button/Card/ConfirmModal 一起被并进共享 chunk，
            // 让只需要按钮的默认 agents 页也把 react-markdown/rehype/highlight 全拉下来。
            // MarkdownRenderer 只在弹窗/详情里用，但它依赖 storage/stores（被默认页共用）。
            // 把 stores/utils 固定到 app-core，MarkdownRenderer 才能独立成 chunk，
            // 默认 agents 页就不会为了 toast/store 把 react-markdown 全家桶一起拉下来。
            if (id.includes('/src/stores/') || id.includes('/src/utils/')) return 'app-core'
            if (id.endsWith('/src/components/ui/MarkdownRenderer/MarkdownRenderer.tsx') ||
                id.endsWith('/src/components/ui/MarkdownRenderer/WikiLink.tsx')) return 'markdown-renderer'
            if (!id.includes('node_modules')) return undefined
            const match = /node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?([^/]+)/.exec(id)
            const pkg = match ? match[1] : ''
            if (!pkg) return undefined
            if (pkg === 'react' || pkg === 'react-dom' || pkg === 'scheduler') return 'vendor-react'
            if (pkg === 'framer-motion' || pkg === 'motion-dom' || pkg === 'motion-utils') return 'vendor-motion'
            if (pkg === '@dnd-kit' || pkg.startsWith('@dnd-kit.')) return 'vendor-dnd'
            if (pkg === 'lucide-react') return 'vendor-icons'
            if (pkg === '@xyflow' || pkg.startsWith('@xyflow.')) return 'vendor-xyflow'
            if (pkg === '@codemirror' || pkg.startsWith('@codemirror.') || pkg === '@uiw' || pkg.startsWith('@uiw.') || pkg === 'codemirror') return 'vendor-codemirror'
            if (pkg === '@lezer' || pkg.startsWith('@lezer.')) return 'vendor-lezer'
            // Markdown 渲染全家桶（react-markdown/rehype/remark/highlight.js/...)：
            // 它们只在弹窗/详情里用，必须单独成块，不能和 ui 基础组件/图标混在一起。
            if (/react-markdown|rehype-|remark-|highlight\.js|micromark|mdast-util|hast-util|unist-util|^unified$|^vfile|property-information|space-separated-tokens|comma-separated-tokens|character-entities|decode-named-character-reference|html-url-attributes|^zwitch$|longest-streak|markdown-table|^ccount$|trim-lines|^devlop$|^bail$|^trough$|is-plain-obj|estree-util|style-to-object|inline-style-parser/.test(pkg)) return 'vendor-markdown'
            if (pkg === '@dagrejs' || pkg.startsWith('@dagrejs.')) return 'vendor-dagre'
            if (pkg === 'mermaid' || pkg === '@mermaid-js' || pkg.startsWith('@mermaid-js.') || pkg === 'cytoscape' || pkg === 'dagre-d3-es' || pkg === 'katex' || pkg === 'dompurify') return 'vendor-mermaid'
            return undefined
          },
        },
      },
    },
    resolve: {
      alias: {
        '@': resolve(__dirname, './src'),
      },
    },
    server: {
      port: 5173,
    },
    optimizeDeps: {
      include: ['mermaid'],
      exclude: [],
    },
    test: {
      include: ['src/**/*.test.ts', 'electron/**/*.test.ts'],
      setupFiles: ['./src/i18n/testSetup.ts'],
    },
  }
})
