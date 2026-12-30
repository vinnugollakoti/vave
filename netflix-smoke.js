import { chromium } from 'playwright'
import { readFileSync, writeFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const path = mkdtempSync(join(tmpdir(), 'vave-addon-test-'))
cpSync('netflix-helper', path, { recursive: true })
const file = join(path, 'manifest.json')
const manifest = JSON.parse(readFileSync(file))
assert.deepEqual(manifest.host_permissions, ['https://13.234.144.150/*'])
// The headless test runner has no toolbar. Supply permission on the synthetic
// test domain and invoke the same action handler that a toolbar click uses.
manifest.host_permissions.push('https://www.netflix.com/*')
writeFileSync(file, JSON.stringify(manifest))
const bg = join(path, 'background.js')
writeFileSync(
  bg,
  readFileSync(bg, 'utf8').replace(
    'chrome.action.onClicked.addListener(',
    'chrome.action.onClicked.addListener(self.userClick=',
  ),
)
const ctx = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  args: [
    '--disable-extensions-except=' + path,
    '--load-extension=' + path,
    '--autoplay-policy=no-user-gesture-required',
  ],
})
try {
  ctx.setDefaultTimeout(7500)
  const worker = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'))
  const sample = readFileSync('public/sample.mp4')
  await ctx.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/sample.mp4') {
      const start = Number(/bytes=(\d+)/.exec(route.request().headers().range)?.[1] || 0)
      return route.fulfill({
        status: 206,
        body: sample.subarray(start),
        contentType: 'video/mp4',
        headers: {
          'accept-ranges': 'bytes',
          'content-range': 'bytes ' + start + '-' + (sample.length - 1) + '/' + sample.length,
        },
      })
    }
    return route.fulfill({
      contentType: 'text/html',
      body:
        url.host === '13.234.144.150'
          ? '<section id="netflixWatch"></section>'
          : '<video muted controls src="/sample.mp4"></video>',
    })
  })
  const room = await ctx.newPage()
  await room.goto('https://13.234.144.150/')
  await room.waitForFunction(() => document.documentElement.dataset.vaveControls === 'installed')
  const player = await ctx.newPage()
  await player.goto('https://www.netflix.com/watch/12345678')
  await player.waitForFunction(() => document.querySelector('video').readyState >= 2)
  const cue = (playing, at, video = '12345678') =>
    room.evaluate(
      ({ playing, at, video }) => {
        document.querySelector('#netflixWatch').dataset.clock = JSON.stringify({
          video,
          at,
          playing,
          id: 'test',
          revision: Date.now(),
          start: Date.now(),
        })
      },
      { playing, at, video },
    )
  const click = () =>
    worker.evaluate(async () =>
      self.userClick((await chrome.tabs.query({ url: 'https://www.netflix.com/*' }))[0]),
    )
  await room.evaluate(() => {
    window.addEventListener('vave-player-status', (e) => {window.report = e.detail})
  })
  await cue(false, 2)
  await click()
  await player.waitForFunction(() => document.querySelector('video').currentTime === 2)
  await cue(true, 3)
  await player.waitForFunction(
    () => !document.querySelector('video').paused && document.querySelector('video').currentTime > 3,
  )
  await room.waitForFunction(()=>window.report?.playing === true && window.report.at>=3)
  await player.evaluate(()=>{
    const video=document.querySelector('video')
    video.pause()
    video.currentTime=5
  })
  await room.waitForFunction(()=>window.report?.playing === false && window.report.at===5)
  assert.deepEqual(await room.evaluate(()=>Object.keys(window.report).sort()),['at','id','key','playing','waiting'])
  await cue(false, 6)
  await player.waitForFunction(
    () => document.querySelector('video').paused && document.querySelector('video').currentTime === 6,
  )
  await cue(true, 7, '12345679')
  await player.waitForTimeout(1700)
  assert.equal(await player.evaluate(() => document.querySelector('video').currentTime), 6)
  await cue(true, 7)
  await player.waitForTimeout(1100)
  assert.equal(await player.evaluate(() => document.querySelector('video').currentTime), 6)
  console.log(
    'PASS Chromium MV3 extension with simulated activation and sample player, two-way seek, play, pause and detach on ID mismatch',
  )
} finally {
  await ctx.close()
  rmSync(path, { recursive: true, force: true })
}
