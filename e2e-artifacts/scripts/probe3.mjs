import { connect } from './cdp.mjs'
const cdp = await connect()
const events = []
// 直接监听 websocket 上的事件帧
const pages = await (await fetch('http://127.0.0.1:9222/json')).json()
const page = pages.find(p => p.type === 'page' && p.url.includes('localhost:5199'))
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
ws.onmessage = (e) => {
  const m = JSON.parse(e.data)
  if (m.method === 'Runtime.exceptionThrown' || m.method === 'Runtime.consoleAPICalled' || m.method === 'Log.entryAdded') {
    events.push(JSON.stringify(m.params).slice(0, 500))
  }
}
await new Promise(r => { ws.onopen = r })
const send = (method, params = {}) => ws.send(JSON.stringify({ id: ++id, method, params }))
send('Runtime.enable'); send('Log.enable')
await new Promise(r => setTimeout(r, 300))

// 点击「审核」
const pos = await cdp.evaluate(`(() => { const el = [...document.querySelectorAll('button')].find(x => x.offsetParent!==null && x.textContent.trim()==='审核'); const r = el.getBoundingClientRect(); return [r.x+r.width/2, r.y+r.height/2] })()`)
await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos[0], y: pos[1], button: 'left', clickCount: 1 })
await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos[0], y: pos[1], button: 'left', clickCount: 1 })
await cdp.sleep(1500)
console.log('console/errors:', JSON.stringify(events, null, 1).slice(0, 3000))
console.log('main html head:', await cdp.evaluate(`(document.querySelector('main')?.innerHTML || '').slice(0, 400)`))
console.log('selected nav:', await cdp.evaluate(`[...document.querySelectorAll('button')].filter(b => b.className.includes('bg-[#E5E7EB]')).map(b => b.textContent.trim())`))
cdp.close()
