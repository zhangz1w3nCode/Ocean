import { connect } from './cdp.mjs'
const cdp = await connect()
const clickScoped = async (scope, t) => {
  const pos = await cdp.evaluate(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(scope + ' button')})].find(x => x.offsetParent!==null && x.textContent.trim() === ${JSON.stringify(t)}); if(!el) return null; const r=el.getBoundingClientRect(); return [r.x+r.width/2, r.y+r.height/2] })()`)
  if (!pos) return false
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos[0], y: pos[1], button: 'left', clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos[0], y: pos[1], button: 'left', clickCount: 1 })
  return true
}
await clickScoped('aside', '工作流'); await cdp.sleep(800)
await clickScoped('nav.w-44', '节点'); await cdp.sleep(1000)
console.log('body:', (await cdp.bodyText()).slice(0, 500).replace(/\n/g, '|'))
console.log('trash:', await cdp.evaluate(`document.querySelectorAll('main svg.lucide-trash-2').length`))
const st = await cdp.evaluate(`(async () => JSON.stringify(await window.electronAPI.reviewGitStatus()))()`)
console.log('status:', st)
await cdp.screenshot('e2e-artifacts/screenshots/probe7-nodes-managed.png')
cdp.close(); process.exit(0)
