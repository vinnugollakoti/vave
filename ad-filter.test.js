import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const source = readFileSync('public/ad-filter.js', 'utf8')
const policy = runInNewContext(source + '; VaveAds')

test('ad filter matches only listed hostnames and subdomains', () => {
  assert.equal(policy.domains.length, new Set(policy.domains).size)
  for (const domain of policy.domains) {
    for (const host of [domain, 'a.' + domain, domain.toUpperCase() + '.']) {
      assert.ok(policy.matches(new URL('https://' + host + '/ad.js')))
    }
    for (const host of ['not' + domain, domain + '.example.org']) {
      assert.ok(!policy.matches(new URL('https://' + host)))
    }
  }
  for (const url of [
    'https://13.234.144.150/sample.mp4',
    'https://example.com/?redirect=taboola.com',
    'https://www.youtube.com/iframe_api',
    'https://www.youtube-nocookie.com/embed/M7lc1UVf-VE',
    'https://r1.googlevideo.com/videoplayback',
    'wss://13.234.144.150/socket',
  ]) {
    assert.ok(!policy.matches(new URL(url)))
  }
})

test('service worker blocks ad requests by default, remembers opt-out and passes ordinary video', async () => {
  const handlers = {}
  const settings = new Map()
  const cache = { put: (key, val) => settings.set(key, val), delete: (key) => settings.delete(key) }
  const caches = { open: async () => cache, match: async (key) => settings.get(key) }
  const context = {
    URL,
    Response,
    caches,
    location: { origin: 'https://13.234.144.150' },
    fetch: async () => new Response('allowed'),
    importScripts() {},
    self: { addEventListener: (type, handler) => (handlers[type] = handler) },
  }
  runInNewContext(source + ';' + readFileSync('public/sw.js', 'utf8'), context)
  function request(url) {
    let result = null
    handlers.fetch({
      request: { url },
      respondWith(p) {
        result = p
      },
    })
    return result
  }
  async function toggle(enabled) {
    let wait
    handlers.message({
      data: { type: 'vave-filter', enabled },
      waitUntil(p) {
        wait = p
      },
    })
    await wait
  }
  const ad = 'https://adserver.adnxs.com/banners.js'
  assert.equal((await request(ad)).type, 'error')
  assert.equal(request('https://cdn.example.org/video.mp4'), null)
  assert.equal(request('https://www.youtube.com/iframe_api'), null)
  await toggle(false)
  assert.equal(await (await request(ad)).text(), 'allowed')
  await toggle(true)
  assert.equal((await request(ad)).type, 'error')
})

test('extension limits filters to the Vave top-level tab and removes them when disabled', async () => {
  let message, removed, last
  const chrome = {
    runtime: { onMessage: { addListener: (f) => (message = f) } },
    tabs: { onRemoved: { addListener: (f) => (removed = f) } },
    declarativeNetRequest: {
      updateSessionRules: async (update) => {
        last = update
      },
    },
  }
  runInNewContext(source + ';' + readFileSync('browser-helper/background.js', 'utf8'), {
    chrome,
    importScripts() {},
  })
  const sender = { tab: { id: 42 }, origin: 'https://13.234.144.150', frameId: 0 }
  message({ enabled: true }, { ...sender, frameId: 1 }, () => {})
  message({ enabled: true }, { ...sender, origin: 'https://elsewhere.test' }, () => {})
  assert.equal(last, undefined)
  const toggle = (enabled) => new Promise((resolve) => message({ enabled }, sender, resolve))
  assert.ok(await toggle(true))
  const { condition } = last.addRules[0]
  assert.deepEqual([...condition.topDomains], ['13.234.144.150'])
  assert.deepEqual([...condition.tabIds], [42])
  assert.ok(condition.excludedInitiatorDomains.includes('youtube.com'))
  assert.deepEqual([...condition.requestDomains], [...policy.domains])
  await toggle(false)
  assert.equal(last.addRules.length, 0)
  await removed(42)
  assert.deepEqual([...last.removeRuleIds], [43])
})
