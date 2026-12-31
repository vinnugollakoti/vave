import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join as joinPath } from 'node:path'
import { execFileSync } from 'node:child_process'
import { chromium } from 'playwright'
import { discover } from './media-discovery.js'
import { Readable, Writable } from 'node:stream'
import { connect, rooms, serve } from './server.js'
import { EventEmitter } from 'node:events'
import assert from 'node:assert/strict'
const browser = await chromium.launch({
  args: ['--single-process', '--no-zygote', '--disable-features=MachPortRendezvous'],
})
try {
  const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } })
  ctx.setDefaultTimeout(4500)
  let segment, flv
  const dash = new Map()
  try {
    segment = execFileSync(
      'ffmpeg',
      ['-loglevel', 'error', '-i', 'public/sample.mp4', '-c', 'copy', '-t', '5', '-f', 'mpegts', 'pipe:1'],
      { maxBuffer: 4 * 1024 * 1024 },
    )
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
    console.log('Skipping HLS playback fixture because ffmpeg is unavailable')
  }
  if (segment) {
    const folder = mkdtempSync(joinPath(tmpdir(), 'vave-dash-'))
    const args = ['-loglevel', 'error', '-i', 'public/sample.mp4', '-c', 'copy', '-t', '6', '-f']
    try {
      execFileSync('ffmpeg', [...args, 'dash', joinPath(folder, 'manifest.mpd')])
      for (const file of readdirSync(folder)) dash.set('/' + file, readFileSync(joinPath(folder, file)))
      flv = execFileSync('ffmpeg', [...args, 'flv', 'pipe:1'], { maxBuffer: 4 * 1024 * 1024 })
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  }
  const sockets = []
  const lookups = []
  const fixture = 'https://video.example.test'
  const fixtureStream = fixture + '/stream-without-extension'
  await ctx.routeWebSocket('**/socket', (route) => {
    assert.equal(route.url(), 'wss://13.234.144.150/socket')
    const socket = new EventEmitter()
    sockets.push(socket)
    socket.readyState = 1
    socket.send = (msg) => route.send(msg)
    socket.close = (code) => {
      socket.readyState = 3
      route.close(code ? { code } : undefined)
      socket.emit('close')
    }
    route.onMessage((msg) => socket.emit('message', msg))
    route.onClose(() => {
      if (socket.readyState === 1) {
        socket.readyState = 3
        socket.emit('close')
      }
    })
    connect(socket, async (url) => {
      lookups.push(url)
      return discover(url, {
        dns: async () => [{ address: '8.8.8.8' }],
        request: async () =>
          Object.assign(
            Readable.from([
              Buffer.from(
                url.includes('/dynamic')
                  ? '<div id="js-player"></div>'
                  : '<video src="/stream-without-extension"></video>',
              ),
            ]),
            {
              statusCode: 200,
              headers: { 'content-type': 'text/html' },
            },
          ),
      })
    })
  })
  await ctx.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.protocol === 'file:') return route.continue()
    const headers = {},
      chunks = []
    if (url.origin === fixture) {
      if (url.pathname !== '/play-only.mp4') headers['Access-Control-Allow-Origin'] = '*'
      else {
        headers['Access-Control-Allow-Origin'] = fixture
        url.pathname = '/sample.mp4'
      }
      if (url.pathname === '/dynamic')
        return route.fulfill({
          contentType: 'text/html',
          headers,
          body: '<div id="js-player">Original player</div>',
        })
      if (url.pathname === '/invalid-source')
        return route.fulfill({ contentType: 'text/html', headers, body: '<video src="/dynamic"></video>' })
      if (url.pathname === '/embedded')
        return route.fulfill({
          contentType: 'text/html',
          headers,
          body: '<div data-vimeo-id="998877"></div>',
        })
      if (url.pathname === '/dash-unknown')
        return route.fulfill({
          contentType: 'text/html',
          headers,
          body: '<video data-lazy-src="/manifest"></video>',
        })
      if (url.pathname === '/dash-player')
        return route.fulfill({
          contentType: 'text/html',
          headers,
          body: '<video data-dash="/manifest"></video>',
        })
      if (url.pathname === '/manifest') url.pathname = '/manifest.mpd'
      if (dash.has(url.pathname))
        return route.fulfill({
          contentType: url.pathname.endsWith('.mpd') ? 'application/dash+xml' : 'video/mp4',
          headers,
          body: dash.get(url.pathname),
        })
      if (url.pathname === '/clip.flv')
        return route.fulfill({ contentType: 'video/x-flv', headers, body: flv })
      if (url.pathname === '/playlist')
        return route.fulfill({
          contentType: 'application/vnd.apple.mpegurl',
          headers,
          body: '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:5\n#EXTINF:5,\nclip.ts\n#EXT-X-ENDLIST\n',
        })
      if (url.pathname === '/clip.ts')
        return route.fulfill({ contentType: 'video/mp2t', headers, body: segment })
      if (url.pathname === '/hls-player')
        return route.fulfill({
          contentType: 'text/html',
          headers,
          body: '<script type="application/json">{"player":{"hlsUrl":"/playlist"}}</script>',
        })
      if (url.href === fixtureStream) url.pathname = '/sample.mp4'
      else if (url.pathname === '/watch' || url.pathname === '/poster') {
        const source = url.pathname === '/watch' ? '<source src="/stream-without-extension">' : ''
        return route.fulfill({
          contentType: 'text/html',
          headers,
          body: `<body style="background:#121119;color:white"><video controls poster="/icon-192.png">${source}</video></body>`,
        })
      }
    }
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
      if (
        m.type() === 'error' &&
        !m.text().includes('/play-only.mp4') &&
        !m.location().url.includes('/play-only.mp4')
      )
        console.log(m.text())
    })
    await p.goto('https://13.234.144.150/')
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
  async function checkKeyboard(p, name) {
    await p.evaluate(() => {
      for (let i = 0; i < 18; i++) showMessage({ text: 'Message ' + i, from: 1 - session.id })
    })
    const screen = () => p.locator('#screen').boundingBox()
    const before = await screen()
    await p.focus('#text')
    for (const height of [510, 430, 510]) {
      await p.setViewportSize({ width: 390, height })
      await p.waitForFunction((h) => {
        const messages = $('messages')
        return (
          document.body.classList.contains('chat-keyboard') &&
          Math.abs(document.body.getBoundingClientRect().height - h) < 1 &&
          messages.scrollHeight - messages.scrollTop - messages.clientHeight < 2
        )
      }, height)
      const now = await screen()
      assert.equal(now.y, before.y)
      if (height === 510) assert.equal(now.height, before.height)
      const composer = await p.locator('#compose').boundingBox()
      assert.ok(composer.y + composer.height <= height && composer.y > now.y + now.height)
      assert.equal(await p.evaluate(() => window.scrollY), 0)
    }
    // A visual-only keyboard can pan the visual viewport without changing CSS vh.
    await p.setViewportSize({ width: 390, height: 844 })
    await p.waitForFunction(() => document.body.clientHeight === 844)
    await p.evaluate(() => {
      Object.defineProperties(visualViewport, {
        height: { value: 510, configurable: true },
        offsetTop: { value: 100, configurable: true },
      })
      visualViewport.dispatchEvent(new Event('resize'))
    })
    const panned = await screen()
    assert.equal(panned.y - 100, before.y)
    assert.equal(panned.height, before.height)
    const input = await p.locator('#compose').boundingBox()
    assert.ok(input.y + input.height <= 610)
    await p.evaluate(() => {
      delete visualViewport.height
      delete visualViewport.offsetTop
      visualViewport.dispatchEvent(new Event('resize'))
    })
    await p.setViewportSize({ width: 390, height: 510 })
    await p.waitForFunction(() => document.body.clientHeight === 510)
    await p.fill('#text', 'Typing while watching')
    await shot(p, name)
    await p.evaluate(() => $('text').blur())
    await p.setViewportSize({ width: 390, height: 844 })
    await p.waitForFunction(
      () => !document.body.classList.contains('chat-keyboard') && document.body.clientHeight === 844,
    )
    assert.deepEqual(await screen(), before)
    await p.fill('#text', '')
  }
  await checkKeyboard(b, 'keyboard')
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
  // Netflix opens separately. Room state must never receive tracking parameters,
  // Netflix credentials, or media bytes.
  await a.click('#netflix')
  await shot(a, 'netflix-invite')
  await a.fill('#netflixAddress', 'https://netflix.com.invalid/title/12345')
  await a.click('#confirm')
  await a.waitForSelector('#netflixError')
  assert.equal(rooms.get(code).media, null)
  await a.fill('#netflixAddress', 'https://www.netflix.com/in/watch/12345678?track=private#frag')
  await a.fill('#netflixLabel', 'Movie night')
  await a.click('#confirm')
  await b.waitForSelector('#netflixWatch')
  assert.equal(await b.getAttribute('#openNetflix', 'href'), 'https://www.netflix.com/watch/12345678')
  assert.equal(await b.innerText('#netflixTitle'), 'Movie night')
  assert.equal(await b.locator('iframe').count(), 0)
  await b.click('#partySeek')
  await b.fill('#partyTimeInput', '02:65')
  await b.click('#confirm')
  assert.ok(await b.isVisible('#partyTimeInput'))
  await b.fill('#partyTimeInput', '02:10')
  await b.click('#confirm')
  await a.getByText('02:10', { exact: true }).waitFor()
  await a.click('#partyAction')
  await b.getByText('Your friend is ready').waitFor()
  await shot(b, 'netflix-room')
  await b.click('#partyAction')
  await a.getByText(/^Play in [0-9]/).waitFor()
  assert.equal(await a.evaluate(() => media.now), await b.evaluate(() => media.now))
  await chat(a, 'Ready for the movie', b)
  await b.waitForFunction(() => document.querySelector('#partyAction').textContent === 'Pause', null, {
    timeout: 7500,
  })
  await b.click('#partyAction')
  await a.waitForFunction(() => media && !media.playing && media.at >= 130)
  await b.reload()
  await b.waitForSelector('#partyClock')
  assert.equal(await b.innerText('#partyClock'), await a.innerText('#partyClock'))
  await b.click('#endNetflix')
  await a.waitForSelector('#chrome')
  assert.equal(await a.getAttribute('#netflixWatch', 'data-clock'), null)
  console.log('PASS Netflix invite, shared timer, pause, reconnect and chat')
  // Simulate a browser without tab capture. Test website discovery, link
  // synchronization and native media-element capture as separate paths.
  await a.evaluate(() => {
    ice = []
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
      value: undefined,
      configurable: true,
    })
  })
  await b.evaluate(() => {
    ice = []
  })
  async function openPage(url) {
    await a.click('#chrome')
    await a.fill('#url', url)
    await a.press('#url', 'Enter')
  }
  async function expectLive() {
    await b.waitForFunction(
      () => pc?.remoteDescription && pc?.localDescription && video.srcObject?.getTracks().length === 2,
    )
    assert.deepEqual(
      await b.evaluate(() =>
        video.srcObject
          .getTracks()
          .map((t) => t.kind)
          .sort(),
      ),
      ['audio', 'video'],
    )
    assert.equal(rooms.get(code).media.mode, 'live')
    assert.equal(rooms.get(code).media.url, null)
    assert.ok(await a.evaluate(() => !video.paused && video.srcObject === null))
    await b.click('#stop')
    await a.waitForSelector('#chrome')
    assert.ok(await a.evaluate(() => !stream && !fileURL && !video.hasAttribute('src')))
  }
  await openPage(fixture + '/watch')
  await a.waitForSelector('#sourceList button')
  await shot(a, 'website')
  assert.ok(await a.isHidden('#capture'))
  await a.click('#sourceList button')
  await a.click('#share')
  assert.equal(await a.innerText('#confirm'), 'Stream live')
  await shot(a, 'website-share')
  // Simulate a browser that exposes captureStream but returns no tracks.
  await a.evaluate(() => {
    captureElement.call = () => new MediaStream()
  })
  await a.click('#confirm')
  await a.evaluate(() => {
    delete captureElement.call
  })
  assert.equal(await a.innerText('#title'), 'Live capture unavailable')
  assert.equal(rooms.get(code).media, null)
  await a.click('#confirm')
  await b.waitForFunction(() => video.currentTime > 0.2)
  assert.equal(await b.evaluate(() => video.currentSrc), fixtureStream)
  await a.evaluate(() => {
    video.pause()
    video.currentTime = 5
  })
  await b.waitForFunction(() => video.paused && Math.abs(video.currentTime - 5) < 0.1)
  await chat(a, 'Website with chat', b)
  await b.click('#stop')
  await a.waitForSelector('#chrome')
  await openPage(fixture + '/poster#private')
  await a.click('#findVideo')
  await a.waitForSelector('#confirm')
  assert.deepEqual(lookups, [])
  assert.equal(rooms.get(code).media, null)
  await a.click('#confirm')
  await a.click('#sourceList button')
  assert.deepEqual(lookups, [fixture + '/poster'])
  await a.click('#share')
  await a.click('#confirm')
  await expectLive()
  await openPage(fixture + '/invalid-source')
  await a.click('#sourceList button')
  await a.getByText(/That source is a web page/).waitFor()
  assert.ok(await a.isVisible('#screen iframe'))
  assert.equal(await a.evaluate(() => preview), null)
  assert.equal(await a.innerText('#findVideo'), 'Find video')
  await a.click('#back')
  await openPage(fixture + '/dynamic')
  await a.click('#findVideo')
  assert.equal(await a.getByText('Try address as video instead').count(), 0)
  await a.click('#confirm')
  await a.getByText(/No separate video link/).waitFor()
  assert.ok(await a.isVisible('#screen iframe'))
  await a.click('#back')
  console.log('PASS failed discovery keeps the original page open')
  // The real SDK speaks postMessage to this test player, without a Vimeo account.
  await ctx.route('https://player.vimeo.com/video/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<script>
    window.onmessage=({data,source})=>{
      const {method,value}=typeof data==='string'?JSON.parse(data):data
      source.postMessage({method,value},'*')
      if (method==='play') source.postMessage({event:'playing',data:{seconds:1}},'*')
      if (method==='pause') source.postMessage({event:'pause',data:{}},'*')
      if (method==='setCurrentTime') source.postMessage({event:'seeked',data:{seconds:value}},'*')
    }
    parent.postMessage({event:'ready'},'*')
    </script>`,
    }),
  )
  await openPage(fixture + '/embedded')
  await a.click('#sourceList button')
  await a.click('#share')
  await b.waitForFunction(() => vimeo?.playing)
  await a.evaluate(async () => {
    await vimeo.player.pause()
    await vimeo.player.setCurrentTime(14)
  })
  await b.waitForFunction(() => !vimeo.playing && vimeo.at === 14)
  await chat(a, 'Vimeo with chat', b)
  await b.click('#stop')
  await a.waitForSelector('#chrome')
  console.log('PASS embedded Vimeo discovery and simulated player playback, pause, seek and chat')
  await a.click('#chrome')
  await a.setInputFiles('#fileInput', 'public/sample.mp4')
  await a.click('#share')
  await expectLive()
  // This origin permits playback but restricts CORS to its own origin.
  await openPage(fixture + '/play-only.mp4')
  await a.click('#share')
  assert.equal(await a.innerText('#confirm'), 'Share link')
  assert.ok(await a.isHidden('#toast'))
  assert.equal(rooms.get(code).media, null)
  await a.click('#dismiss')
  await a.click('#back')
  if (segment) {
    await openPage(fixture + '/hls-player')
    await a.click('#sourceList button')
    await a.click('#share')
    await a.click('#details button')
    await b.waitForFunction(() => video.currentTime > 0.15 && video.videoWidth > 0)
    assert.ok(rooms.get(code).media.hls)
    await b.click('#stop')
    await a.waitForSelector('#chrome')
    assert.ok(await a.evaluate(() => !hlsPlayer))
    console.log('PASS HLS with real media in two players')
    await openPage(fixture + '/dash-player')
    await a.click('#sourceList button')
    await a.click('#share')
    await a.click('#confirm')
    await expectLive()
    console.log('PASS DASH live audio and video negotiation')
    for (const [path, format] of [
      ['/dash-unknown', 'dash'],
      ['/clip.ts', 'mpegts'],
      ['/clip.flv', 'flv'],
    ]) {
      console.log('Testing', format)
      await openPage(fixture + path)
      if (format === 'dash') await a.click('#sourceList button')
      await a.click('#share', { timeout: 9000 })
      await a.click('#details button')
      await b.waitForFunction(() => video.currentTime > 0.15 && video.videoWidth > 0, null, {
        timeout: 9000,
      })
      assert.equal(rooms.get(code).media.format, format)
      await b.click('#stop')
      await a.waitForSelector('#chrome')
      assert.ok(await a.evaluate(() => !extraPlayer))
      console.log('PASS two-player', format)
    }
  }
  // Substitute only the OS picker. The separate tab is represented by
  // a stream captured from a playing video with no shared media URL.
  await a.evaluate(() => {
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
      configurable: true,
      value: async (options) => {
        window.tabOptions = options
        const source = document.createElement('video')
        source.src = '/sample.mp4'
        source.muted = true
        await source.play()
        window.tabVideo = source
        const captured = source.captureStream()
        captured.getVideoTracks()[0].getSettings = () => ({ displaySurface: 'browser' })
        return captured
      },
    })
  })
  await openPage(fixture + '/poster')
  await a.click('#capture')
  await b.waitForFunction(() => video.srcObject?.getTracks().length === 2)
  assert.equal(rooms.get(code).media.url, null)
  assert.equal(await a.evaluate(() => tabOptions.selfBrowserSurface), 'exclude')
  assert.ok(
    await a.evaluate(
      () => video.srcObject === stream && video.muted && !$('screen').querySelector('iframe'),
    ),
  )
  await a.click('#stop')
  await b.waitForSelector('#chrome')
  await a.evaluate(() => {
    tabVideo.pause()
    delete navigator.mediaDevices.getDisplayMedia
  })
  console.log('PASS website playback, discovery consent, WebRTC offers and file sharing')
  // Stub only the remote YouTube library. Both players run the real Vave wrapper.
  let youtubeReferrer
  await ctx.route('https://www.youtube.com/iframe_api', async (route) => {
    youtubeReferrer = route.request().headers().referer
    await route.fulfill({
      contentType: 'text/javascript',
      body: `
      window.YT={Player:class{
        constructor(element,options){
          this.time=options.playerVars.start
          this.events=options.events
          this.status=1
          window.testYT=this
          setTimeout(()=>this.events.onReady(),1)
        }
        getCurrentTime(){return this.time}
        getPlayerState(){return this.status}
        seekTo(v){this.time=v}
        playVideo(){this.status=1;this.events.onStateChange({data:1})}
        pauseVideo(){this.status=2;this.events.onStateChange({data:2})}
      }}
      window.onYouTubeIframeAPIReady()
    `,
    })
  })
  await a.click('#chrome')
  await shot(a, 'browser')
  assert.equal(await a.getAttribute('#adFilter', 'aria-pressed'), 'true')
  await a.fill('#url', 'https://cdn.taboola.com/foo')
  await a.press('#url', 'Enter')
  await a.getByText(/Ad network blocked/).waitFor()
  assert.equal(await a.locator('#screen iframe').count(), 0)
  await a.click('#adFilter')
  assert.equal(await a.evaluate(() => localStorage.getItem('vave.filterAds')), 'off')
  await a.click('#back')
  await a.click('#chrome')
  assert.equal(await a.getAttribute('#adFilter', 'aria-pressed'), 'false')
  await a.click('#adFilter')
  assert.ok(await a.isDisabled('#share'))
  await a.fill('#url', 'https://youtu.be/M7lc1UVf-VE?t=35s')
  await a.press('#url', 'Enter')
  await a.click('#share')
  await b.waitForFunction(() => youtube?.ready && Math.abs(youtube.at - 35) < 1.5)
  assert.equal(youtubeReferrer, 'https://13.234.144.150/')
  assert.ok(await a.isHidden('#browser'))
  assert.ok(await a.isVisible('#chat'))
  await a.evaluate(() => {
    const yt = youtube.frame.contentWindow.testYT
    yt.seekTo(67)
    yt.pauseVideo()
  })
  await b.waitForFunction(() => youtube.at === 67 && !youtube.playing)
  await b.evaluate(() => youtube.frame.contentWindow.testYT.events.onError({ data: 150 }))
  await b.waitForSelector('#youtubeFallback')
  assert.equal(
    await b.getAttribute('#youtubeFallback a', 'href'),
    'https://www.youtube.com/watch?v=M7lc1UVf-VE&t=67s',
  )
  await chat(b, 'Still in the room', a)
  await b.click('#stop')
  await a.waitForSelector('#chrome')
  await a.click('#chrome')
  await a.fill('#url', 'https://www.youtube.com/watch?v=M7lc1UVf-VE&t=42s&si=test')
  await a.press('#url', 'Enter')
  await a.waitForFunction(() => youtube?.ready)
  await a.evaluate(() => youtube.frame.contentWindow.testYT.events.onError({ data: 101 }))
  await a.waitForSelector('#youtubeFallback')
  assert.ok(await a.isHidden('#share'))
  assert.ok(await a.isVisible('#chat'))
  assert.equal(await a.locator('#screen iframe').count(), 0)
  await shot(a, 'youtube-fallback')
  await a.click('#youtubeFallback button')
  await b.waitForSelector('#messages a')
  assert.equal(
    await b.getAttribute('#messages a', 'href'),
    'https://www.youtube.com/watch?v=M7lc1UVf-VE&t=42s',
  )
  assert.equal(await b.getAttribute('#messages a', 'target'), '_blank')
  await a.click('#stop')
  await a.waitForSelector('#startPage')
  await a.click('#back')
  // Exercise the same page-side capture and signalling used by the Android WebView.
  const site = await page()
  await site.evaluate(async () => {
    $('home').hidden = true
    $('room').hidden = false
    panel('player')
    document.body.classList.add('inRoom')
    video.src = '/sample.mp4'
    video.muted = true
    await video.play()
  })
  await a.evaluate(() => {
    ice = []
    player()
    nativeOpen('https://vave.test/')
    $('share').disabled = true
  })
  const poll = await a.evaluate(() => {
    // Skip the native layout and URL commands, then run the page inspection script.
    commands.length = 0
    lastCheck = -1000
    return hostPoll()
  })
  const detected = await site.evaluate((js) => eval(js), poll.slice(1))
  assert.equal(detected.playing, true)
  await a.evaluate((value) => hostReply(value), detected)
  assert.ok(await a.isEnabled('#share'))
  await a.evaluate(() => nativeShare())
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
  mobile.on('pageerror', (e) => {
    errors.push(e.message)
    console.error(e)
  })
  await mobile.goto(new URL('public/index.html', import.meta.url).href)
  await mobile.click('#create')
  await mobile.waitForSelector('#roomCode')
  const web = await page()
  await web.fill('#code', await mobile.innerText('#roomCode'))
  await web.click('#join button')
  await web.waitForSelector('#chrome')
  await chat(mobile, 'Android to PWA', web)
  await chat(web, 'PWA to Android', mobile)
  // PWA sender, Android shell receiver. Exercise a mobile share handed
  // back from a separate PWA window, then simulate an app switch.
  const incoming = await ctx.newPage()
  await incoming.goto('https://13.234.144.150/#netflix=/watch/24681012')
  await web.waitForFunction(() => pendingNetflix?.endsWith('/watch/24681012'))
  await incoming.close()
  await web.click('#netflix')
  assert.equal(await web.inputValue('#netflixAddress'), 'https://www.netflix.com/watch/24681012')
  assert.ok(await mobile.isVisible('#chrome'))
  await web.click('#confirm')
  await mobile.waitForSelector('#netflixWatch')
  await mobile.click('#openNetflix')
  assert.ok(
    await mobile.evaluate(
      () => commands.includes('Nhttps://www.netflix.com/watch/24681012') && !nativeUrl && !stream,
    ),
  )
  // The Android runtime itself is exercised on-device. Here the native side
  // is simulated at the exact command boundary used by the APK.
  await mobile.evaluate(() => {
    window.nextNative = () => {
      let message
      while ((message = hostPoll())) {
        if (message.startsWith('M')) return JSON.parse(message.slice(1))
      }
    }
  })
  await mobile.click('#partyLink')
  await mobile.click('#confirm')
  const attempted = await mobile.evaluate(() => nextNative())
  assert.equal(attempted.op, 'link')
  await mobile.evaluate(({ id }) => vaveNetflixStatus({ id, error: 'permission' }), attempted)
  assert.match(await mobile.innerText('#details'), /broad permission/)
  await mobile.click('#dismiss')
  assert.equal(await mobile.innerText('#partyLink'), 'Link player')
  assert.equal(await mobile.evaluate(() => nextNative().op), 'unlink')
  await mobile.click('#partyLink')
  await mobile.click('#confirm')
  const initial = await mobile.evaluate(() => {
    const request = nextNative()
    vaveNetflixStatus({ id: request.id, key: '' })
    return nextNative()
  })
  assert.equal(initial.op, 'apply')
  assert.equal(initial.playing, false)
  assert.equal(initial.at, 0)
  await mobile.click('#partyAction')
  await web.click('#partyAction')
  await mobile.getByText(/^Play in [0-9]/).waitFor()
  await mobile.waitForFunction(
    () => media?.playing && media.now < Date.now() + offset,
    {},
    { timeout: 7500 },
  )
  const started = await mobile.evaluate(() => nextNative())
  assert.equal(started.playing, true)
  await mobile.evaluate((s) => vaveNetflixStatus(s), started)
  await mobile.getByText('In sync', { exact: true }).waitFor()
  await mobile.click('#partyDock')
  assert.equal(await mobile.isVisible('#pipSpace'), true)
  assert.equal(await mobile.isVisible('#partyAction'), true)
  await shot(mobile, 'netflix-pip')
  await mobile.click('#partyDock')
  await web.click('#partyForward')
  await mobile.waitForFunction(() => media.at >= 10)
  const jumped = await mobile.evaluate(() => nextNative())
  assert.ok(jumped.at >= 10)
  await mobile.evaluate((s) => {
    vaveNetflixStatus(s)
    vaveNetflixStatus({ ...s, playing: false, at: 11.25 })
  }, jumped)
  await web.waitForFunction(() => !media.playing && media.at === 11.25)
  await web.click('#partyAction')
  await mobile.waitForFunction(() => media.playing)
  const resume = await mobile.evaluate(() => nextNative())
  assert.equal(resume.playing, true)
  await mobile.evaluate((s) => vaveNetflixStatus(s), resume)
  await mobile.click('#partySync')
  await web.waitForFunction((key) => partyPosition().key !== key, resume.key)
  await mobile.evaluate((s) => vaveNetflixStatus({ ...s, playing: false }), resume)
  assert.equal(await web.evaluate(() => media.playing), true)
  await mobile.click('#partyLink')
  assert.equal(await mobile.evaluate(() => nextNative().op), 'unlink')
  await mobile.evaluate(() => {
    lastPong = 0
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await mobile.waitForFunction(
    () => ws.readyState === 1 && online && media?.mode === 'netflix' && media.playing && lastPong > 0,
  )
  await chat(mobile, 'Back from Netflix', web)
  await mobile.click('#endNetflix')
  await web.waitForSelector('#chrome')
  console.log(
    'PASS PWA to Android shell, manual fallback, simulated player sync in both directions, PiP layout and chat',
  )
  await mobile.evaluate(() => vaveNetflixShare('https://www.netflix.com/watch/13579?secret=ignore'))
  assert.equal(await mobile.inputValue('#netflixAddress'), 'https://www.netflix.com/watch/13579')
  assert.ok(await web.isVisible('#chrome'))
  await mobile.click('#dismiss')
  await mobile.click('#chrome')
  await mobile.fill('#url', 'https://netflix.com/browse?jbv=12345678&private=1')
  await mobile.press('#url', 'Enter')
  assert.equal(await mobile.inputValue('#netflixAddress'), 'https://www.netflix.com/title/12345678')
  await mobile.click('#confirm')
  await web.waitForSelector('#netflixWatch')
  await mobile.click('#openNetflix')
  assert.ok(
    await mobile.evaluate(() => commands.includes('Nhttps://www.netflix.com/title/12345678') && !nativeUrl),
  )
  assert.ok(await mobile.isVisible('#chat'))
  await mobile.click('#endNetflix')
  await web.waitForSelector('#chrome')
  await mobile.click('#chrome')
  assert.ok(
    await mobile.evaluate(
      () => commands.includes('Uhttps://www.google.com/') && !commands.some((c) => c.startsWith('C')),
    ),
  )
  await mobile.evaluate((url) => receiveBrowserLink(url), fixture + '/dynamic')
  assert.equal(await mobile.innerText('#confirm'), 'Open page')
  await mobile.click('#confirm')
  assert.ok(await mobile.evaluate((url) => commands.includes('U' + url), fixture + '/dynamic'))
  await mobile.click('#back')
  await mobile.click('#chrome')
  assert.ok(await mobile.isDisabled('#share'))
  assert.ok(
    await mobile.evaluate(
      () =>
        commands.includes('Uhttps://www.google.com/') &&
        !commands.some((c) => c.startsWith('C')) &&
        commands.indexOf('F1') >= 0 &&
        commands.indexOf('F1') < commands.indexOf('Uhttps://www.google.com/'),
    ),
  )
  await mobile.evaluate(() =>
    vaveNativeMedia([{ url: 'https://video.example.test/playlist.m3u8', format: 'hls' }]),
  )
  assert.ok(await mobile.isVisible('#siteTools'))
  assert.equal(await mobile.innerText('#findVideo'), 'Videos (1)')
  assert.ok(await mobile.isHidden('#openSite'))
  await mobile.click('#findVideo')
  assert.equal(await mobile.locator('#sourceList button').count(), 1)
  await mobile.click('#adFilter')
  assert.ok(await mobile.evaluate(() => commands.includes('F0')))
  await mobile.click('#adFilter')
  const playerHost = await ctx.newPage()
  await playerHost.route(fixture + '/framed', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<iframe allowfullscreen src="https://cdn.example.test/embed/123" width="330" height="200"></iframe><iframe allowfullscreen src="https://doubleclick.net/ad" width="170" height="95"></iframe><iframe allowfullscreen src="https://tracker.example.test/player" width="180" height="100"></iframe>',
    }),
  )
  await playerHost.route('https://cdn.example.test/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: 'Embedded website player' }),
  )
  await playerHost.goto(fixture + '/framed')
  const inspect = await mobile.evaluate(() => {
    commands.length = 0
    lastCheck = 0
    return hostPoll()
  })
  const embedded = await playerHost.evaluate((script) => eval(script), inspect.slice(1))
  await mobile.evaluate((value) => hostReply(value), embedded)
  assert.equal(embedded.playerFrame, 'https://cdn.example.test/embed/123')
  await mobile.click('#openPlayer')
  assert.ok(await mobile.evaluate(() => commands.includes('Uhttps://cdn.example.test/embed/123') && !media))
  await playerHost.close()
  await mobile.fill('#url', 'ocean waves')
  await mobile.press('#url', 'Enter')
  assert.ok(
    await mobile.evaluate(() => commands.includes('Uhttps://www.google.com/search?q=ocean%20waves')),
  )
  // Simulate a Google preview with a cross-origin YouTube frame. The page
  // cannot read inside the player and must not capture the sponsored clip.
  const google = await ctx.newPage()
  await google.route('https://www.google.com/search**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<body>YouTube <a href="https://www.youtube.com/watch?v=M7lc1UVf-VE">Visit</a><br><iframe width="330" height="200" src="https://www.youtube.com/embed/M7lc1UVf-VE"></iframe></body>',
    }),
  )
  await google.route('https://www.youtube.com/embed/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: 'Sponsored' }),
  )
  await google.goto('https://www.google.com/search?q=music')
  const inspectPreview = async () => {
    const script = await mobile.evaluate(() => {
      commands.length = 0
      lastCheck = 0
      return hostPoll()
    })
    const result = await google.evaluate((js) => eval(js), script.slice(1))
    await mobile.evaluate((value) => hostReply(value), result)
    return result
  }
  const result = await inspectPreview()
  assert.equal(result.playing, false)
  assert.equal(result.selected, 'https://www.youtube.com/watch?v=M7lc1UVf-VE')
  assert.ok(await mobile.isEnabled('#share'))
  await google.evaluate(() => (document.querySelector('a').href = 'https://youtu.be/abcdefghijk'))
  assert.equal((await inspectPreview()).selected, null)
  assert.ok(await mobile.isDisabled('#share'))
  await mobile.getByText(/Tap Visit/).waitFor()
  await google.evaluate(() => {
    document.querySelector('a').remove()
    location.hash = 'fpstate=ive&vld=cid:abc,vid:M7lc1UVf-VE,st:0'
    document.querySelector('iframe').remove()
  })
  assert.equal((await inspectPreview()).selected, result.selected)
  await mobile.click('#share')
  assert.ok(await mobile.evaluate(() => youtube.shareWhenPlaying && !media))
  await mobile.evaluate(() =>
    hostReply({ id: 'M7lc1UVf-VE', ready: true, playing: false, blocked: true, at: 0 }),
  )
  assert.ok(await web.isVisible('#chrome'))
  await mobile.evaluate(() => hostReply({ id: 'M7lc1UVf-VE', ready: true, playing: true, at: 0 }))
  await web.waitForFunction(() => youtube?.ready)
  assert.ok(await mobile.isHidden('#browser'))
  await mobile.click('#stop')
  await web.waitForSelector('#chrome')
  await mobile.click('#chrome')
  await mobile.evaluate(() => receiveBrowserLink('https://www.google.com/search?q=music'))
  await mobile.click('#confirm')
  await inspectPreview()
  await mobile.click('#share')
  await mobile.evaluate(() => hostReply({ id: 'M7lc1UVf-VE', ready: false, playing: false, error: 150 }))
  await mobile.waitForSelector('#youtubeFallback')
  await mobile.click('#youtubeFallback button')
  await web.waitForSelector('#messages a')
  assert.equal(await web.getAttribute('#messages a', 'href'), result.selected)
  assert.ok(await web.isVisible('#chrome'))
  await mobile.click('#stop')
  await google.close()
  await mobile.evaluate(() => chromeUnavailable())
  await mobile.evaluate(() =>
    hostReply({ kind: 'page', url: 'https://m.youtube.com/shorts/M7lc1UVf-VE', playing: true, at: 13 }),
  )
  await mobile.click('#share')
  await web.waitForFunction(() => youtube?.ready)
  assert.ok(await mobile.isHidden('#browser'))
  assert.ok(
    await mobile.evaluate(() =>
      commands.some((cmd) => cmd.startsWith('Y<!doctype') && cmd.includes('https://app.vave')),
    ),
  )
  await mobile.evaluate(() => hostReply({ id: 'M7lc1UVf-VE', at: 13, playing: true, ready: true }))
  await web.waitForFunction(() => Math.abs(youtube.at - 13) < 1.5)
  await checkKeyboard(mobile, 'keyboard-android-shell')
  await mobile.click('#stop')
  await web.waitForSelector('#chrome')
  await mobile.click('#leave')
  await mobile.click('#confirm')
  await web.waitForSelector('#create')
  await web.close()
  await mobile.close()
  const webHost = await page(),
    buddy = await page()
  await webHost.evaluate(() => {
    Object.defineProperty(navigator, 'userAgent', { value: 'Android' })
    const query = window.matchMedia.bind(window)
    window.matchMedia = (text) => (text === '(display-mode: standalone)' ? { matches: true } : query(text))
  })
  await webHost.click('#create')
  await webHost.waitForSelector('#roomCode')
  await buddy.fill('#code', await webHost.innerText('#roomCode'))
  await buddy.click('#join button')
  await buddy.waitForSelector('#chrome')
  await chat(buddy, 'Before moving', webHost)
  await ctx.route('https://www.google.com/', (route) =>
    route.fulfill({ contentType: 'text/html', body: 'Search' }),
  )
  let externalTab = false
  const onExternal = () => (externalTab = true)
  ctx.on('page', onExternal)
  await webHost.click('#chrome')
  await new Promise((resolve) => setTimeout(resolve, 250))
  ctx.off('page', onExternal)
  assert.equal(externalTab, false)
  assert.ok(await webHost.isVisible('#startPage'))
  await shot(webHost, 'browser-home')
  const sharedPage = await ctx.newPage()
  await sharedPage.goto('https://13.234.144.150/#website=' + encodeURIComponent(fixture + '/dynamic'))
  await webHost.waitForSelector('#confirm')
  assert.equal(await webHost.innerText('#confirm'), 'Open page')
  assert.ok(await buddy.isHidden('#confirm'))
  await webHost.click('#confirm')
  await sharedPage.close()
  await webHost.click('#useAndroid')
  await webHost.waitForSelector('#androidBrowserLink')
  const link = await webHost.getAttribute('#androidBrowserLink', 'href')
  const uri = link.split('#Intent')[0].replace(/^intent:/, 'vave:')
  const native = await ctx.newPage()
  await native.goto(new URL('public/index.html', import.meta.url).href)
  await native.evaluate((uri) => receiveAndroidRoom(uri), uri)
  assert.equal(await native.innerText('#confirm'), 'Move room')
  assert.ok(await buddy.isVisible('#chrome'))
  await native.click('#confirm')
  await native.waitForFunction((url) => commands.includes('U' + url), fixture + '/dynamic')
  await webHost.waitForSelector('#create')
  assert.ok(await buddy.isVisible('#chrome'))
  await native.click('#back')
  await native.getByText('Before moving', { exact: true }).waitFor()
  await chat(native, 'Still here', buddy)
  await native.click('#leave')
  await native.click('#confirm')
  await buddy.waitForSelector('#create')
  console.log('PASS PWA to APK room transfer, explicit consent, private page and ongoing chat')
  assert.deepEqual(errors, [])
  console.log('PASS')
} finally {
  await browser.close()
}
