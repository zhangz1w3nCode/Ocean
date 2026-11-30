// 复用型 CDP 客户端：发现页面 → WebSocket → evaluate/click/type/screenshot
import fs from 'node:fs'

export async function connect({ urlHint = 'localhost:5199' } = {}) {
  const pages = await (await fetch('http://127.0.0.1:9222/json')).json()
  const page = pages.find((p) => p.type === 'page' && p.url.includes(urlHint)) || pages.find((p) => p.type === 'page')
  if (!page) throw new Error('NO APP PAGE')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  let msgId = 0
  const pending = new Map()
  const send = (method, params = {}) => new Promise((resolve) => {
    const id = ++msgId
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data)
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id) }
  }
  await new Promise((r) => { ws.onopen = r })

  const evaluate = async (expr) => {
    const res = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
    if (res?.exceptionDetails) {
      throw new Error('evaluate exception: ' + (res.exceptionDetails.exception?.description || res.exceptionDetails.text))
    }
    return res?.result?.value
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const screenshot = async (file) => {
    const result = await send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(file, Buffer.from(result.data, 'base64'))
    return file
  }
  const clickText = async (text, { selector = 'button', index = 0 } = {}) => evaluate(`
    (() => {
      const els = [...document.querySelectorAll(${JSON.stringify(selector)})]
        .filter((x) => x.offsetParent !== null && x.textContent.trim() === ${JSON.stringify(text)})
      const el = els[${index}]
      if (!el) return 'not found'
      el.click()
      return 'clicked'
    })()
  `)
  // React 受控组件：原生 setter + input/change 事件
  const typeInto = async (selector, value) => evaluate(`
    (() => {
      const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((x) => x.offsetParent !== null)
      if (!el) return 'not found'
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
      el.focus()
      setter.call(el, ${JSON.stringify(value)})
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
      return 'typed'
    })()
  `)
  const visibleTexts = async (selector = 'button') => evaluate(`
    [...document.querySelectorAll(${JSON.stringify(selector)})]
      .filter((x) => x.offsetParent !== null)
      .map((x) => x.textContent.trim().slice(0, 40))
  `)
  const bodyText = async () => evaluate('document.body.innerText')
  const close = () => ws.close()

  return { send, evaluate, sleep, screenshot, clickText, typeInto, visibleTexts, bodyText, close }
}

export const ROOT = process.env.E2E_ROOT
