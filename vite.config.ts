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
    },
  }
})
