import { connect } from './cdp.mjs'
const cdp = await connect()

const rect = async (text) => cdp.evaluate(`
  (() => {
    const els = [...document.querySelectorAll('button')].filter(x => x.offsetParent !== null && x.textContent.trim() === ${JSON.stringify(text)})
    return els.map(el => { const r = el.getBoundingClientRect(); return { x: r.x + r.width/2, y: r.y + r.height/2, cls: el.className.slice(0,60) } })
  })()
`)
const realClick = async (text) => {
  const list = await rect(text)
  if (!list || list.length === 0) return 'not found'
  const { x, y } = list[0]
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  return `clicked@${Math.round(x)},${Math.round(y)} (${list.length} matches)`
}

console.log('审核 rects:', JSON.stringify(await rect('审核')))
console.log('real click 审核:', await realClick('审核'))
await cdp.sleep(1200)
console.log('body:', (await cdp.bodyText()).slice(0, 300))
console.log('buttons:', JSON.stringify(await cdp.visibleTexts()))
await cdp.screenshot('e2e-artifacts/screenshots/probe2-review.png')
cdp.close()
