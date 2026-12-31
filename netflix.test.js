import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const source = readFileSync('public/netflix.js', 'utf8')
const { netflixLink, clockTime, parseClock } = runInNewContext(
  source + ';({netflixLink,clockTime,parseClock})',
  { URL },
)
test('Netflix links are restricted to clean official title and watch addresses', () => {
  const title = 'https://www.netflix.com/title/12345678'
  for (const value of [
    title + '?foo=1#x',
    'netflix.com/in/title/12345678/',
    'https://www.netflix.com/browse?jbv=12345678&token=secret',
    'Join me! https://www.netflix.com/en-gb/title/12345678?tracking=123',
  ])
    assert.equal(netflixLink(value), title)
  const watch = 'https://www.netflix.com/watch/12345678'
  assert.equal(netflixLink(watch + '?track=secret'), watch)
  for (const invalid of [
    'https://netflix.com@other.test/title/123',
    'http://www.netflix.com/title/1',
    'https://example.com/title/1',
    'https://netflix.com.evil.test/title/123',
    'https://name:secret@www.netflix.com/title/123',
    'javascript:alert(1)',
    title + '/extra',
    null,
  ]) {
    assert.equal(netflixLink(invalid), null)
  }
})
test('Netflix shared timer supports hours and rejects malformed positions', () => {
  for (const value of [0, 9, 90, 3599, 3600, 4129, 86399]) assert.equal(parseClock(clockTime(value)), value)
  for (const invalid of ['', '-1:00', '90:00', '01:60', '24:00:00', '10:2'])
    assert.equal(parseClock(invalid), null)
})
test('PWA share target processes mobile share text locally and strips tracking information', async () => {
  const origin = 'https://vave.test'
  const events = {}
  const sw = readFileSync('public/sw.js', 'utf8')
  const manifest = JSON.parse(readFileSync('public/app.webmanifest', 'utf8'))
  const { action, method } = manifest.share_target
  const self = { addEventListener: (name, fn) => (events[name] = fn) }
  runInNewContext(source + ';' + sw, { self, location: { origin }, importScripts() {}, URL, Response })
  for (const [value, path, target='netflix'] of [
    ['Watch https://films.test/watch?id=31#fragment',encodeURIComponent('https://films.test/watch?id=31'),'website'],
    ['https://someone:secret@films.test/watch', 'invalid'],
    ['https://vave.test/', 'invalid'],
    ['Watch https://www.netflix.com/watch/1234?token=private', '/watch/1234'],
    ['https://www.netflix.com/title/4321#secret', '/title/4321'],
    ['https://www.netflix.com.evil.test/title/123', 'invalid'],
  ]) {
    let response
    const request = new Request(origin + action, { method, body: new URLSearchParams({ text: value }) })
    events.fetch({
      request,
      respondWith(p) {
        response = p
      },
    })
    const result = await response
    assert.equal(result.status, 303)
    assert.equal(result.headers.get('location'), origin + '/#'+target+'=' + path)
  }
})
const { playerChange } = runInNewContext(
  readFileSync('public/party-controls.js','utf8') + ';({playerChange})')
test('only a linked player that reached the room target can send changes back', () => {
  const target = { key: '3/play', playing: true, at: 100 }
  const old = { at:5, playing:false }
  assert.equal(playerChange(null, old, target, 1000).next, null)
  const { next } = playerChange(null, target, target, 1000)
  assert.ok(next)
  const pause = { at:100.25, playing:false }
  assert.ok(playerChange(next, pause, target, 1500).changed)
  assert.ok(playerChange(next, {at:199, playing:true},target, 1500).changed)
  assert.ok(!playerChange(next, pause,{...target,key:'4/play'},1500).changed)
  assert.ok(!playerChange(next, pause,target,7000).changed)
  assert.ok(!playerChange(next, {at:100.7,playing:true},target,1700).changed)
  const limited = playerChange(null, {playing:true},target,1000)
  assert.equal(limited.known,false)
  assert.ok(playerChange(limited.next,{playing:false},target,1400).changed)
})
