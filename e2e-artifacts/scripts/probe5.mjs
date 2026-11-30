import { connect } from './cdp.mjs'
const cdp = await connect()
await cdp.send('Page.bringToFront')
const clickIn = async (sel, t) => {
  const pos = await cdp.evaluate(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel + ' button')})].find(x => x.offsetParent!==null && x.textContent.trim() === ${JSON.stringify(t)}); if (!el) return null; const r = el.getBoundingClientRect(); return [r.x+r.width/2, r.y+r.height/2] })()`)
  if (!pos) return 'not found'
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos[0], y: pos[1], button: 'left', clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos[0], y: pos[1], button: 'left', clickCount: 1 })
  return 'clicked'
}
console.log('body0:', (await cdp.bodyText()).slice(0, 100).replace(/\n/g, '|'))
console.log('aside count:', await cdp.evaluate(`document.querySelectorAll('aside button').length`))
console.log('click 审核:', await clickIn('aside', '审核'))
await cdp.sleep(1000)
console.log('body1:', (await cdp.bodyText()).slice(0, 400).replace(/\n/g, '|'))
console.log('nav buttons:', await cdp.evaluate(`[...document.querySelectorAll('nav button')].filter(x=>x.offsetParent!==null).map(x=>x.textContent.trim())`))
console.log('click 审核管理:', await clickIn('nav', '审核管理'))
await cdp.sleep(1000)
console.log('body2:', (await cdp.bodyText()).slice(0, 400).replace(/\n/g, '|'))
console.log('click 设置(nav):', await clickIn('nav', '设置'))
await cdp.sleep(1000)
console.log('body3:', (await cdp.bodyText()).slice(0, 500).replace(/\n/g, '|'))
console.log('buttons:', JSON.stringify(await cdp.visibleTexts()))
cdp.close(); process.exit(0)
