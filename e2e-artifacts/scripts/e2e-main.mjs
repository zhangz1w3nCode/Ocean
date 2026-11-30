// P2 审核功能桌面端 E2E：CDP 驱动真实 Electron UI + 落盘/git 交叉验证
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { connect, ROOT } from './cdp.mjs'

if (!ROOT || !ROOT.startsWith('/tmp/ocean-e2e-')) {
  console.error('REFUSE: E2E_ROOT 必须是 /tmp/ocean-e2e-* 沙盒，实际为', ROOT)
  process.exit(1)
}
const OCEAN = path.join(ROOT, '.ocean')
const results = []
const evidence = []
const record = (id, name, ok, note = '') => {
  results.push({ id, name, ok, note })
  console.log(`${ok ? 'PASS' : 'FAIL'} [${id}] ${name}${note ? ' :: ' + note : ''}`)
  return ok
}
const ev = (label, value) => evidence.push(`${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)

const git = (...args) => execFileSync('git', ['-C', OCEAN, '-c', 'core.quotepath=false', ...args], { encoding: 'utf-8' }).trim()
const safeGitCount = () => { try { return git('rev-list', '--count', 'HEAD') } catch { return '0 (no repo)' } }
const gitLines = (...args) => git(...args).split('\n').filter(Boolean)
const read = (rel) => fs.readFileSync(path.join(OCEAN, rel), 'utf-8')
const exists = (rel) => fs.existsSync(path.join(OCEAN, rel))

const cdp = await connect()
await cdp.send('Page.bringToFront')
await cdp.send('Page.reload')
await cdp.sleep(3500)

const sleep = cdp.sleep
const text = () => cdp.bodyText()

async function waitText(substr, timeout = 8000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if ((await text()).includes(substr)) return true
    await sleep(200)
  }
  return false
}
async function waitGone(substr, timeout = 8000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (!(await text()).includes(substr)) return true
    await sleep(200)
  }
  return false
}
async function realClick(match, scopeSelector = 'main') {
  const pos = await cdp.evaluate(`(() => {
    const all = [...document.querySelectorAll(${JSON.stringify(scopeSelector + ' button')})].filter((x) => x.offsetParent !== null)
    const el = all.find((x) => {
      const t = x.textContent.trim()
      return ${match} 
    })
    if (!el) return null
    const r = el.getBoundingClientRect()
    return [r.x + r.width / 2, r.y + r.height / 2]
  })()`)
  if (!pos) return false
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousemove', x: pos[0], y: pos[1] })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos[0], y: pos[1], button: 'left', clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos[0], y: pos[1], button: 'left', clickCount: 1 })
  return true
}
const clickText = (t) => realClick(`t === ${JSON.stringify(t)}`)
const clickStarts = (t) => realClick(`t.startsWith(${JSON.stringify(t)})`)
// 一级导航只在 aside 内匹配，二级导航只在 nav 内匹配（避免「设置」这类同名项点错）
async function clickInScope(scopeSelector, t) {
  const pos = await cdp.evaluate(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(scopeSelector + ' button')})]
      .find((x) => x.offsetParent !== null && x.textContent.trim() === ${JSON.stringify(t)})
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
// 下拉菜单选项：只在下拉浮层内匹配（避免命中同名一级导航）
async function clickOption(t) {
  const pos = await cdp.evaluate(`(() => {
    const menu = document.querySelector('div.absolute.top-full')
    if (!menu) return null
    const el = [...menu.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(t)})
    if (!el) return null
    const r = el.getBoundingClientRect()
    return [r.x + r.width / 2, r.y + r.height / 2]
  })()`)
  if (!pos) return false
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos[0], y: pos[1], button: 'left', clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos[0], y: pos[1], button: 'left', clickCount: 1 })
  return true
}
// 在指定容器内按文本点击（卡片/弹窗）
async function clickInside(containerExpr, t) {
  const pos = await cdp.evaluate(`(() => {
    const scope = ${containerExpr}
    if (!scope) return null
    const el = [...scope.querySelectorAll('button')].find((x) => x.offsetParent !== null && x.textContent.trim() === ${JSON.stringify(t)})
    if (!el) return null
    const r = el.getBoundingClientRect()
    return [r.x + r.width / 2, r.y + r.height / 2]
  })()`)
  if (!pos) return false
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos[0], y: pos[1], button: 'left', clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos[0], y: pos[1], button: 'left', clickCount: 1 })
  return true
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
// CodeMirror 6：focus + Input.insertText 走浏览器输入管线
async function typeCodeMirror(value, { clear = true } = {}) {
  const focused = await cdp.evaluate(`(() => {
    const el = [...document.querySelectorAll('.cm-content')].find((x) => x.offsetParent !== null)
    if (!el) return 'not found'
    el.focus()
    return 'focused'
  })()`)
  if (focused !== 'focused') return focused
  if (clear) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 4 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 4 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
  }
  await cdp.send('Input.insertText', { text: value })
  return 'typed'
}
const cmText = () => cdp.evaluate(`[...document.querySelectorAll('.cm-content')].filter(x=>x.offsetParent!==null).map(x=>x.innerText).join('\\n')`)
const shot = (f) => cdp.screenshot(`e2e-artifacts/screenshots/${f}`)

async function gotoMain(pageLabel) {
  await clickInScope('aside', pageLabel)
  await sleep(700)
}
async function gotoSub(label) {
  // 二级侧栏是 nav.w-44；主侧栏的 nav 在 aside 内且没有 w-44，必须排除
  await clickInScope('nav.w-44', label)
  await sleep(700)
}
async function gotoReviewManage() {
  await gotoMain('审核')
  await gotoSub('审核管理')
}
async function gotoNodes() {
  await gotoMain('工作流')
  await gotoSub('节点')
  await sleep(500)
}

// ---------- 环境守卫 ----------
const guard = await cdp.evaluate(`(async () => {
  const s = await window.electronAPI.reviewGitStatus()
  const r = await window.electronAPI.setProjectPath(${JSON.stringify(ROOT)})
  return JSON.stringify({ status: s, project: r })
})()`)
const guardObj = JSON.parse(guard)
const initialBody = await text()
record('0', '沙盒项目已打开（非真实项目）', guardObj.project.projectName === path.basename(ROOT) && initialBody.includes('示例智能体'),
  `project=${guardObj.project.projectName}`)

// ---------- 1. 未托管初态 ----------
await gotoReviewManage()
const manageUnmanaged = (await text()).includes('尚未开启资产 git 托管')
await shot('01-review-manage-unmanaged.png')
await gotoMain('审核')
await gotoSub('设置')
const settingsUnmanaged = (await text()).includes('未开启托管')
await shot('02-review-settings-unmanaged.png')
record('1', '未托管初态（管理页引导态 + 设置页未开启托管）', manageUnmanaged && settingsUnmanaged)

// ---------- 2. 开启托管 ----------
const clickedInit = await clickText('开启托管')
const managedOk = await waitText('已开启托管', 10000)
const settingsBody = await text()
const chipOk = settingsBody.includes('ocean-assets') && settingsBody.includes('.ocean/.git')
record('2a', 'UI 开启托管后显示分支与仓库路径', clickedInit && managedOk && chipOk,
  `commits=${safeGitCount()}`)
await shot('03-review-settings-managed.png')

const gitignore = exists('.gitignore') ? read('.gitignore') : ''
const tracked = gitLines('ls-files')
const onlySix = tracked.every((f) => /^(nodes|resources|agents|knowledges|skills|workflows)\//.test(f) || f === '.gitignore')
record('2b', '仓库与白名单落地（.git 存在、基线提交、仅六类入库）',
  exists('.git') && gitLines('rev-list', '--count', 'HEAD').length === 1 && onlySix && !tracked.some((f) => f.includes('instance/') || f.startsWith('tasks/')) && gitignore.startsWith('*'),
  `tracked=${tracked.length}`)
ev('gitignore', gitignore)
ev('ls-files', tracked)

// ---------- 3. 入队（新建节点） ----------
await gotoNodes()
const nodeListBefore = await text()
await clickText('新建节点')
await sleep(700)
await setInput('input[placeholder="例如：文档解析与内容获取节点"]', '审核新节点')
await setInput('input[placeholder="简要描述这个节点的用途..."]', 'E2E 创建')
const typed = await typeCodeMirror('这是 E2E 新建节点的正文')
await sleep(300)
const modalOpen = (await text()).includes('创建新节点')
const created = await clickText('创建')
const toastQueued = await waitText('已进入审核队列', 5000)
await sleep(800)
const newCardCount = await cdp.evaluate(`
  [...document.querySelectorAll('main div')].filter((d) => d.className.includes('rounded-xl') && d.className.includes('bg-white') && d.textContent.includes('审核新节点')).length
