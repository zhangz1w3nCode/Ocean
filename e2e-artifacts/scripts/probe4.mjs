import { connect } from './cdp.mjs'
const cdp = await connect()
await cdp.send('Page.bringToFront')
await cdp.sleep(500)
console.log('project body:', (await cdp.bodyText()).slice(0, 160))
const clickText = async (t) => {
  const pos = await cdp.evaluate(`(() => { const el = [...document.querySelectorAll('button')].find(x => x.offsetParent!==null && x.textContent.trim()===${JSON.stringify(t)}); if(!el) return null; const r = el.getBoundingClientRect(); return [r.x+r.width/2, r.y+r.height/2] })()`)
  if (!pos) return 'not found'
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos[0], y: pos[1], button: 'left', clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos[0], y: pos[1], button: 'left', clickCount: 1 })
  return 'clicked'
}
console.log('click 审核:', await clickText('审核'))
for (let i = 0; i < 10; i++) {
  await cdp.sleep(300)
  const t = (await cdp.bodyText()).slice(0, 120)
  if (t.includes('审核管理')) { console.log('review page ready after', (i+1)*300, 'ms'); break }
  if (i === 9) console.log('NOT ready, body:', t)
}
console.log('buttons:', JSON.stringify(await cdp.visibleTexts()))
await cdp.screenshot('e2e-artifacts/screenshots/probe4-review.png')
cdp.close()
process.exit(0)
