import { chromium } from 'playwright'
import { Writable } from 'node:stream'
import { connect, rooms, serve } from './server.js'
import { EventEmitter } from 'node:events'
import assert from 'node:assert/strict'
const browser = await chromium.launch({
  args: ['--single-process', '--no-zygote', '--disable-features=MachPortRendezvous'],
})
try {
  const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } })
  ctx.setDefaultTimeout(4500)
  const sockets = []
  await ctx.routeWebSocket('**/socket', (route) => {
    const socket = new EventEmitter()
    sockets.push(socket)
    socket.readyState = 1
    socket.send = (msg) => route.send(msg)
    socket.close = () => {
      socket.readyState = 3
      route.close()
      socket.emit('close')
    }
    route.onMessage((msg) => socket.emit('message', msg))
    route.onClose(() => {
      if (socket.readyState === 1) {
        socket.readyState = 3
        socket.emit('close')
      }
    })
    connect(socket)
  })
  await ctx.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.protocol === 'file:') return route.continue()
    const headers = {},
      chunks = []
    const res = new Writable({
      write(chunk, _, done) {
        chunks.push(chunk)
        done()
      },
    })
    res.setHeader = (k, v) => (headers[k] = String(v))
    res.writeHead = (status, more) => {
      res.status = status
      Object.assign(headers, more)
      return res
    }
    const done = new Promise((resolve) => res.on('finish', resolve))
    serve({ url: url.pathname, headers: route.request().headers() }, res)
    await done
    await route.fulfill({ status: res.status, headers, body: Buffer.concat(chunks) })
  })
  const errors = []
  async function page() {
    const p = await ctx.newPage()
    p.on('pageerror', (e) => {
      errors.push(e.message)
      console.log(e)
    })
    p.on('console', (m) => {
      if (m.type() === 'error') console.log(m.text())
    })
    await p.goto('https://vave.test')
    return p
  }
  const a = await page()
  const shot = (p, name) => p.screenshot({ path: 'output/playwright/' + name + '.png' })
  await shot(a, 'home')
  await a.setViewportSize({ width: 1300, height: 840 })
  await shot(a, 'desktop')
  await a.setViewportSize({ width: 390, height: 844 })
  await a.click('#create')
  await a.waitForSelector('#roomCode')
  const code = await a.innerText('#roomCode')
  console.log('created', code)
  async function join() {
    const p = await page()
    await p.fill('#code', code)
    await p.click('#join button')
    return p
  }
  const b = await join()
  await a.waitForSelector('#chrome')
  const c = await join()
  await c.waitForSelector('#toast')
  assert.match(await c.innerText('#toast'), /two people/)
  await shot(b, 'room')
  async function chat(p, text, q) {
    await p.fill('#text', text)
    await p.press('#text', 'Enter')
    await q.getByText(text, { exact: true }).waitFor()
  }
  await chat(a, 'Hey! Ready?', b)
  await chat(b, 'Yes, let’s watch!', a)
  await a.click('#chrome')
  await a.click('#sample')
  await a.click('#share')
  await b.waitForSelector('video')
  console.log('video', await b.evaluate(() => [video.currentSrc, video.error?.message, video.readyState]))
  await b.waitForFunction(() => video.currentTime > 0.2)
  await a.evaluate(() => {
    video.pause()
    video.currentTime = 5
  })
  await b.waitForFunction(() => video.paused && Math.abs(video.currentTime - 5) < 0.1)
  await shot(b, 'watch')
  sockets[1].close()
  await a.waitForFunction(() => !online)
  await b.waitForFunction(() => !online)
  await b.fill('#text', 'Queued during reconnect')
  await b.press('#text', 'Enter')
  await b.waitForFunction(() => online && ws.readyState === 1)
  await a.getByText('Queued during reconnect').waitFor()
  await b.waitForFunction(() => !document.querySelector('.pending'))
  await chat(b, 'Still here', a)
  await b.click('#stop')
  await a.waitForSelector('#chrome')
  // Exercise the same page-side capture and signalling used by the Android WebView.
  const site = await page()
  await site.evaluate(async () => {
    video.src = '/sample.mp4'
    video.muted = true
    await video.play()
  })
  await a.evaluate(() => {
    ice = []
    player()
    nativeOpen('https://vave.test/')
    nativeShare()
  })
  await b.evaluate(() => (ice = []))
  const offers = []
  for (let i = 0; i < 50; i++) {
    const command = await a.evaluate(() => hostPoll())
    if (command.startsWith('J')) {
      const value = await site.evaluate((js) => eval(js), command.slice(1))
      if (value?.includes?.('offer')) offers.push(value)
      await a.evaluate((value) => hostReply(value), value)
    }
    if (
      await b.evaluate(
        () => pc?.remoteDescription && pc?.localDescription && video.srcObject?.getTracks().length === 2,
      )
    )
      break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.ok(offers.length)
  assert.deepEqual(
    await b.evaluate(() =>
      video.srcObject
        ?.getTracks()
        .map((t) => t.kind)
        .sort(),
    ),
    ['audio', 'video'],
  )
  await chat(b, 'Live chat', a)
  await a.click('#stop')
  await b.waitForSelector('#chrome')
  await site.close()
  await a.click('#leave')
  await a.click('#confirm')
  await b.waitForSelector('#create')
  assert.equal(rooms.size, 0)
  const mobile = await ctx.newPage()
  await mobile.goto(new URL('public/index.html', import.meta.url).href)
  await mobile.click('#create')
  await mobile.fill('dialog input', 'https://vave.test')
  await mobile.click('#confirm')
  await mobile.waitForSelector('#roomCode')
  await mobile.click('#leave')
  await mobile.click('#confirm')
  await mobile.close()
  assert.deepEqual(errors, [])
  console.log('PASS')
} finally {
  await browser.close()
}