`)
const newNotListed = newCardCount === 0 && !nodeListBefore.includes('审核新节点')
record('3a', '新建节点入队有 toast 且列表不出现新条目', modalOpen && created && toastQueued && newNotListed,
  `cm=${typed}`)
await gotoReviewManage()
const cardVisible = await waitText('审核新节点', 6000)
const nodeCardOk = cardVisible && (await text()).includes('节点') && (await text()).includes('待审核')
record('3b', '审核管理页出现待审卡（类型=节点）', nodeCardOk)

// ---------- 4. 筛选与搜索 ----------
// 追加一条技能待审（CLI 入队，验证跨端队列一致性）
execFileSync('node', ['electron/dist/bin/ocean.js', 'skill', 'update', 'demo', '--content', '技能正文（E2E 入队）', '--root', ROOT], { encoding: 'utf-8' })
await cdp.evaluate(`(() => { const b = document.querySelector('button[title="刷新"]'); if (b) b.click(); return true })()`)
await sleep(1200)
const twoPending = (await text()).includes('demo') && (await text()).includes('审核新节点')
// 类型筛选：技能
await clickText('全部类型')
await sleep(300)
const pickedSkill = await clickOption('技能')
await sleep(800)
const filterBody = await text()
const typeFilterOk = pickedSkill && filterBody.includes('demo') && !filterBody.includes('审核新节点')
// 复位类型筛选：点当前的「技能」触发器 → 选「全部类型」
await clickText('技能')
await sleep(300)
await clickOption('全部类型')
await sleep(500)
await setInput('input[type="text"]', '审核新节点')
await sleep(800)
const searchBody = await text()
const searchOk = searchBody.includes('审核新节点') && !searchBody.includes('技能正文（E2E 入队）')
record('4a', '类型筛选（技能）只剩技能卡', twoPending && typeFilterOk)
record('4b', '搜索命中资产名', searchOk, searchBody.includes('审核新节点') ? '' : '未命中')
// 状态筛选切换
await setInput('input[type="text"]', '')
await sleep(500)
await selectStatus('已拒绝')
await sleep(800)
const rejectedEmpty = (await text()).includes('暂无已拒绝的变更')
await selectStatus('已通过')
await sleep(800)
const approvedHasBaseline = (await text()).includes('资产托管基线')
await selectStatus('待审')
await sleep(800)
record('4c', '状态筛选切换（已拒绝空态 / 已通过含基线提交 / 回到待审）', rejectedEmpty && approvedHasBaseline)
await shot('04-review-manage-cards.png')

// ---------- 5. 详情与通过 ----------
await setInput('input[type="text"]', '审核新节点')
await sleep(700)
// 打开节点卡片（点击卡片文字所在卡片）
const cardOpened = await cdp.evaluate(`(() => {
  const el = [...document.querySelectorAll('div')].find((d) => d.className.includes('rounded-xl') && d.className.includes('bg-white') && d.textContent.includes('审核新节点'))
  if (!el) return false
  el.click()
  return true
})()`)
await sleep(900)
const detailBody = await text()
const diffHasContent = detailBody.includes('变更对比') && detailBody.includes('这是 E2E 新建节点的正文')
await shot('05-review-detail-diff.png')
const commitCountBefore = Number(gitLines('rev-list', '--count', 'HEAD')[0])
await clickText('通过')
await waitGone('变更对比', 6000)
await sleep(1500)
const liveNode = exists('nodes/审核新节点.md') ? read('nodes/审核新节点.md') : ''
const commitsAfter = gitLines('log', '--oneline')
const newCommit = commitsAfter[0] || ''
const commitPaths = gitLines('show', '--name-only', '--format=', 'HEAD')
const snapshotGone = !fs.existsSync(path.join(OCEAN, 'reviewQueue', 'nodes', '审核新节点')) || fs.readdirSync(path.join(OCEAN, 'reviewQueue', 'nodes', '审核新节点')).length === 0
record('5a', '详情 diff 显示新增内容', cardOpened && diffHasContent)
record('5b', '通过后线上文件落盘且 reviewStatus: approved', liveNode.includes('reviewStatus: approved') && liveNode.includes('这是 E2E 新建节点的正文'), liveNode.replace(/\n/g, '|').slice(0, 120))
record('5c', '一条 commit 且只含该资产路径', commitsAfter.length === commitCountBefore + 1 && commitPaths.length === 1 && commitPaths[0] === 'nodes/审核新节点.md', `${newCommit} | ${commitPaths.join(',')}`)
record('5d', '队列快照目录消失', snapshotGone)
// 已通过列表 + 角标消失
await setInput('input[type="text"]', '')
await selectStatus('已通过')
await sleep(1000)
const approvedHasNew = (await text()).includes('审核新节点')
record('5e', '「已通过」列表出现该条', approvedHasNew)
await gotoNodes()
const nodesPageAfterApprove = await text()
const readsApproved = nodesPageAfterApprove.includes('这是 E2E 新建节点的正文')
record('(a)', '通过后立刻切到节点页读到新内容', readsApproved)

// ---------- 6. 更新 + 拒绝 ----------
// 连续两次更新同一节点（都不通过），验证同一资产多条待审并存
const openNodeCard = async (name) => cdp.evaluate(`(() => {
  const el = [...document.querySelectorAll('main div')].find((d) =>
    d.className.includes('rounded-xl') && d.className.includes('bg-white') && d.textContent.includes(${JSON.stringify(name)}))
  if (!el) return false
  el.click()
  return true
})()`)
await gotoNodes()
await openNodeCard('示例节点')
await sleep(900)
await clickText('编辑')
await sleep(800)
await typeCodeMirror('拒绝测试正文A')
await sleep(300)
const savedA = await clickText('保存')
await waitText('已进入审核队列', 5000)
await sleep(1000)
const badgeVisible = (await text()).includes('待审')
await openNodeCard('示例节点')
await sleep(900)
await clickText('编辑')
await sleep(800)
await typeCodeMirror('拒绝测试正文B')
await sleep(300)
const savedB = await clickText('保存')
await waitText('已进入审核队列', 5000)
await sleep(1000)
const nodesAfterQueuedEdits = await text()
const noPendingMarker = !nodesAfterQueuedEdits.includes('待审')
const listStillApproved = nodesAfterQueuedEdits.includes('初始正文') && !nodesAfterQueuedEdits.includes('拒绝测试正文')
record('6a', '更新同一节点入队：列表无待审标记且仍是线上已通过内容', savedA && savedB && noPendingMarker && listStillApproved,
  `noMarker=${noPendingMarker} stillApproved=${listStillApproved}`)

await gotoReviewManage()
await setInput('input[type="text"]', '示例节点')
await sleep(900)
const pendingCards = await cdp.evaluate(`
  [...document.querySelectorAll('div')].filter((d) => d.className.includes('rounded-xl') && d.className.includes('bg-white') && d.textContent.includes('示例节点') && d.textContent.includes('待审核')).length
