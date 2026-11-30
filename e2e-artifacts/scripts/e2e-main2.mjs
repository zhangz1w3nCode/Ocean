// P2 审核 E2E 第二批：目录型资产多文件、instance 不入库/不被触碰、切分支、结构性入口、默认提交信息
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { connect, ROOT } from './cdp.mjs'

if (!ROOT || !ROOT.startsWith('/tmp/ocean-e2e-')) { console.error('REFUSE', ROOT); process.exit(1) }
const OCEAN = path.join(ROOT, '.ocean')
const git = (...args) => execFileSync('git', ['-C', OCEAN, '-c', 'core.quotepath=false', ...args], { encoding: 'utf-8' }).trim()
const gitLines = (...args) => git(...args).split('\n').filter(Boolean)
const read = (rel) => fs.readFileSync(path.join(OCEAN, rel), 'utf-8')
const exists = (rel) => fs.existsSync(path.join(OCEAN, rel))
const results = []
const record = (id, name, ok, note = '') => { results.push({ id, name, ok, note }); console.log(`${ok ? 'PASS' : 'FAIL'} [${id}] ${name}${note ? ' :: ' + note : ''}`) }

const cdp = await connect()
await cdp.send('Page.bringToFront')
const sleep = cdp.sleep
const text = () => cdp.bodyText()
async function waitText(s, timeout = 8000) {
  const start = Date.now()
  while (Date.now() - start < timeout) { if ((await text()).includes(s)) return true; await sleep(200) }
  return false
}
async function waitGone(s, timeout = 8000) {
  const start = Date.now()
  while (Date.now() - start < timeout) { if (!(await text()).includes(s)) return true; await sleep(200) }
  return false
}
async function clickScoped(scope, t) {
  const pos = await cdp.evaluate(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(scope + ' button')})].find((x) => x.offsetParent !== null && x.textContent.trim() === ${JSON.stringify(t)})
    if (!el) return null
    const r = el.getBoundingClientRect()
    return [r.x + r.width / 2, r.y + r.height / 2]
  })()`)
  if (!pos) return false
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos[0], y: pos[1], button: 'left', clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos[0], y: pos[1], button: 'left', clickCount: 1 })
  return true
}
async function clickStarts(t) {
  const pos = await cdp.evaluate(`(() => {
    const el = [...document.querySelectorAll('main button')].find((x) => x.offsetParent !== null && x.textContent.trim().startsWith(${JSON.stringify(t)}))
    if (!el) return null
    const r = el.getBoundingClientRect()
    return [r.x + r.width / 2, r.y + r.height / 2]
  })()`)
  if (!pos) return false
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos[0], y: pos[1], button: 'left', clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos[0], y: pos[1], button: 'left', clickCount: 1 })
  return true
}
// 状态下拉：点开以「待审/已拒绝/已通过」开头的触发按钮，再在浮层里选项
async function selectStatus(label) {
  const opened = await cdp.evaluate(`(() => {
    const btn = [...document.querySelectorAll('main button')].find((b) => b.offsetParent !== null && /^(待审|已拒绝|已通过)/.test(b.textContent.trim()))
    if (!btn) return false
    btn.click()
    return true
  })()`)
  if (!opened) return false
  await sleep(350)
  return clickOption(label)
}
const setInput = (selector, value) => cdp.evaluate(`(() => {
  const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((x) => x.offsetParent !== null)
  if (!el) return 'not found'
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)})
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
  return 'ok'
})()`)
const shot = (f) => cdp.screenshot(`e2e-artifacts/screenshots/${f}`)
const gotoMain = async (l) => { await clickScoped('aside', l); await sleep(700) }
const gotoSub = async (l) => { await clickScoped('nav.w-44', l); await sleep(700) }

// ---------- 7. 目录型资产：多文件快照 + instance 不入库/不被触碰 ----------
const instanceBefore = read('workflows/demo-wf/instance/run.json')
const createSkill = await cdp.evaluate(`(async () => {
  const res = await window.electronAPI.createSkillDirectory('demo-multi', {
    description: '多文件技能',
    content: '多文件正文',
    scripts: [{ name: 'x.mjs', content: 'export const v = 1\\n' }],
    references: [{ name: 'r.md', content: '参考内容\\n' }],
  })
  return JSON.stringify(res)
})()`)
const createSkillObj = JSON.parse(createSkill)
await gotoMain('审核')
await gotoSub('审核管理')
await selectStatus('待审')
await sleep(500)
await setInput('input[type="text"]', 'demo-multi')
await sleep(900)
const multiCardBody = await text()
const multiFiles = await cdp.evaluate(`(() => {
  const card = [...document.querySelectorAll('main div')].find((d) => d.className.includes('rounded-xl') && d.className.includes('bg-white') && d.textContent.includes('demo-multi'))
  return card ? card.textContent : ''
})()`)
const openedMulti = await cdp.evaluate(`(() => {
  const card = [...document.querySelectorAll('main div')].find((d) => d.className.includes('rounded-xl') && d.className.includes('bg-white') && d.textContent.includes('demo-multi'))
  if (!card) return false
  card.click()
  return true
})()`)
await sleep(1200)
const tabs = await cdp.evaluate(`[...document.querySelectorAll('main button')].filter((b) => b.offsetParent !== null).map((b) => b.textContent.trim()).filter((t) => t.includes('.md') || t.includes('.mjs') || t.includes('json'))`)
await shot('07-review-detail-multifile.png')
const commitCountBefore = Number(gitLines('rev-list', '--count', 'HEAD')[0])
await clickScoped('main', '通过')
await waitGone('变更对比', 8000)
await sleep(1500)
const liveSkillMd = exists('skills/demo-multi/SKILL.md')
const liveScript = exists('skills/demo-multi/scripts/x.mjs')
const liveRef = exists('skills/demo-multi/references/r.md')
const commitPaths = gitLines('show', '--name-only', '--format=', 'HEAD').sort()
const instanceAfter = read('workflows/demo-wf/instance/run.json')
const trackedFiles = gitLines('ls-files')
record('7a', '目录型资产快照为多文件（卡片显示 3 个文件 + 详情多文件标签）',
  createSkillObj.success === true && createSkillObj.queued === true && multiFiles.includes('3 个文件') && tabs.length >= 3,
  `tabs=${tabs.join(' | ')}`)
record('7b', '通过后多文件全部落盘，且一条 commit 只含该技能',
  liveSkillMd && liveScript && liveRef && commitPaths.length === 3 && commitPaths.every((p) => p.startsWith('skills/demo-multi/')),
  commitPaths.join(','))
record('7c', '工作流 instance/ 未被触碰且不入库',
  instanceAfter === instanceBefore && exists('workflows/demo-wf/instance/run.json') && !trackedFiles.some((f) => f.includes('instance/')),
  `instance=${instanceAfter.trim()}`)

// ---------- 8. 改托管分支 ----------
await gotoMain('审核')
await gotoSub('设置')
const branchesBefore = gitLines('branch', '--format=%(refname:short)')
const commitsBeforeSwitch = Number(gitLines('rev-list', '--count', 'HEAD')[0])
await setInput('input[type="text"]', 'assets-test')
await sleep(300)
const savedBranch = await clickScoped('main', '保存')
await waitText('托管分支已切换为 assets-test', 8000)
await sleep(1500)
const branchNow = gitLines('branch', '--show-current')
const commitsAfterSwitch = Number(gitLines('rev-list', '--count', 'HEAD')[0])
const branchesAfter = gitLines('branch', '--format=%(refname:short)')
record('8', '切换托管分支（历史保留、旧分支仍在）',
  savedBranch && branchNow === 'assets-test' && commitsAfterSwitch === commitsBeforeSwitch && branchesAfter.includes('ocean-assets'),
  `branches=${branchesAfter.join(',')} commits=${commitsAfterSwitch}`)
await shot('08-review-settings-branch.png')
await shot('03-review-settings-managed.png')

// ---------- 9. 托管期结构性入口 ----------
await gotoMain('工作流')
await gotoSub('节点')
await sleep(800)
const nodesBody = await text()
const trashIcons = await cdp.evaluate(`document.querySelectorAll('main svg.lucide-trash-2').length`)
// 删除按钮保持可见（与 main 一致）；托管开启时点击给一句说明，不弹错误
const clickedTrash = await cdp.evaluate(`(() => {
  const btn = document.querySelector('main svg.lucide-trash-2')?.closest('button')
  if (!btn) return false
  btn.click()
  return true
})()`)
await sleep(700)
const deleteToast = (await text()).includes('审核托管中暂不支持删除')
const confirmClosed = !(await text()).includes('确认删除')
const noPendingBadge = !nodesBody.includes('待审')
record('9a', '托管期资产页与 main 一致：删除按钮可见、点击给说明且不弹确认', trashIcons > 0 && clickedTrash && deleteToast && confirmClosed && noPendingBadge,
  `trash=${trashIcons} toast=${deleteToast}`)
await gotoMain('知识')
await sleep(800)
const knowledgeNav = await cdp.evaluate(`[...document.querySelectorAll('nav.w-44 button')].filter((b) => b.offsetParent !== null).map((b) => b.textContent.trim())`)
record('9b', '知识二级菜单已无「审核」「设置」', knowledgeNav.length === 3 && !knowledgeNav.includes('审核') && !knowledgeNav.includes('设置') && knowledgeNav.includes('知识库'),
  knowledgeNav.join(','))

// ---------- 10. LLM 关闭时默认提交信息 ----------
const cfg = JSON.parse(await cdp.evaluate(`(async () => JSON.stringify(await window.electronAPI.loadReviewConfig()))()`))
const lastCommit = gitLines('log', '-1', '--format=%s')[0]
record('10', 'LLM 关闭时 commit message 为默认 chore(...)', cfg.config.llmCommitMessageEnabled === false && /^chore\(skills\): demo-multi \d+$/.test(lastCommit), lastCommit)

fs.writeFileSync('e2e-artifacts/result2.json', JSON.stringify(results, null, 2))
console.log('\n==== 结果表（第二批）====')
for (const r of results) console.log(`${r.ok ? '通过' : '失败'}\t${r.id}\t${r.name}${r.note ? '\t' + r.note : ''}`)
cdp.close()
process.exit(0)
