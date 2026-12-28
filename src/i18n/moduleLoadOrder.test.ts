import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { afterAll, describe, expect, it } from 'vitest'

/**
 * P1-1 回归：main.tsx 是静态 import App（以及 store/hooks/utils）之后才 await initI18n()，
 * 因此任何模块顶层 `i18n.t()` 都发生在 i18n 未初始化时，并会把空串永久固化。
 *
 * vitest 的 setupFiles 会先初始化全局 i18n（且 i18next 默认导出是进程级单例），
 * 进程内测不出「init 之前」的真实顺序。这里在独立 node 进程里按真实启动顺序
 * （先 import 业务模块，再 initI18n）跑一遍，断言初始化后文案非空。
 */
const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
const outDir = mkdtempSync(join(tmpdir(), 'ocean-i18n-order-'))
const outfile = join(outDir, 'probe.cjs')

const probeSource = `
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { useReferenceItems } from './src/hooks/useReferenceItems'
import { useFlowEditorStore } from './src/stores/flowEditorStore'
import { getUnchangedAssetMessage } from './src/utils/reviewFeedback'
import i18n, { initI18n } from './src/i18n'
import { FlowToolbar } from './src/components/flow/FlowToolbar'

// Modal（ApplyModal 即使在关闭态也会渲染）在 SSR 下用 window.innerWidth 计算初始尺寸
globalThis.window = { innerWidth: 1200, innerHeight: 800 }

// 真实顺序：以上静态 import 全部先于 initI18n() 求值（同 main.tsx）
const beforeInit = {
  initialized: i18n.isInitialized,
  directT: i18n.t('reference:library.agents'),
  workflowName: useFlowEditorStore.getState().workflowName,
}

const Probe = () => {
  const items = useReferenceItems()
  return createElement('pre', null, JSON.stringify(items.filter((item) => item.isLibrary).map((item) => item.name)))
}

async function main() {
  await initI18n('en-US')
  const afterInit = {
    initialized: i18n.isInitialized,
    directT: i18n.t('reference:library.agents'),
    unchanged: getUnchangedAssetMessage(),
    workflowName: useFlowEditorStore.getState().workflowName,
    libraryNamesRendered: renderToStaticMarkup(createElement(Probe)),
    toolbarHtml: renderToStaticMarkup(createElement(FlowToolbar)),
  }

  await i18n.changeLanguage('zh-CN')
  const afterSwitch = {
    directT: i18n.t('reference:library.agents'),
    unchanged: getUnchangedAssetMessage(),
    workflowName: useFlowEditorStore.getState().workflowName,
    libraryNamesRendered: renderToStaticMarkup(createElement(Probe)),
  }

  console.log(JSON.stringify({ beforeInit, afterInit, afterSwitch }))
}

void main()
`

afterAll(() => {
  rmSync(outDir, { recursive: true, force: true })
})

describe('模块加载顺序：import 早于 initI18n', () => {
  it('初始化后引用库 7 个名称、unchanged 文案、工作流默认名均能解析', async () => {
    await build({
      stdin: { contents: probeSource, resolveDir: repoRoot, loader: 'tsx', sourcefile: 'module-load-order-probe.tsx' },
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile,
      logLevel: 'silent',
    })

    const stdout = execFileSync(process.execPath, [outfile], { encoding: 'utf8' })
    const result = JSON.parse(stdout) as {
      beforeInit: { initialized?: boolean; directT: string; workflowName: string }
      afterInit: { initialized: boolean; directT: string; unchanged: string; workflowName: string; libraryNamesRendered: string; toolbarHtml: string }
      afterSwitch: { directT: string; unchanged: string; workflowName: string; libraryNamesRendered: string }
    }

    // 复现前提：initI18n 之前 t() 为空，模块在此时已被 import 求值
    expect(result.beforeInit.initialized).not.toBe(true)
    expect(result.beforeInit.directT).toBe('')
    expect(result.beforeInit.workflowName).toBe('')

    // 修复前：引用库名 7 个空串、unchanged 空串、workflowName 空串。
    expect(result.afterInit.initialized).toBe(true)
    expect(result.afterInit.directT).toBe('Agent Library')
    expect(result.afterInit.unchanged).toBe('No difference from live; not queued')
    expect(result.afterInit.workflowName).toBe('')
    expect(result.afterInit.libraryNamesRendered).toBe(
      '<pre>[&quot;Agent Library&quot;,&quot;Node Library&quot;,&quot;Workflow Library&quot;,&quot;Resource File Library&quot;,&quot;Skill Library&quot;,&quot;Knowledge Library&quot;,&quot;Codebase Library&quot;]</pre>',
    )
    // 渲染时解析默认工作流名，而不是模块加载期的空常量
    expect(result.afterInit.toolbarHtml).toContain('Untitled Workflow')

    // 切换语言后所有值跟随当前语言重新解析
    expect(result.afterSwitch.directT).toBe('智能体库')
    expect(result.afterSwitch.unchanged).toBe('与线上无差异，未入队')
    expect(result.afterSwitch.libraryNamesRendered).toBe(
      '<pre>[&quot;智能体库&quot;,&quot;节点库&quot;,&quot;工作流库&quot;,&quot;资源文件库&quot;,&quot;技能库&quot;,&quot;知识库&quot;,&quot;代码库&quot;]</pre>',
    )
  }, 30_000)
})