`)
record('6b', '同一资产两条待审并存', pendingCards === 2, `cards=${pendingCards}`)
await shot('06-review-two-pending-same-asset.png')

// 打开最早的卡片（DOM 顺序 = 时间戳升序）→ 拒绝
const opened2 = await cdp.evaluate(`(() => {
  const cards = [...document.querySelectorAll('div')].filter((d) => d.className.includes('rounded-xl') && d.className.includes('bg-white') && d.textContent.includes('示例节点') && d.textContent.includes('待审核'))
  if (!cards.length) return false
  cards[0].click()
  return true
})()`)
await sleep(900)
await clickText('拒绝')
await sleep(800)
const rejectModalOpen = (await text()).includes('拒绝该审核')
await clickText('确认拒绝')
await sleep(500)
const emptyBlocked = (await text()).includes('拒绝原因不能为空') && (await text()).includes('拒绝该审核')
await setInput('textarea', '描述不清')
await sleep(200)
await clickText('确认拒绝')
await waitGone('拒绝该审核', 7000)
await sleep(1200)
const liveAfterReject = read('nodes/示例节点.md')
const commitsAfterReject = gitLines('rev-list', '--count', 'HEAD')
record('6c', '拒绝详情：空原因不能提交、填原因后可提交', opened2 && rejectModalOpen && emptyBlocked)
const liveUnchanged = !liveAfterReject.includes('拒绝测试正文') && liveAfterReject.includes('初始正文')
const rejectNoCommit = commitsAfterReject[0] === String(commitCountBefore + 1)
const rejectedSnapshotKept = fs.existsSync(path.join(OCEAN, 'reviewQueue', 'nodes', '示例节点'))
record('6d', '拒绝后线上未变、git 无新提交、快照保留', liveUnchanged && rejectNoCommit && rejectedSnapshotKept,
  `commits=${commitsAfterReject[0]} snapshotKept=${rejectedSnapshotKept}`)
await selectStatus('已拒绝')
await sleep(1000)
const rejectedBody = await text()
record('6e', '已拒绝卡片显示拒绝原因', rejectedBody.includes('描述不清') && rejectedBody.includes('示例节点'))
await gotoNodes()
const nodesPageAfterReject = await text()
record('(b)', '拒绝后切到节点页仍是旧内容', nodesPageAfterReject.includes('初始正文') && !nodesPageAfterReject.includes('拒绝测试正文'))

fs.writeFileSync('e2e-artifacts/result.json', JSON.stringify({ results, evidence }, null, 2))
console.log('\n==== 结果表 ====')
for (const r of results) console.log(`${r.ok ? '通过' : '失败'}\t${r.id}\t${r.name}${r.note ? '\t' + r.note : ''}`)
cdp.close()
process.exit(0)
