import { connect, ROOT } from './cdp.mjs'
const cdp = await connect()
await cdp.send('Page.reload')
await cdp.sleep(3000)
console.log('root from env:', ROOT)
console.log('buttons:', JSON.stringify(await cdp.visibleTexts()))
console.log('body:', (await cdp.bodyText()).slice(0, 600))
cdp.close()
