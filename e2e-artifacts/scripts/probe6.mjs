import { connect } from './cdp.mjs'
const cdp = await connect()
const clickIn = async (sel, t) => {
  const pos = await cdp.evaluate(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel + ' button')})].find(x => x.offsetParent!==null && x.textContent.trim() === ${JSON.stringify(t)}); if (!el) return null; const r=el.getBoundingClientRect(); return [r.x+r.width/2, r.y+r.height/2] })()`)
  if (!pos) return 'not found'
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos[0], y: pos[1], button: 'left', clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos[0], y: pos[1], button: 'left', clickCount: 1 })
  return 'clicked'
}
await clickIn('aside', '审核')
await cdp.sleep(800)
await clickIn('nav.w-44', '审核管理')
await cdp.sleep(800)
console.log('body:', (await cdp.bodyText()).slice(0, 300).replace(/\n/g, '|'))
const cards = await cdp.evaluate(`[...document.querySelectorAll('main div')].filter(d => d.className.includes('rounded-xl') && d.textContent.includes('审核新节点')).map(d => ({ cls: d.className.slice(0, 40), txt: d.textContent.slice(0, 40) }))`)
console.log('cards:', JSON.stringify(cards))
const clicked = await cdp.evaluate(`(() => { const el = [...document.querySelectorAll('main div')].find(d => d.className.includes('rounded-xl') && d.textContent.includes('审核新节点')); if(!el) return 'no card'; el.click(); return 'clicked' })()`)
console.log('card click:', clicked)
await cdp.sleep(1200)
const body2 = await cdp.bodyText()
console.log('modal?', body2.includes('变更对比'), '| body:', body2.slice(0, 500).replace(/\n/g, '|'))
console.log('modal buttons:', await cdp.evaluate(`[...document.querySelectorAll('main button')].filter(b=>b.offsetParent!==null).map(b=>b.textContent.trim())`))
await cdp.screenshot('e2e-artifacts/screenshots/probe6-detail.png')
cdp.close(); process.exit(0)
