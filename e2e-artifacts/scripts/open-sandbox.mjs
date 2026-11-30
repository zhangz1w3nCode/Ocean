import { connect, ROOT } from './cdp.mjs'
const cdp = await connect()

// 安全网：先把主进程的项目根指到沙盒，任何写入都不会落到真实项目
const guard = await cdp.evaluate(`(async () => {
  const r = await window.electronAPI.setProjectPath(${JSON.stringify(ROOT)})
  return JSON.stringify(r)
})()`)
console.log('guard setProjectPath:', guard)

await cdp.clickText('切换项目')
await cdp.sleep(1500)
console.log('selection buttons:', JSON.stringify(await cdp.visibleTexts()))

// 用原生对话框的返回值把沙盒目录喂给「打开文件夹」
const patched = await cdp.evaluate(`
  (() => {
    window.electronAPI.openFolderDialog = async () => ({ success: true, path: ${JSON.stringify(ROOT)} })
    return typeof window.electronAPI.openFolderDialog
  })()
`)
console.log('patched openFolderDialog:', patched)
console.log('click:', await cdp.clickText('打开文件夹'))
await cdp.sleep(2500)

const info = await cdp.evaluate(`(async () => {
  const status = await window.electronAPI.reviewGitStatus()
  return JSON.stringify(status)
})()`)
console.log('reviewGitStatus:', info)
console.log('body head:', (await cdp.bodyText()).slice(0, 300))
await cdp.screenshot('e2e-artifacts/screenshots/00-project-loaded.png')
cdp.close()
